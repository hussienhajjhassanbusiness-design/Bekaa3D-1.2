"""VS-051: every check the Google ID token must pass, against throwaway RSA keys (no network)."""

import time
from datetime import UTC, datetime
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

from app.integrations.google.id_token import (
    FetchedKeys,
    GoogleKeyCache,
    verify_id_token,
)
from app.integrations.google.ports import GoogleClaims, GoogleTokenInvalidError

CLIENT_ID = "test-client.apps.googleusercontent.com"
NONCE = "nonce-value-123"
KID = "key-one"


def _make_key(kid: str) -> tuple[bytes, dict[str, Any]]:
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = private.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    jwk = jwt.algorithms.RSAAlgorithm.to_jwk(private.public_key(), as_dict=True)
    jwk.update({"kid": kid, "alg": "RS256", "use": "sig"})
    return pem, dict(jwk)


PRIVATE_PEM, PUBLIC_JWK = _make_key(KID)


def _cache(*jwks: dict[str, Any]) -> tuple[GoogleKeyCache, list[int]]:
    calls: list[int] = []

    async def fetch() -> FetchedKeys:
        calls.append(1)
        return FetchedKeys(keys=list(jwks), max_age_seconds=3600)

    return GoogleKeyCache(fetch=fetch), calls


def _payload(**overrides: Any) -> dict[str, Any]:
    now = int(time.time())
    payload: dict[str, Any] = {
        "iss": "https://accounts.google.com",
        "aud": CLIENT_ID,
        "azp": CLIENT_ID,
        "sub": "1234567890",
        "email": "person@example.com",
        "email_verified": True,
        "nonce": NONCE,
        "iat": now,
        "exp": now + 3600,
    }
    payload.update(overrides)
    return {k: v for k, v in payload.items() if v is not None}


def _token(
    payload: dict[str, Any] | None = None,
    *,
    key: bytes = PRIVATE_PEM,
    algorithm: str = "RS256",
    kid: str | None = KID,
) -> str:
    headers = {"kid": kid} if kid else {}
    return jwt.encode(payload or _payload(), key, algorithm=algorithm, headers=headers)


async def _verify(token: str, cache: GoogleKeyCache | None = None) -> GoogleClaims:
    return await verify_id_token(
        token, keys=cache or _cache(PUBLIC_JWK)[0], client_id=CLIENT_ID, nonce=NONCE
    )


async def test_a_valid_token_yields_the_claims() -> None:
    claims = await _verify(_token())
    assert claims == GoogleClaims(
        subject="1234567890", email="person@example.com", email_verified=True
    )


@pytest.mark.parametrize("issuer", ["accounts.google.com", "https://accounts.google.com"])
async def test_both_google_issuer_spellings_are_accepted(issuer: str) -> None:
    assert (await _verify(_token(_payload(iss=issuer)))).subject == "1234567890"


@pytest.mark.parametrize(
    "issuer", ["http://accounts.google.com", "https://evil.example", "accounts.google.com.evil.io"]
)
async def test_any_other_issuer_is_refused(issuer: str) -> None:
    with pytest.raises(GoogleTokenInvalidError):
        await _verify(_token(_payload(iss=issuer)))


async def test_a_token_for_another_client_is_refused() -> None:
    with pytest.raises(GoogleTokenInvalidError):
        await _verify(_token(_payload(aud="someone-elses-client")))


async def test_a_mismatched_authorized_party_is_refused() -> None:
    with pytest.raises(GoogleTokenInvalidError):
        await _verify(_token(_payload(azp="someone-elses-client")))


async def test_an_expired_token_is_refused() -> None:
    old = int(time.time()) - 7200
    with pytest.raises(GoogleTokenInvalidError):
        await _verify(_token(_payload(iat=old - 60, exp=old)))


async def test_a_token_issued_in_the_future_is_refused() -> None:
    future = int(time.time()) + 3600
    with pytest.raises(GoogleTokenInvalidError):
        await _verify(_token(_payload(iat=future, exp=future + 3600)))


async def test_a_token_older_than_ten_minutes_is_refused_even_if_unexpired() -> None:
    issued = int(time.time()) - 1200
    with pytest.raises(GoogleTokenInvalidError, match="too old"):
        await _verify(_token(_payload(iat=issued, exp=issued + 7200)))


async def test_the_clock_may_be_a_little_off() -> None:
    soon = int(time.time()) + 30
    assert (await _verify(_token(_payload(iat=soon)))).subject == "1234567890"


@pytest.mark.parametrize("nonce", ["a-different-nonce", None])
async def test_a_wrong_or_missing_nonce_is_refused(nonce: str | None) -> None:
    with pytest.raises(GoogleTokenInvalidError, match="nonce"):
        await _verify(_token(_payload(nonce=nonce)))


@pytest.mark.parametrize("missing", ["exp", "iat", "iss", "aud", "sub"])
async def test_a_required_claim_missing_is_refused(missing: str) -> None:
    payload = _payload()
    del payload[missing]
    with pytest.raises(GoogleTokenInvalidError):
        await _verify(_token(payload))


async def test_a_token_signed_by_another_key_is_refused() -> None:
    other_pem, _ = _make_key(KID)
    with pytest.raises(GoogleTokenInvalidError):
        await _verify(_token(key=other_pem))


async def test_alg_none_is_refused() -> None:
    unsigned = jwt.encode(_payload(), None, algorithm="none", headers={"kid": KID})
    with pytest.raises(GoogleTokenInvalidError, match="algorithm"):
        await _verify(unsigned)


async def test_an_hmac_token_signed_with_the_public_key_is_refused() -> None:
    forged = jwt.encode(
        _payload(),
        "public-key-as-secret-padding-0123456789",
        algorithm="HS256",
        headers={"kid": KID},
    )
    with pytest.raises(GoogleTokenInvalidError, match="algorithm"):
        await _verify(forged)


async def test_garbage_is_refused() -> None:
    with pytest.raises(GoogleTokenInvalidError):
        await _verify("not-a-jwt")


async def test_a_token_without_a_key_id_is_refused() -> None:
    with pytest.raises(GoogleTokenInvalidError, match="key id"):
        await _verify(_token(kid=None))


@pytest.mark.parametrize("verified", [False, "false", "yes", 1, None])
async def test_only_a_true_email_verified_counts(verified: Any) -> None:
    claims = await _verify(_token(_payload(email_verified=verified)))
    assert claims.email_verified is False


async def test_the_string_true_counts_as_verified() -> None:
    assert (await _verify(_token(_payload(email_verified="true")))).email_verified is True


async def test_a_missing_email_is_reported_as_none() -> None:
    claims = await _verify(_token(_payload(email=None, email_verified=None)))
    assert claims.email is None
    assert claims.email_verified is False


@pytest.mark.parametrize("subject", ["", "x" * 256, 12345])
async def test_a_bad_subject_is_refused(subject: Any) -> None:
    with pytest.raises(GoogleTokenInvalidError):
        await _verify(_token(_payload(sub=subject)))


async def test_keys_are_fetched_once_and_cached() -> None:
    cache, calls = _cache(PUBLIC_JWK)
    await _verify(_token(), cache)
    await _verify(_token(), cache)
    assert len(calls) == 1


async def test_an_unknown_kid_refetches_once_when_the_keys_are_old_enough() -> None:
    new_pem, new_jwk = _make_key("key-two")
    state = {"rotated": False}
    calls: list[int] = []

    async def fetch() -> FetchedKeys:
        calls.append(1)
        keys = [PUBLIC_JWK, new_jwk] if state["rotated"] else [PUBLIC_JWK]
        return FetchedKeys(keys=keys, max_age_seconds=3600)

    cache = GoogleKeyCache(fetch=fetch)
    await _verify(_token(), cache)
    assert len(calls) == 1

    state["rotated"] = True
    cache._last_fetch_at = float("-inf")  # the last fetch is long ago
    claims = await _verify(_token(key=new_pem, kid="key-two"), cache)
    assert claims.subject == "1234567890"
    assert len(calls) == 2


async def test_an_unknown_kid_does_not_refetch_again_within_a_minute() -> None:
    cache, calls = _cache(PUBLIC_JWK)
    await _verify(_token(), cache)
    other_pem, _ = _make_key("never-published")
    for _ in range(3):
        with pytest.raises(GoogleTokenInvalidError, match="unknown signing key"):
            await _verify(_token(key=other_pem, kid="never-published"), cache)
    assert len(calls) == 1


async def test_the_clock_argument_is_honoured_for_the_age_check() -> None:
    token = _token()
    later = datetime.fromtimestamp(time.time() + 1200, tz=UTC)
    with pytest.raises(GoogleTokenInvalidError, match="too old"):
        await verify_id_token(
            token, keys=_cache(PUBLIC_JWK)[0], client_id=CLIENT_ID, nonce=NONCE, now=later
        )
