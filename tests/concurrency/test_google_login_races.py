"""VS-051 races on real PostgreSQL: simultaneous Google sign-ins for one address.

The unique indexes (live email, Google `sub`, one Google account per user) decide, never a prior
read: so no race yields two accounts, a duplicate link, or a 500."""

import asyncio
from collections.abc import AsyncIterator, Callable
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.integrations.captcha.fake import FAKE_CAPTCHA_PASS
from app.integrations.google.factory import get_google_oidc
from app.integrations.google.fake import FakeGoogleOidc
from app.integrations.google.ports import GoogleClaims
from tests.integration.deep_support import PASSWORD, async_client, running_app, unique_email
from tests.integration.identity.google_support import (
    CALLBACK,
    START,
    google_env_on,
    google_env_restore,
    scalar,
)

pytestmark = [
    pytest.mark.integration,
    pytest.mark.concurrency,
    pytest.mark.usefixtures("configured_app"),
]


class _GoogleByCode(FakeGoogleOidc):
    """Each authorization code is a different Google account."""

    def __init__(self, accounts: dict[str, GoogleClaims]) -> None:
        super().__init__()
        self.accounts = accounts

    async def exchange_and_verify(
        self, *, code: str, code_verifier: str, nonce: str
    ) -> GoogleClaims:
        return self.accounts[code]


@pytest_asyncio.fixture
async def app(make_app: Callable[[], FastAPI]) -> AsyncIterator[FastAPI]:
    saved = google_env_on()
    try:
        async with running_app(make_app) as running:
            yield running
    finally:
        google_env_restore(saved)


async def _round_trip(app: FastAPI, code: str) -> httpx.Response:
    """A browser's start and callback, from an IP of its own."""
    async with async_client(app) as client:
        started = await client.get(START)
        assert started.status_code == 302, started.text
        state = parse_qs(urlparse(started.headers["location"]).query)["state"][0]
        return await client.get(CALLBACK, params={"state": state, "code": code})


def _signed_in(response: httpx.Response) -> bool:
    names = {raw.split("=", 1)[0] for raw in response.headers.get_list("set-cookie")}
    return {"access_token", "refresh_token"} <= names


def _error(response: httpx.Response) -> str | None:
    return parse_qs(urlparse(response.headers["location"]).query).get("error", [None])[0]


async def test_two_callbacks_for_one_new_google_account_make_one_account(
    app: FastAPI, db_session: AsyncSession
) -> None:
    email = unique_email("race")
    google = GoogleClaims(subject=f"sub-{email}", email=email, email_verified=True)
    app.dependency_overrides[get_google_oidc] = lambda: _GoogleByCode({"a": google, "b": google})

    first, second = await asyncio.gather(_round_trip(app, "a"), _round_trip(app, "b"))

    assert first.status_code == second.status_code == 302
    assert _signed_in(first) and _signed_in(second), (first.headers, second.headers)
    users = await scalar(db_session, "SELECT count(*) FROM users WHERE email = :e", e=email)
    links = await scalar(
        db_session, "SELECT count(*) FROM oauth_identities WHERE subject = :s", s=google.subject
    )
    assert (users, links) == (1, 1)


async def test_two_google_accounts_claiming_one_new_address_make_one_account_and_one_refusal(
    app: FastAPI, db_session: AsyncSession
) -> None:
    email = unique_email("race")
    one = GoogleClaims(subject=f"one-{email}", email=email, email_verified=True)
    two = GoogleClaims(subject=f"two-{email}", email=email, email_verified=True)
    app.dependency_overrides[get_google_oidc] = lambda: _GoogleByCode({"a": one, "b": two})

    results = await asyncio.gather(_round_trip(app, "a"), _round_trip(app, "b"))

    assert sorted(_signed_in(r) for r in results) == [False, True], [r.headers for r in results]
    refused = next(r for r in results if not _signed_in(r))
    assert _error(refused) == "google_other_account_linked"
    users = await scalar(db_session, "SELECT count(*) FROM users WHERE email = :e", e=email)
    links = await scalar(
        db_session,
        "SELECT count(*) FROM oauth_identities o JOIN users u ON u.id = o.user_id "
        "WHERE u.email = :e",
        e=email,
    )
    assert (users, links) == (1, 1)


async def test_google_racing_a_password_registration_never_errors_and_ends_verified(
    app: FastAPI, db_session: AsyncSession
) -> None:
    email = unique_email("race")
    google = GoogleClaims(subject=f"sub-{email}", email=email, email_verified=True)
    app.dependency_overrides[get_google_oidc] = lambda: _GoogleByCode({"a": google})

    async def register() -> httpx.Response:
        async with async_client(app) as client:
            return await client.post(
                "/api/v1/auth/register",
                json={"captcha_token": FAKE_CAPTCHA_PASS, "email": email, "password": PASSWORD},
            )

    registered, signed_in = await asyncio.gather(register(), _round_trip(app, "a"))

    assert registered.status_code == 202, registered.text
    assert _signed_in(signed_in), signed_in.headers
    row = (
        await db_session.execute(
            text(
                "SELECT count(*) AS n, bool_and(email_verified_at IS NOT NULL) AS verified, "
                "bool_and(password_hash IS NULL) AS no_password FROM users WHERE email = :e"
            ),
            {"e": email},
        )
    ).one()
    # One live account, verified by Google. Whichever order the two ran in, the password a
    # squatter might have set is gone, or was never accepted.
    assert tuple(row) == (1, True, True)
