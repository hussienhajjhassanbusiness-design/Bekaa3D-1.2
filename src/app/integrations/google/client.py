"""The real Google OIDC adapter: authorization-code exchange and key fetch over httpx.

Endpoints are pinned constants (no discovery document to fetch or poison). The client secret,
the authorization code, the PKCE verifier and the tokens are never logged."""

import re
from urllib.parse import urlencode

import httpx
import structlog

from app.integrations.google.id_token import FetchedKeys, GoogleKeyCache, verify_id_token
from app.integrations.google.ports import (
    GoogleClaims,
    GoogleOidcPort,
    GoogleTokenInvalidError,
    GoogleUnavailableError,
)

AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token"
JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
SCOPE = "openid email"
_MAX_AGE = re.compile(r"max-age=(\d+)")

logger = structlog.get_logger()


async def _fetch_keys(
    timeout_seconds: float, transport: httpx.AsyncBaseTransport | None
) -> FetchedKeys:
    try:
        async with httpx.AsyncClient(timeout=timeout_seconds, transport=transport) as client:
            response = await client.get(JWKS_URL)
        response.raise_for_status()
        keys = response.json()["keys"]
        if not isinstance(keys, list):
            raise ValueError("keys is not a list")
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        logger.warning("google_keys_unavailable", reason=type(exc).__name__)
        raise GoogleUnavailableError("could not fetch Google's signing keys") from exc
    match = _MAX_AGE.search(response.headers.get("cache-control", ""))
    return FetchedKeys(
        keys=[k for k in keys if isinstance(k, dict)],
        max_age_seconds=int(match.group(1)) if match else 0,
    )


class GoogleOidcClient(GoogleOidcPort):
    def __init__(
        self,
        *,
        client_id: str,
        client_secret: str,
        redirect_uri: str,
        timeout_seconds: float = 5.0,
        transport: httpx.AsyncBaseTransport | None = None,
        key_cache: GoogleKeyCache | None = None,
    ) -> None:
        self._client_id = client_id
        self._client_secret = client_secret
        self._redirect_uri = redirect_uri
        self._timeout = timeout_seconds
        self._transport = transport
        self._keys = key_cache or GoogleKeyCache(
            fetch=lambda: _fetch_keys(timeout_seconds, transport)
        )

    def authorization_url(self, *, state: str, nonce: str, code_challenge: str, prompt: str) -> str:
        query = urlencode(
            {
                "response_type": "code",
                "client_id": self._client_id,
                "redirect_uri": self._redirect_uri,
                "scope": SCOPE,
                "state": state,
                "nonce": nonce,
                "code_challenge": code_challenge,
                "code_challenge_method": "S256",
                "prompt": prompt,
            }
        )
        return f"{AUTHORIZATION_ENDPOINT}?{query}"

    async def exchange_and_verify(
        self, *, code: str, code_verifier: str, nonce: str
    ) -> GoogleClaims:
        id_token = await self._exchange(code=code, code_verifier=code_verifier)
        return await verify_id_token(
            id_token, keys=self._keys, client_id=self._client_id, nonce=nonce
        )

    async def _exchange(self, *, code: str, code_verifier: str) -> str:
        try:
            async with httpx.AsyncClient(
                timeout=self._timeout, transport=self._transport
            ) as client:
                response = await client.post(
                    TOKEN_ENDPOINT,
                    data={
                        "grant_type": "authorization_code",
                        "code": code,
                        "code_verifier": code_verifier,
                        "client_id": self._client_id,
                        "client_secret": self._client_secret,
                        "redirect_uri": self._redirect_uri,
                    },
                )
        except httpx.HTTPError as exc:
            logger.warning("google_token_unavailable", reason=type(exc).__name__)
            raise GoogleUnavailableError("token endpoint unreachable") from exc
        if response.status_code >= 500:
            logger.warning("google_token_unavailable", status=response.status_code)
            raise GoogleUnavailableError("token endpoint failed")
        if response.status_code != 200:
            error = _error_name(response)
            if error == "invalid_grant":
                # A used, expired or foreign code: the visitor's flow, not our configuration.
                raise GoogleTokenInvalidError("authorization code refused")
            # invalid_client, redirect_uri_mismatch...: our own OAuth client is wrong.
            logger.error("google_oauth_client_rejected", error=error)
            raise GoogleUnavailableError("Google rejected our OAuth client")
        try:
            token = response.json()["id_token"]
        except (ValueError, KeyError, TypeError) as exc:
            raise GoogleTokenInvalidError("no id token in the response") from exc
        if not isinstance(token, str) or not token:
            raise GoogleTokenInvalidError("no id token in the response")
        return token


def _error_name(response: httpx.Response) -> str:
    try:
        value = response.json().get("error")
    except (ValueError, AttributeError):
        return "unknown"
    return value if isinstance(value, str) and len(value) < 64 else "unknown"
