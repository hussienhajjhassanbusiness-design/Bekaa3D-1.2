"""VS-051: the Google adapter's HTTP behaviour, against httpx's mock transport (no network)."""

import time
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from app.core.config import Settings
from app.integrations.google.client import (
    AUTHORIZATION_ENDPOINT,
    JWKS_URL,
    TOKEN_ENDPOINT,
    GoogleOidcClient,
)
from app.integrations.google.factory import REDIRECT_PATH, redirect_uri
from app.integrations.google.ports import GoogleTokenInvalidError, GoogleUnavailableError

CLIENT_ID = "test-client.apps.googleusercontent.com"
SECRET = "test-secret"
REDIRECT = "https://bekaa3d.example/api/v1/auth/google/callback"
NONCE = "n-123"

_private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PEM = _private.private_bytes(
    serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
)
JWK = dict(jwt.algorithms.RSAAlgorithm.to_jwk(_private.public_key(), as_dict=True))
JWK.update({"kid": "k1", "alg": "RS256", "use": "sig"})


def _id_token() -> str:
    now = int(time.time())
    return jwt.encode(
        {
            "iss": "https://accounts.google.com",
            "aud": CLIENT_ID,
            "sub": "sub-1",
            "email": "a@example.com",
            "email_verified": True,
            "nonce": NONCE,
            "iat": now,
            "exp": now + 3600,
        },
        PEM,
        algorithm="RS256",
        headers={"kid": "k1"},
    )


def _client(handler: Any) -> GoogleOidcClient:
    return GoogleOidcClient(
        client_id=CLIENT_ID,
        client_secret=SECRET,
        redirect_uri=REDIRECT,
        transport=httpx.MockTransport(handler),
    )


def _ok(request: httpx.Request) -> httpx.Response:
    if str(request.url) == JWKS_URL:
        return httpx.Response(200, json={"keys": [JWK]}, headers={"cache-control": "max-age=600"})
    assert str(request.url) == TOKEN_ENDPOINT
    return httpx.Response(200, json={"id_token": _id_token(), "access_token": "ignored"})


def test_the_authorization_url_carries_pkce_state_nonce_and_only_openid_email() -> None:
    url = _client(_ok).authorization_url(
        state="st", nonce="no", code_challenge="chal", prompt="select_account"
    )
    parsed = urlparse(url)
    assert f"{parsed.scheme}://{parsed.netloc}{parsed.path}" == AUTHORIZATION_ENDPOINT
    query = {k: v[0] for k, v in parse_qs(parsed.query).items()}
    assert query == {
        "response_type": "code",
        "client_id": CLIENT_ID,
        "redirect_uri": REDIRECT,
        "scope": "openid email",
        "state": "st",
        "nonce": "no",
        "code_challenge": "chal",
        "code_challenge_method": "S256",
        "prompt": "select_account",
    }
    assert SECRET not in url


def test_the_redirect_uri_is_built_from_base_url_not_the_request() -> None:
    settings = Settings(
        database_url="postgresql://x", redis_url="redis://x", jwt_signing_key="k",
        csrf_secret="c", ip_hash_salt="s", phone_hash_salt="p", mfa_secret_key="m",
        base_url="https://bekaa3d.com/",
    )  # fmt: skip
    assert redirect_uri(settings) == "https://bekaa3d.com" + REDIRECT_PATH


async def test_a_good_exchange_returns_verified_claims_and_sends_the_pkce_verifier() -> None:
    seen: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == TOKEN_ENDPOINT:
            seen.update({k: v[0] for k, v in parse_qs(request.content.decode()).items()})
        return _ok(request)

    claims = await _client(handler).exchange_and_verify(
        code="the-code", code_verifier="the-verifier", nonce=NONCE
    )
    assert claims.subject == "sub-1"
    assert claims.email == "a@example.com"
    assert seen["code"] == "the-code"
    assert seen["code_verifier"] == "the-verifier"
    assert seen["client_secret"] == SECRET
    assert seen["grant_type"] == "authorization_code"
    assert seen["redirect_uri"] == REDIRECT


async def test_a_refused_code_is_a_token_error() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": "invalid_grant"})

    with pytest.raises(GoogleTokenInvalidError):
        await _client(handler).exchange_and_verify(code="c", code_verifier="v", nonce=NONCE)


@pytest.mark.parametrize(
    "error", ["invalid_client", "redirect_uri_mismatch", "unauthorized_client"]
)
async def test_a_rejected_oauth_client_is_our_problem_not_the_visitors(error: str) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": error})

    with pytest.raises(GoogleUnavailableError):
        await _client(handler).exchange_and_verify(code="c", code_verifier="v", nonce=NONCE)


async def test_a_google_outage_is_unavailable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503)

    with pytest.raises(GoogleUnavailableError):
        await _client(handler).exchange_and_verify(code="c", code_verifier="v", nonce=NONCE)


async def test_a_network_failure_is_unavailable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("boom")

    with pytest.raises(GoogleUnavailableError):
        await _client(handler).exchange_and_verify(code="c", code_verifier="v", nonce=NONCE)


async def test_a_response_without_an_id_token_is_refused() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"access_token": "only"})

    with pytest.raises(GoogleTokenInvalidError):
        await _client(handler).exchange_and_verify(code="c", code_verifier="v", nonce=NONCE)


async def test_a_key_fetch_failure_is_unavailable() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == JWKS_URL:
            return httpx.Response(500)
        return httpx.Response(200, json={"id_token": _id_token()})

    with pytest.raises(GoogleUnavailableError):
        await _client(handler).exchange_and_verify(code="c", code_verifier="v", nonce=NONCE)


async def test_signing_keys_are_cached_across_exchanges() -> None:
    key_fetches: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        if str(request.url) == JWKS_URL:
            key_fetches.append(1)
        return _ok(request)

    client = _client(handler)
    for _ in range(3):
        await client.exchange_and_verify(code="c", code_verifier="v", nonce=NONCE)
    assert len(key_fetches) == 1
