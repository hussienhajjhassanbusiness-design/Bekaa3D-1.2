"""VS-051: the signed one-shot cookie, PKCE, the return path, and the Redis markers."""

import uuid
from datetime import UTC, datetime, timedelta

import jwt
import pytest

from app.core.config import get_settings
from app.identity.application.services.google_oauth_state import (
    DEFAULT_RETURN_TO,
    FLOW_TTL,
    GoogleOAuthStore,
    code_challenge,
    new_flow,
    read_flow,
    safe_return_to,
    sign_flow,
    states_match,
)
from app.identity.domain.exceptions import InvalidSessionError


def test_the_pkce_challenge_matches_the_rfc_7636_appendix_b_vector() -> None:
    verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    assert code_challenge(verifier) == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"


def test_a_flow_round_trips_through_its_cookie() -> None:
    user_id = uuid.uuid4()
    flow = new_flow(return_to="/shop?x=1", purpose="reauth", user_id=user_id)
    again = read_flow(sign_flow(flow))
    assert again == flow


def test_every_flow_gets_fresh_secrets() -> None:
    a = new_flow(return_to="/", purpose="login", user_id=None)
    b = new_flow(return_to="/", purpose="login", user_id=None)
    assert len({a.state, b.state, a.nonce, b.nonce, a.code_verifier, b.code_verifier}) == 6
    assert 43 <= len(a.code_verifier) <= 128


def test_a_missing_or_garbage_cookie_is_refused() -> None:
    for bad in (None, "", "garbage", "a.b.c"):
        with pytest.raises(InvalidSessionError):
            read_flow(bad)


def test_a_tampered_cookie_is_refused() -> None:
    token = sign_flow(new_flow(return_to="/", purpose="login", user_id=None))
    head, body, signature = token.split(".")
    flipped = signature[:-2] + ("AA" if not signature.endswith("AA") else "BB")
    with pytest.raises(InvalidSessionError):
        read_flow(f"{head}.{body}.{flipped}")


def test_an_expired_cookie_is_refused() -> None:
    long_ago = datetime.now(UTC) - FLOW_TTL - timedelta(minutes=1)
    token = sign_flow(new_flow(return_to="/", purpose="login", user_id=None), now=long_ago)
    with pytest.raises(InvalidSessionError):
        read_flow(token)


def test_a_session_token_signed_with_the_jwt_key_is_not_a_flow_cookie() -> None:
    """The cookie key is derived, so the raw JWT key (or an access token) cannot forge one."""
    forged = jwt.encode(
        {
            "typ": "google_oauth_state",
            "state": "s",
            "nonce": "n",
            "cv": "v",
            "rt": "/",
            "purpose": "login",
            "uid": None,
            "iat": int(datetime.now(UTC).timestamp()),
            "exp": int((datetime.now(UTC) + timedelta(minutes=5)).timestamp()),
        },
        get_settings().jwt_signing_key,
        algorithm="HS256",
    )
    with pytest.raises(InvalidSessionError):
        read_flow(forged)


def test_a_cookie_of_another_kind_is_refused() -> None:
    from app.identity.application.services import google_oauth_state as module

    other = jwt.encode(
        {"typ": "access", "exp": int((datetime.now(UTC) + timedelta(minutes=5)).timestamp()),
         "iat": int(datetime.now(UTC).timestamp())},
        module._key(),
        algorithm="HS256",
    )  # fmt: skip
    with pytest.raises(InvalidSessionError):
        read_flow(other)


def test_states_are_compared_exactly() -> None:
    assert states_match("abc", "abc")
    assert not states_match("abc", "abd")
    assert not states_match("abc", None)
    assert not states_match("abc", "")


@pytest.mark.parametrize(
    "path",
    ["/", "/shop", "/shop?category=lamps&page=2", "/account/privacy", "/checkout#top"],
)
def test_ordinary_paths_are_kept(path: str) -> None:
    assert safe_return_to(path) == path


@pytest.mark.parametrize(
    "path",
    [
        None,
        "",
        "shop",
        "//evil.example",
        "//evil.example/x",
        "/\\evil.example",
        "\\\\evil.example",
        "https://evil.example",
        "http://evil.example/x",
        "javascript:alert(1)",
        "/shop\r\nSet-Cookie: a=b",
        "/shop\x00",
        "/x" * 200,
        "/redirect://evil.example",
    ],
)
def test_anything_that_could_leave_the_site_becomes_the_home_page(path: str | None) -> None:
    assert safe_return_to(path) == DEFAULT_RETURN_TO


class _FakeRedis:
    def __init__(self) -> None:
        self.data: dict[str, str] = {}
        self.ttls: dict[str, int] = {}

    async def set(self, key: str, value: str, *, nx: bool = False, ex: int | None = None) -> bool:
        if nx and key in self.data:
            return False
        self.data[key] = value
        if ex is not None:
            self.ttls[key] = ex
        return True

    async def exists(self, key: str) -> int:
        return int(key in self.data)

    async def delete(self, key: str) -> int:
        return int(self.data.pop(key, None) is not None)


async def test_a_state_can_be_claimed_exactly_once() -> None:
    redis = _FakeRedis()
    store = GoogleOAuthStore(redis)
    assert await store.claim_state("state-1") is True
    assert await store.claim_state("state-1") is False
    assert await store.claim_state("state-2") is True
    # Only a digest of the state is a key, never the state itself.
    assert all("state-1" not in key for key in redis.data)


async def test_the_reauth_proof_is_short_lived_per_user_and_clearable() -> None:
    redis = _FakeRedis()
    store = GoogleOAuthStore(redis)
    me, someone_else = uuid.uuid4(), uuid.uuid4()
    assert await store.has_reauth(me) is False
    await store.grant_reauth(me)
    assert await store.has_reauth(me) is True
    assert await store.has_reauth(someone_else) is False
    assert max(redis.ttls.values()) <= 300
    await store.clear_reauth(me)
    assert await store.has_reauth(me) is False
