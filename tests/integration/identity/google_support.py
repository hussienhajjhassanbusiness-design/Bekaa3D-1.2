"""Shared setup for the VS-051 Continue with Google tests: a flag-on environment, a fake Google,
and helpers that drive the start -> callback round trip the way a browser would."""

import os
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.identity.infrastructure.models import UserModel
from app.integrations.google.factory import get_google_oidc
from app.integrations.google.fake import FakeGoogleOidc
from app.integrations.google.ports import GoogleClaims
from tests.integration.deep_support import client_for

START = "/api/v1/auth/google/start"
REAUTH = "/api/v1/auth/google/reauth"
CALLBACK = "/api/v1/auth/google/callback"
PROVIDERS = "/api/v1/auth/providers"
STATE_COOKIE_PATH = "/api/v1/auth/google"
# Python's cookiejar appends ".local" to a dotless host.
TEST_DOMAIN = "testserver.local"

GOOGLE_ENV = {
    "GOOGLE_OAUTH_ENABLED": "true",
    "GOOGLE_CLIENT_ID": "test-client.apps.googleusercontent.com",
    "GOOGLE_CLIENT_SECRET": "test-client-secret",
}
FRONTEND = "http://localhost:3000"


def google_env_on() -> dict[str, str | None]:
    """Turn the three variables on; returns what to restore."""
    saved = {key: os.environ.get(key) for key in GOOGLE_ENV}
    os.environ.update(GOOGLE_ENV)
    get_settings.cache_clear()
    return saved


def google_env_restore(saved: dict[str, str | None]) -> None:
    for key, value in saved.items():
        if value is None:
            os.environ.pop(key, None)
        else:
            os.environ[key] = value
    get_settings.cache_clear()


@pytest.fixture
def google_on(configured_app: None) -> Iterator[FakeGoogleOidc]:
    """The feature switched on, with a fake Google behind the port on the shared `app`."""
    from app.main import app

    saved = google_env_on()
    fake = FakeGoogleOidc()
    app.dependency_overrides[get_google_oidc] = lambda: fake
    yield fake
    app.dependency_overrides.pop(get_google_oidc, None)
    google_env_restore(saved)


def new_client(app: FastAPI) -> TestClient:
    """A browser: its own IP (so its own rate-limit buckets) and redirects not followed."""
    return client_for(app, follow_redirects=False)


def claims(
    *, email: str | None = None, subject: str | None = None, verified: bool = True
) -> GoogleClaims:
    return GoogleClaims(
        subject=subject or f"sub-{uuid.uuid4().hex}",
        email=email if email is not None else f"g-{uuid.uuid4().hex}@example.com",
        email_verified=verified,
    )


def begin(client: TestClient, *, path: str = START, return_to: str | None = None) -> str:
    """Hit start (or reauth); returns the `state` Google would be given back."""
    params = {"returnTo": return_to} if return_to is not None else {}
    response = client.get(path, params=params)
    assert response.status_code == 302, response.text
    location = response.headers["location"]
    assert location.startswith("https://accounts.google.test/"), location
    return str(parse_qs(urlparse(location).query)["state"][0])


def callback(
    client: TestClient, *, state: str | None, code: str = "auth-code", **extra: str
) -> Response:
    params: dict[str, str] = dict(extra)
    if state is not None:
        params["state"] = state
    if code and "error" not in params:
        params["code"] = code
    response: Response = client.get(CALLBACK, params=params)
    return response


def sign_in(
    client: TestClient,
    fake: FakeGoogleOidc,
    google: GoogleClaims,
    *,
    return_to: str | None = None,
) -> Response:
    """The whole round trip for a Google account `google`; returns the callback response."""
    fake.claims = google
    state = begin(client, return_to=return_to)
    return callback(client, state=state)


def location(response: Response) -> str:
    return str(response.headers["location"])


def error_code(response: Response) -> str:
    """The `error` (or `google_error`) code a failed round trip redirected with."""
    query = parse_qs(urlparse(location(response)).query)
    return (query.get("error") or query["google_error"])[0]


def set_cookie_names(response: Response) -> set[str]:
    return {raw.split("=", 1)[0] for raw in response.headers.get_list("set-cookie")}


def clears_state_cookie(response: Response) -> bool:
    return any(
        raw.startswith("g_oauth=") and "max-age=0" in raw.lower()
        for raw in response.headers.get_list("set-cookie")
    )


def assert_no_session(response: Response) -> None:
    assert {"access_token", "refresh_token", "csrf_token"}.isdisjoint(set_cookie_names(response))


async def passwordless_user(
    db: AsyncSession, *, email: str | None = None, verified: bool = True
) -> UserModel:
    row = UserModel(
        email=email or f"pw-{uuid.uuid4().hex}@example.com",
        password_hash=None,
        email_verified_at=datetime.now(UTC) if verified else None,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return row


async def link_google(db: AsyncSession, user_id: uuid.UUID, subject: str, email: str) -> None:
    await db.execute(
        text(
            "INSERT INTO oauth_identities (user_id, provider, subject, email_at_link) "
            "VALUES (:u, 'google', :s, :e)"
        ),
        {"u": user_id, "s": subject, "e": email},
    )
    await db.commit()


async def scalar(db: AsyncSession, sql: str, **params: Any) -> Any:
    return (await db.execute(text(sql), params)).scalar()


async def audit_count(db: AsyncSession, action: str, entity_id: uuid.UUID) -> int:
    return int(
        await scalar(
            db,
            "SELECT count(*) FROM audit_logs WHERE action = :a AND entity_id = :e",
            a=action,
            e=entity_id,
        )
    )


async def refusal_logged(db: AsyncSession, user_id: uuid.UUID, reason: str) -> bool:
    return bool(
        await scalar(
            db,
            "SELECT count(*) FROM audit_logs WHERE action = 'user.login_failed' "
            "AND entity_id = :u AND after_data->'reasons'->>:r IS NOT NULL",
            u=user_id,
            r=f"google_{reason}",
        )
    )
