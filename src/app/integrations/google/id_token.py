"""ID token verification against Google's published signing keys (VS-051 plan 1.3).

PyJWT does the signature and the standard claims; the rest (issuer spellings, `azp`, nonce,
`email_verified`, token age) is checked here. Algorithms are an allow-list of exactly one, so
`none` and `HS*` tokens are refused before any key is touched."""

import hmac
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

import jwt

from app.integrations.google.ports import GoogleClaims, GoogleTokenInvalidError

GOOGLE_ISSUERS = frozenset({"accounts.google.com", "https://accounts.google.com"})
_ALGORITHM = "RS256"
CLOCK_LEEWAY_SECONDS = 60
MAX_TOKEN_AGE_SECONDS = 600
MAX_SUBJECT_LENGTH = 255
# Keys are cached for as long as Google says, never longer than this nor shorter than the floor.
KEY_CACHE_MAX_SECONDS = 3600
KEY_CACHE_MIN_SECONDS = 60
# An unknown `kid` triggers one refetch, and never more often than this.
UNKNOWN_KID_REFETCH_SECONDS = 60


@dataclass(frozen=True)
class FetchedKeys:
    keys: list[dict[str, Any]]
    max_age_seconds: int


@dataclass
class GoogleKeyCache:
    """Process-wide cache of Google's JWKS. `fetch` is the only network call."""

    fetch: Callable[[], Awaitable[FetchedKeys]]
    _keys: dict[str, dict[str, Any]] = field(default_factory=dict)
    _expires_at: float = 0.0
    _last_fetch_at: float = float("-inf")

    async def _refresh(self) -> None:
        fetched = await self.fetch()
        ttl = min(max(fetched.max_age_seconds, KEY_CACHE_MIN_SECONDS), KEY_CACHE_MAX_SECONDS)
        now = time.monotonic()
        self._keys = {str(k["kid"]): k for k in fetched.keys if "kid" in k}
        self._expires_at = now + ttl
        self._last_fetch_at = now

    async def key_for(self, kid: str) -> dict[str, Any] | None:
        if time.monotonic() >= self._expires_at:
            await self._refresh()
        if kid in self._keys:
            return self._keys[kid]
        # Unknown kid: Google may have rotated. One refetch, rate-limited, then give up.
        if time.monotonic() - self._last_fetch_at >= UNKNOWN_KID_REFETCH_SECONDS:
            await self._refresh()
        return self._keys.get(kid)


def _truthy_verified(value: object) -> bool:
    """Google sends the boolean, and has sent the string "true"; nothing else counts."""
    return value is True or value == "true"


async def verify_id_token(
    token: str,
    *,
    keys: GoogleKeyCache,
    client_id: str,
    nonce: str,
    now: datetime | None = None,
) -> GoogleClaims:
    try:
        header = jwt.get_unverified_header(token)
    except jwt.PyJWTError as exc:
        raise GoogleTokenInvalidError("malformed id token") from exc
    if header.get("alg") != _ALGORITHM:
        raise GoogleTokenInvalidError("unexpected signing algorithm")
    kid = header.get("kid")
    if not isinstance(kid, str) or not kid:
        raise GoogleTokenInvalidError("id token has no key id")
    jwk = await keys.key_for(kid)
    if jwk is None:
        raise GoogleTokenInvalidError("unknown signing key")

    try:
        public_key = jwt.PyJWK(jwk, algorithm=_ALGORITHM).key
        claims = jwt.decode(
            token,
            public_key,
            algorithms=[_ALGORITHM],
            audience=client_id,
            leeway=CLOCK_LEEWAY_SECONDS,
            # `iss` has two accepted spellings, which PyJWT's single-value check cannot say.
            options={"require": ["exp", "iat", "iss", "aud", "sub"], "verify_iss": False},
        )
    except jwt.PyJWTError as exc:
        raise GoogleTokenInvalidError(type(exc).__name__) from exc

    if claims.get("iss") not in GOOGLE_ISSUERS:
        raise GoogleTokenInvalidError("wrong issuer")
    azp = claims.get("azp")
    if azp is not None and azp != client_id:
        raise GoogleTokenInvalidError("wrong authorized party")
    issued_at = claims.get("iat")
    current = (now or datetime.now(UTC)).timestamp()
    if not isinstance(issued_at, int | float) or current - issued_at > MAX_TOKEN_AGE_SECONDS:
        raise GoogleTokenInvalidError("id token too old")
    token_nonce = claims.get("nonce")
    if not isinstance(token_nonce, str) or not hmac.compare_digest(token_nonce, nonce):
        raise GoogleTokenInvalidError("nonce mismatch")
    subject = claims.get("sub")
    if not isinstance(subject, str) or not 1 <= len(subject) <= MAX_SUBJECT_LENGTH:
        raise GoogleTokenInvalidError("bad subject")
    email = claims.get("email")
    return GoogleClaims(
        subject=subject,
        email=email.strip() if isinstance(email, str) and email.strip() else None,
        email_verified=_truthy_verified(claims.get("email_verified")),
    )
