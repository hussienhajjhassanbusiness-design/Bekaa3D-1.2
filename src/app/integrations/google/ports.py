"""The port the Google sign-in flow depends on (VS-051). The real adapter talks to Google with
httpx; tests swap in `FakeGoogleOidc`, so no test touches the network."""

from abc import ABC, abstractmethod
from dataclasses import dataclass


@dataclass(frozen=True)
class GoogleClaims:
    """What a verified ID token tells us. Nothing else from Google is read or kept."""

    subject: str
    email: str | None
    email_verified: bool


class GoogleOidcError(Exception):
    """Base class; never carries a token, a code or Google's error text."""


class GoogleTokenInvalidError(GoogleOidcError):
    """Google refused the code, or the ID token failed a check: the sign-in is not trusted."""


class GoogleUnavailableError(GoogleOidcError):
    """No verdict (network, Google 5xx, or our own OAuth client is misconfigured)."""


class GoogleOidcPort(ABC):
    @abstractmethod
    def authorization_url(self, *, state: str, nonce: str, code_challenge: str, prompt: str) -> str:
        """The Google consent URL for this flow (pure; no network)."""
        raise NotImplementedError

    @abstractmethod
    async def exchange_and_verify(
        self, *, code: str, code_verifier: str, nonce: str
    ) -> GoogleClaims:
        """Trade the code for an ID token and return its verified claims, or raise."""
        raise NotImplementedError
