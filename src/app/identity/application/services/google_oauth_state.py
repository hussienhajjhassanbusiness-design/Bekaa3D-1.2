"""State for one Google sign-in round trip (VS-051 plan 1.3).

The `g_oauth` cookie carries the state, nonce, PKCE verifier, purpose and the validated return
path, signed with a key *derived* from JWT_SIGNING_KEY (so it is a different key and needs no
new env var). Redis adds two things a cookie cannot: a single-use marker for the state, and the
short-lived "just re-confirmed with Google" proof for account deletion."""

import base64
import hashlib
import hmac
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal
from uuid import UUID

import jwt

from app.core.config import get_settings
from app.identity.domain.exceptions import InvalidSessionError

STATE_COOKIE = "g_oauth"
# The cookie only needs to travel to the callback.
STATE_COOKIE_PATH = "/api/v1/auth/google"
FLOW_TTL = timedelta(minutes=10)
REAUTH_PROOF_TTL_SECONDS = 300
MAX_RETURN_TO_LENGTH = 300
DEFAULT_RETURN_TO = "/"

_ALGORITHM = "HS256"
_KEY_LABEL = b"google-oauth-state-v1"
_TYP = "google_oauth_state"

Purpose = Literal["login", "reauth"]


@dataclass(frozen=True)
class OAuthFlow:
    state: str
    nonce: str
    code_verifier: str
    return_to: str
    purpose: Purpose
    user_id: UUID | None


def new_flow(*, return_to: str, purpose: Purpose, user_id: UUID | None) -> OAuthFlow:
    return OAuthFlow(
        state=secrets.token_urlsafe(32),
        nonce=secrets.token_urlsafe(32),
        # RFC 7636: 43-128 characters; 64 random bytes encode to 86.
        code_verifier=secrets.token_urlsafe(64),
        return_to=return_to,
        purpose=purpose,
        user_id=user_id,
    )


def code_challenge(verifier: str) -> str:
    """RFC 7636 S256: BASE64URL(SHA256(verifier)) without padding."""
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _key() -> bytes:
    return hmac.new(
        get_settings().jwt_signing_key.encode("utf-8"), _KEY_LABEL, hashlib.sha256
    ).digest()


def sign_flow(flow: OAuthFlow, *, now: datetime | None = None) -> str:
    issued = now or datetime.now(UTC)
    return jwt.encode(
        {
            "typ": _TYP,
            "state": flow.state,
            "nonce": flow.nonce,
            "cv": flow.code_verifier,
            "rt": flow.return_to,
            "purpose": flow.purpose,
            "uid": str(flow.user_id) if flow.user_id else None,
            "iat": int(issued.timestamp()),
            "exp": int((issued + FLOW_TTL).timestamp()),
        },
        _key(),
        algorithm=_ALGORITHM,
    )


def read_flow(token: str | None) -> OAuthFlow:
    """The flow in a cookie, or `InvalidSessionError` for missing, forged, expired or wrong kind."""
    if not token:
        raise InvalidSessionError()
    try:
        claims = jwt.decode(
            token,
            _key(),
            algorithms=[_ALGORITHM],
            options={"require": ["exp", "iat", "typ"]},
        )
        if claims.get("typ") != _TYP:
            raise InvalidSessionError()
        purpose = claims["purpose"]
        if purpose not in ("login", "reauth"):
            raise InvalidSessionError()
        raw_uid = claims.get("uid")
        return OAuthFlow(
            state=str(claims["state"]),
            nonce=str(claims["nonce"]),
            code_verifier=str(claims["cv"]),
            return_to=safe_return_to(str(claims["rt"])),
            purpose=purpose,
            user_id=UUID(raw_uid) if raw_uid else None,
        )
    except (jwt.PyJWTError, KeyError, ValueError, TypeError) as exc:
        raise InvalidSessionError() from exc


def states_match(expected: str, presented: str | None) -> bool:
    return presented is not None and hmac.compare_digest(
        expected.encode("utf-8"), presented.encode("utf-8")
    )


def safe_return_to(raw: str | None) -> str:
    """A same-site path or `/`. The redirect target is FRONTEND_BASE_URL plus this, so even a
    sloppy value cannot leave the site; the checks keep it a plain path all the same."""
    if not raw or len(raw) > MAX_RETURN_TO_LENGTH:
        return DEFAULT_RETURN_TO
    if not raw.startswith("/") or raw.startswith("//") or "\\" in raw:
        return DEFAULT_RETURN_TO
    if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in raw):
        return DEFAULT_RETURN_TO
    if "://" in raw.split("?", 1)[0]:
        return DEFAULT_RETURN_TO
    return raw


def _state_marker_key(state: str) -> str:
    return "google_oauth_used:" + hashlib.sha256(state.encode("utf-8")).hexdigest()


def _reauth_key(user_id: UUID) -> str:
    return f"google_reauth:{user_id}"


class GoogleOAuthStore:
    """The Redis half. Fails closed: a Redis error propagates and the sign-in is refused."""

    def __init__(self, redis: Any) -> None:
        self._redis = redis

    async def claim_state(self, state: str) -> bool:
        """True exactly once per state; a replayed callback gets False."""
        return bool(
            await self._redis.set(
                _state_marker_key(state), "1", nx=True, ex=int(FLOW_TTL.total_seconds())
            )
        )

    async def grant_reauth(self, user_id: UUID) -> None:
        await self._redis.set(_reauth_key(user_id), "1", ex=REAUTH_PROOF_TTL_SECONDS)

    async def has_reauth(self, user_id: UUID) -> bool:
        return bool(await self._redis.exists(_reauth_key(user_id)))

    async def clear_reauth(self, user_id: UUID) -> None:
        await self._redis.delete(_reauth_key(user_id))
