"""VS-051: Continue with Google - the flag, the round trip, and every account rule (ADR-060)."""

import base64
import hashlib
import os
import uuid
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.identity.application.security.token_service import hash_token
from app.identity.domain.enums import UserRole
from app.integrations.google.fake import FakeGoogleOidc
from app.integrations.google.ports import (
    GoogleClaims,
    GoogleTokenInvalidError,
    GoogleUnavailableError,
)
from tests.integration.deep_support import PASSWORD, create_user
from tests.integration.identity.google_support import (
    CALLBACK,
    PROVIDERS,
    REAUTH,
    START,
    STATE_COOKIE_PATH,
    TEST_DOMAIN,
    assert_no_session,
    audit_count,
    begin,
    callback,
    claims,
    clears_state_cookie,
    error_code,
    google_env_on,
    google_env_restore,
    link_google,
    location,
    new_client,
    refusal_logged,
    scalar,
    set_cookie_names,
    sign_in,
)

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("configured_app")]

SESSION_COOKIES = ("access_token", "refresh_token", "csrf_token")


def _frontend() -> str:
    return get_settings().frontend_base_url.rstrip("/")


async def _user_row(db: AsyncSession, email: str) -> dict[str, object] | None:
    result = await db.execute(
        text(
            "SELECT id, role, password_hash, email_verified_at, is_active, auth_epoch "
            "FROM users WHERE email = :e AND deleted_at IS NULL"
        ),
        {"e": email},
    )
    row = result.mappings().first()
    return dict(row) if row else None


async def _identity_count(db: AsyncSession, user_id: uuid.UUID | None = None) -> int:
    if user_id is None:
        return int(await scalar(db, "SELECT count(*) FROM oauth_identities"))
    return int(
        await scalar(db, "SELECT count(*) FROM oauth_identities WHERE user_id = :u", u=user_id)
    )


def _snapshot(client: TestClient) -> dict[str, tuple[str, str]]:
    jar = {}
    for cookie in client.cookies.jar:
        if cookie.name in SESSION_COOKIES and cookie.value is not None:
            jar[cookie.name] = (cookie.value, cookie.path)
    return jar


def _restore(client: TestClient, cookies: dict[str, tuple[str, str]]) -> None:
    client.cookies.clear()
    for name, (value, path) in cookies.items():
        client.cookies.set(name, value, domain=TEST_DOMAIN, path=path)


# --------------------------------------------------------------------------
# The flag
# --------------------------------------------------------------------------


def test_with_the_feature_off_every_google_route_is_a_plain_404() -> None:
    """Production with none of the three variables set: no route, no button."""
    from app.main import app

    with new_client(app) as client:
        unknown = client.get("/api/v1/auth/google/nope")
        for path in (START, CALLBACK, REAUTH):
            response = client.get(path)
            assert response.status_code == 404, path
            body, expected = response.json(), unknown.json()
            for key in ("status", "title", "detail", "code", "type"):
                assert body[key] == expected[key], (path, key)
        assert client.get(PROVIDERS).json() == {"google": False}


def test_the_flag_without_a_credential_is_also_off() -> None:
    from app.main import app

    saved = google_env_on()
    try:
        os.environ["GOOGLE_CLIENT_SECRET"] = ""
        get_settings.cache_clear()
        with new_client(app) as client:
            assert client.get(START).status_code == 404
            assert client.get(PROVIDERS).json() == {"google": False}
    finally:
        google_env_restore(saved)


def test_the_providers_endpoint_reports_google_when_it_is_on(google_on: FakeGoogleOidc) -> None:
    from app.main import app

    with new_client(app) as client:
        response = client.get(PROVIDERS)
    assert response.json() == {"google": True}
    assert response.headers["cache-control"] == "no-store"


# --------------------------------------------------------------------------
# Start
# --------------------------------------------------------------------------


def test_start_redirects_to_google_with_a_locked_down_one_shot_cookie(
    google_on: FakeGoogleOidc,
) -> None:
    from app.main import app

    with new_client(app) as client:
        response = client.get(START, params={"returnTo": "/shop"})
    assert response.status_code == 302
    assert location(response).startswith("https://accounts.google.test/")
    assert response.headers["cache-control"] == "no-store"
    cookie = next(
        raw for raw in response.headers.get_list("set-cookie") if raw.startswith("g_oauth=")
    )
    lowered = cookie.lower()
    assert "httponly" in lowered
    assert f"path={STATE_COOKIE_PATH}" in lowered
    # Lax, never Strict: Google's redirect back is a cross-site navigation.
    assert "samesite=lax" in lowered
    assert "max-age=600" in lowered
    query = parse_qs(urlparse(location(response)).query)
    assert len(query["state"][0]) >= 40 and len(query["nonce"][0]) >= 40
    assert query["prompt"] == ["select_account"]


async def test_the_pkce_verifier_in_the_cookie_matches_the_challenge_sent_to_google(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    with new_client(app) as client:
        sign_in(client, google_on, claims())
    (code, verifier, nonce) = google_on.exchanges[0]
    sent = parse_qs(urlparse(google_on.urls[0]).query)
    digest = hashlib.sha256(verifier.encode()).digest()
    assert sent["code_challenge"] == [base64.urlsafe_b64encode(digest).rstrip(b"=").decode()]
    assert sent["nonce"] == [nonce]
    assert code == "auth-code"


async def test_a_return_path_that_could_leave_the_site_is_dropped(
    google_on: FakeGoogleOidc,
) -> None:
    from app.main import app

    with new_client(app) as client:
        response = sign_in(client, google_on, claims(), return_to="//evil.example/steal")
    assert location(response) == f"{_frontend()}/"


# --------------------------------------------------------------------------
# New account
# --------------------------------------------------------------------------


async def test_a_new_google_email_creates_a_verified_customer_with_no_password_or_email(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    google = claims()
    assert google.email is not None
    with new_client(app) as client:
        response = sign_in(client, google_on, google, return_to="/shop?page=2")
        assert response.status_code == 302
        assert location(response) == f"{_frontend()}/shop?page=2"
        assert set(SESSION_COOKIES) <= set_cookie_names(response)
        assert clears_state_cookie(response)
        assert response.headers["cache-control"] == "no-store"

        profile = client.get("/api/v1/me")
        assert profile.status_code == 200
        assert profile.json()["email"] == google.email
        assert profile.json()["email_verified"] is True
        assert profile.json()["has_password"] is False
        assert profile.json()["google_linked"] is True

    user = await _user_row(db_session, google.email)
    assert user is not None
    assert user["role"] == UserRole.CUSTOMER
    assert user["password_hash"] is None
    assert user["email_verified_at"] is not None
    assert await _identity_count(db_session, user["id"]) == 1  # type: ignore[arg-type]
    # No verification email, no notice: nothing is queued for this address at all.
    assert (
        await scalar(
            db_session,
            "SELECT count(*) FROM email_outbox WHERE recipient_email = :e",
            e=google.email,
        )
        == 0
    )
    assert await audit_count(db_session, "user.registered_via_google", user["id"]) == 1  # type: ignore[arg-type]
    assert (
        await scalar(
            db_session,
            "SELECT count(*) FROM audit_logs WHERE action = 'user.google_logged_in' "
            "AND actor_user_id = :u",
            u=user["id"],
        )
        == 1
    )


async def test_the_same_google_account_signs_in_again_even_after_its_email_changed(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    first = claims()
    assert first.email is not None
    with new_client(app) as client:
        sign_in(client, google_on, first)
        user = await _user_row(db_session, first.email)
        assert user is not None
        changed = claims(subject=first.subject, email=f"renamed-{uuid.uuid4().hex}@example.com")
        response = sign_in(client, google_on, changed)
    assert location(response) == f"{_frontend()}/"
    assert set(SESSION_COOKIES) <= set_cookie_names(response)
    assert changed.email is not None
    assert await _user_row(db_session, changed.email) is None  # no second account
    assert await _identity_count(db_session, user["id"]) == 1  # type: ignore[arg-type]
    assert await audit_count(db_session, "user.registered_via_google", user["id"]) == 1  # type: ignore[arg-type]


# --------------------------------------------------------------------------
# Existing accounts
# --------------------------------------------------------------------------


async def test_a_verified_account_is_linked_keeps_its_password_and_is_told(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    existing = await create_user(db_session)
    google = claims(email=existing.email)
    with new_client(app) as client:
        response = sign_in(client, google_on, google)
        assert location(response) == f"{_frontend()}/"
        assert set(SESSION_COOKIES) <= set_cookie_names(response)
        client.cookies.clear()
        assert (
            client.post(
                "/api/v1/auth/login", json={"email": existing.email, "password": PASSWORD}
            ).status_code
            == 200
        )

    assert await _identity_count(db_session, existing.id) == 1
    assert await audit_count(db_session, "user.google_linked", existing.id) == 1
    notice = await scalar(
        db_session,
        "SELECT count(*) FROM email_outbox WHERE recipient_email = :e "
        "AND template = 'google_account_linked'",
        e=existing.email,
    )
    assert notice == 1
    user = await _user_row(db_session, existing.email)
    assert user is not None and user["password_hash"] is not None


async def test_an_unverified_account_is_taken_over_safely(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    """Pre-registration takeover: the password, every session and every token die."""
    from app.main import app

    squatter = await create_user(db_session, verified=False)
    raw_token = f"verify-{uuid.uuid4().hex}"
    await db_session.execute(
        text(
            "INSERT INTO verification_tokens (user_id, token_hash, expires_at) VALUES (:u, :h, :x)"
        ),
        {"u": squatter.id, "h": hash_token(raw_token), "x": datetime.now(UTC) + timedelta(days=1)},
    )
    await db_session.commit()
    before = await _user_row(db_session, squatter.email)
    assert before is not None

    with new_client(app) as client:
        login = client.post(
            "/api/v1/auth/login", json={"email": squatter.email, "password": PASSWORD}
        )
        assert login.status_code == 200
        squatter_cookies = _snapshot(client)
        assert client.get("/api/v1/me").status_code == 200

        response = sign_in(client, google_on, claims(email=squatter.email))
        assert location(response) == f"{_frontend()}/"
        assert client.get("/api/v1/me").json()["email_verified"] is True

        # The squatter's session is dead, access token included (the epoch moved on).
        _restore(client, squatter_cookies)
        assert client.get("/api/v1/me").status_code == 401
        client.cookies.clear()
        # ...their password is gone...
        assert (
            client.post(
                "/api/v1/auth/login", json={"email": squatter.email, "password": PASSWORD}
            ).status_code
            == 401
        )
        # ...and their outstanding verification link no longer works.
        assert (
            client.post("/api/v1/auth/verify-email", json={"token": raw_token}).status_code == 400
        )

    after = await _user_row(db_session, squatter.email)
    assert after is not None
    assert after["password_hash"] is None
    assert after["email_verified_at"] is not None
    assert int(after["auth_epoch"]) > int(before["auth_epoch"])  # type: ignore[call-overload]
    assert await _identity_count(db_session, squatter.id) == 1
    assert (
        await scalar(
            db_session,
            "SELECT count(*) FROM sessions WHERE user_id = :u AND revoked_at IS NULL",
            u=squatter.id,
        )
        == 1  # only the new Google session
    )


async def test_an_account_already_linked_to_another_google_account_is_refused(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    owner = await create_user(db_session)
    await link_google(db_session, owner.id, "the-original-sub", owner.email)
    with new_client(app) as client:
        response = sign_in(client, google_on, claims(email=owner.email, subject="a-different-sub"))
    assert error_code(response) == "google_other_account_linked"
    assert_no_session(response)
    assert await _identity_count(db_session, owner.id) == 1
    assert await refusal_logged(db_session, owner.id, "other_account_linked")


# --------------------------------------------------------------------------
# Refusals
# --------------------------------------------------------------------------


async def test_an_administrator_cannot_use_google_by_email(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    admin = await create_user(db_session, role=UserRole.ADMIN)
    with new_client(app) as client:
        response = sign_in(client, google_on, claims(email=admin.email))
    assert error_code(response) == "google_admin_not_allowed"
    assert location(response).startswith(f"{_frontend()}/login?")
    assert_no_session(response)
    assert clears_state_cookie(response)
    assert await _identity_count(db_session, admin.id) == 0  # nothing linked
    assert await refusal_logged(db_session, admin.id, "admin_not_allowed")


async def test_an_administrator_cannot_use_google_by_a_previously_linked_sub(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    admin = await create_user(db_session, role=UserRole.ADMIN)
    await link_google(db_session, admin.id, "admin-sub", admin.email)
    with new_client(app) as client:
        response = sign_in(client, google_on, claims(subject="admin-sub"))
    assert error_code(response) == "google_admin_not_allowed"
    assert_no_session(response)


async def test_a_deactivated_account_stays_blocked_by_email_and_by_sub(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    blocked = await create_user(db_session, active=False)
    linked = await create_user(db_session, active=False)
    await link_google(db_session, linked.id, "linked-but-disabled", linked.email)
    with new_client(app) as client:
        by_email = sign_in(client, google_on, claims(email=blocked.email))
        by_sub = sign_in(client, google_on, claims(subject="linked-but-disabled"))
    for response in (by_email, by_sub):
        assert error_code(response) == "google_account_disabled"
        assert_no_session(response)
    assert await _identity_count(db_session, blocked.id) == 0
    assert await refusal_logged(db_session, blocked.id, "account_disabled")


async def test_an_anonymised_account_is_gone_and_the_address_starts_fresh(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    old = await create_user(db_session)
    address = old.email
    await db_session.execute(
        text(
            "UPDATE users SET email = :gone, is_active = false, anonymized_at = now() WHERE id = :u"
        ),
        {"gone": f"deleted-{old.id}@invalid", "u": old.id},
    )
    await db_session.commit()
    with new_client(app) as client:
        response = sign_in(client, google_on, claims(email=address))
    assert set(SESSION_COOKIES) <= set_cookie_names(response)
    fresh = await _user_row(db_session, address)
    assert fresh is not None and fresh["id"] != old.id


async def test_an_email_google_has_not_verified_creates_nothing(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    unverified = claims(verified=False)
    assert unverified.email is not None
    with new_client(app) as client:
        response = sign_in(client, google_on, unverified)
    assert error_code(response) == "google_unverified_email"
    assert_no_session(response)
    assert await _user_row(db_session, unverified.email) is None


async def test_a_token_without_an_email_creates_nothing(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    google = GoogleClaims(subject=f"sub-{uuid.uuid4().hex}", email=None, email_verified=True)
    before = await _identity_count(db_session)
    with new_client(app) as client:
        response = sign_in(client, google_on, google)
    assert error_code(response) == "google_unverified_email"
    assert await _identity_count(db_session) == before


# --------------------------------------------------------------------------
# The callback's own checks
# --------------------------------------------------------------------------


def _assert_refused(response: Response, code: str) -> None:
    assert response.status_code == 302
    assert error_code(response) == code
    assert location(response).startswith(f"{_frontend()}/login?")
    assert_no_session(response)
    assert clears_state_cookie(response)


def test_a_callback_without_the_cookie_is_refused(google_on: FakeGoogleOidc) -> None:
    from app.main import app

    with new_client(app) as client:
        response = callback(client, state="anything")
    _assert_refused(response, "google_expired")
    assert google_on.exchanges == []


def test_a_callback_with_the_wrong_state_is_refused_before_google_is_asked(
    google_on: FakeGoogleOidc,
) -> None:
    from app.main import app

    google_on.claims = claims()
    with new_client(app) as client:
        begin(client)
        response = callback(client, state="not-the-state")
    _assert_refused(response, "google_expired")
    assert google_on.exchanges == []


def test_a_callback_with_a_forged_cookie_is_refused(google_on: FakeGoogleOidc) -> None:
    from app.main import app

    google_on.claims = claims()
    with new_client(app) as client:
        client.cookies.set(
            "g_oauth", "forged.cookie.value", domain=TEST_DOMAIN, path=STATE_COOKIE_PATH
        )
        response = callback(client, state="x")
    _assert_refused(response, "google_expired")


def test_a_callback_cannot_be_replayed(google_on: FakeGoogleOidc) -> None:
    from app.main import app

    google_on.claims = claims()
    with new_client(app) as client:
        state = begin(client)
        cookie = next(c for c in client.cookies.jar if c.name == "g_oauth")
        saved = cookie.value
        first = callback(client, state=state)
        assert set(SESSION_COOKIES) <= set_cookie_names(first)
        client.cookies.clear()
        client.cookies.set("g_oauth", saved or "", domain=TEST_DOMAIN, path=STATE_COOKIE_PATH)
        replay = callback(client, state=state)
    _assert_refused(replay, "google_expired")
    assert len(google_on.exchanges) == 1


def test_the_visitor_saying_no_at_google_is_a_plain_cancel(google_on: FakeGoogleOidc) -> None:
    from app.main import app

    with new_client(app) as client:
        state = begin(client)
        response = callback(client, state=state, error="access_denied", code="")
    _assert_refused(response, "google_cancelled")
    assert google_on.exchanges == []


def test_any_other_google_error_is_a_generic_failure(google_on: FakeGoogleOidc) -> None:
    from app.main import app

    with new_client(app) as client:
        state = begin(client)
        response = callback(client, state=state, error="server_error", code="")
    _assert_refused(response, "google_failed")


def test_a_callback_with_no_code_is_a_generic_failure(google_on: FakeGoogleOidc) -> None:
    from app.main import app

    with new_client(app) as client:
        state = begin(client)
        response = callback(client, state=state, code="")
    _assert_refused(response, "google_failed")


def test_a_token_google_or_we_distrust_is_a_generic_failure(google_on: FakeGoogleOidc) -> None:
    from app.main import app

    google_on.error = GoogleTokenInvalidError("nonce mismatch")
    with new_client(app) as client:
        state = begin(client)
        response = callback(client, state=state)
    _assert_refused(response, "google_failed")


def test_a_google_outage_says_so(google_on: FakeGoogleOidc) -> None:
    from app.main import app

    google_on.error = GoogleUnavailableError("down")
    with new_client(app) as client:
        state = begin(client)
        response = callback(client, state=state)
    _assert_refused(response, "google_unavailable")


def test_a_failed_round_trip_remembers_where_the_visitor_was(google_on: FakeGoogleOidc) -> None:
    from app.main import app

    google_on.error = GoogleUnavailableError("down")
    with new_client(app) as client:
        state = begin(client, return_to="/shop?page=2")
        response = callback(client, state=state)
    query = parse_qs(urlparse(location(response)).query)
    assert query["returnTo"] == ["/shop?page=2"]


# --------------------------------------------------------------------------
# Rate limits
# --------------------------------------------------------------------------


def test_start_is_rate_limited_per_ip(google_on: FakeGoogleOidc) -> None:
    from app.main import app

    with new_client(app) as client:
        for _ in range(30):
            assert location(client.get(START)).startswith("https://accounts.google.test/")
        limited = client.get(START)
    assert limited.status_code == 302
    assert error_code(limited) == "google_rate_limited"


async def test_new_accounts_without_a_captcha_are_capped_per_ip(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    with new_client(app) as client:
        for _ in range(10):
            response = sign_in(client, google_on, claims())
            assert set(SESSION_COOKIES) <= set_cookie_names(response)
            client.cookies.clear()
        capped = claims()
        response = sign_in(client, google_on, capped)
    assert error_code(response) == "google_rate_limited"
    assert capped.email is not None
    assert await _user_row(db_session, capped.email) is None
