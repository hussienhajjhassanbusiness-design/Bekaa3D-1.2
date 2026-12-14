"""Tests and development only: a Google that returns whatever the test sets up."""

from urllib.parse import urlencode

from app.integrations.google.ports import GoogleClaims, GoogleOidcPort

FAKE_AUTHORIZATION_ENDPOINT = "https://accounts.google.test/o/oauth2/v2/auth"


class FakeGoogleOidc(GoogleOidcPort):
    """`claims` is what the next exchange returns; `error` is raised instead when set."""

    def __init__(self, claims: GoogleClaims | None = None, error: Exception | None = None) -> None:
        self.claims = claims
        self.error = error
        self.exchanges: list[tuple[str, str, str]] = []
        self.urls: list[str] = []

    def authorization_url(self, *, state: str, nonce: str, code_challenge: str, prompt: str) -> str:
        url = (
            FAKE_AUTHORIZATION_ENDPOINT
            + "?"
            + urlencode(
                {
                    "state": state,
                    "nonce": nonce,
                    "code_challenge": code_challenge,
                    "prompt": prompt,
                }
            )
        )
        self.urls.append(url)
        return url

    async def exchange_and_verify(
        self, *, code: str, code_verifier: str, nonce: str
    ) -> GoogleClaims:
        self.exchanges.append((code, code_verifier, nonce))
        if self.error is not None:
            raise self.error
        if self.claims is None:
            raise AssertionError("FakeGoogleOidc has no claims set")
        return self.claims
