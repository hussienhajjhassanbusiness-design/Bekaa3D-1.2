"""VS-051: an account with no password - every path that used to assume one (ADR-060)."""

import uuid
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.identity.application.commands.promote_to_admin import PromoteToAdmin, PromotionOutcome
from app.identity.infrastructure.repositories import OAuthIdentityRepository, UserRepository
from app.integrations.captcha.fake import FAKE_CAPTCHA_PASS
from app.integrations.google.fake import FakeGoogleOidc
from app.platform.public import SqlAuditWriter
from tests.integration.deep_support import PASSWORD, create_user, csrf, login, unique_email
from tests.integration.identity.google_support import (
    REAUTH,
    begin,
    callback,
    claims,
    error_code,
    link_google,
    location,
    new_client,
    passwordless_user,
    scalar,
    sign_in,
)

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("configured_app")]

ME = "/api/v1/me"
RESET_REQUEST = "/api/v1/auth/password-reset/request"
RESET_CONFIRM = "/api/v1/auth/password-reset/confirm"
PRIVACY = "/account/privacy"


def _delete(client: TestClient, body: dict[str, str] | None = None) -> Response:
    response: Response = client.request("DELETE", ME, json=body or {}, headers=csrf(client))
    return response


async def _google_user(
    client: TestClient, db: AsyncSession, fake: FakeGoogleOidc
) -> tuple[str, str]:
    """A Google-created account with a live session in `client`; returns (email, sub)."""
    google = claims()
    sign_in(client, fake, google)
    assert google.email is not None
    return google.email, google.subject


# --------------------------------------------------------------------------
# Password login and the profile
# --------------------------------------------------------------------------


async def test_a_password_login_for_a_google_only_account_looks_like_any_wrong_password(
    db_session: AsyncSession,
) -> None:
    from app.main import app

    user = await passwordless_user(db_session)
    with new_client(app) as client:
        for_google_only = client.post(
            "/api/v1/auth/login", json={"email": user.email, "password": "whatever-it-is"}
        )
        for_unknown = client.post(
            "/api/v1/auth/login", json={"email": unique_email(), "password": "whatever-it-is"}
        )
    assert for_google_only.status_code == for_unknown.status_code == 401
    assert for_google_only.json()["code"] == for_unknown.json()["code"] == "INVALID_CREDENTIALS"
    assert for_google_only.json()["detail"] == for_unknown.json()["detail"]
    assert "Google" in for_google_only.json()["detail"]  # a hint every wrong password gets


async def test_the_profile_tells_a_password_account_from_a_google_one(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    with_password = await create_user(db_session)
    with new_client(app) as client:
        login(client, with_password.email)
        mine = client.get(ME).json()
    assert mine["has_password"] is True
    assert mine["google_linked"] is False


# --------------------------------------------------------------------------
# Deleting the account: re-confirm with Google
# --------------------------------------------------------------------------


async def test_a_password_account_still_needs_its_password_to_delete(
    db_session: AsyncSession,
) -> None:
    from app.main import app

    user = await create_user(db_session)
    with new_client(app) as client:
        login(client, user.email)
        response = _delete(client, {})
    assert response.status_code == 401
    assert response.json()["code"] == "INVALID_CREDENTIALS"


async def test_a_google_only_account_cannot_delete_itself_without_re_confirming(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    with new_client(app) as client:
        await _google_user(client, db_session, google_on)
        response = _delete(client)
    assert response.status_code == 403
    assert response.json()["code"] == "REAUTH_REQUIRED"


async def test_re_confirming_with_google_lets_a_google_only_account_delete_itself(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    with new_client(app) as client:
        email, subject = await _google_user(client, db_session, google_on)
        user_id = await scalar(db_session, "SELECT id FROM users WHERE email = :e", e=email)

        google_on.claims = claims(email=email, subject=subject)
        state = begin(client, path=REAUTH, return_to=PRIVACY)
        # Google is asked to prove the person again, not to reuse its live session.
        assert parse_qs(urlparse(google_on.urls[-1]).query)["prompt"] == ["login"]
        back = callback(client, state=state)
        assert back.status_code == 302
        assert (
            location(back)
            == f"{get_settings().frontend_base_url.rstrip('/')}{PRIVACY}?reauth=google"
        )

        deleted = _delete(client)
        assert deleted.status_code == 204

    assert await scalar(
        db_session, "SELECT anonymized_at IS NOT NULL FROM users WHERE id = :u", u=user_id
    )
    # Google's `sub` and the address copy do not outlive the account.
    assert (
        await scalar(
            db_session, "SELECT count(*) FROM oauth_identities WHERE user_id = :u", u=user_id
        )
        == 0
    )


async def test_re_confirming_with_a_different_google_account_does_not_unlock_deletion(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    with new_client(app) as client:
        await _google_user(client, db_session, google_on)
        google_on.claims = claims()  # somebody else's Google account
        state = begin(client, path=REAUTH, return_to=PRIVACY)
        back = callback(client, state=state)
        assert error_code(back) == "google_reauth_mismatch"
        assert urlparse(location(back)).path == PRIVACY
        refused = _delete(client)
    assert refused.status_code == 403
    assert refused.json()["code"] == "REAUTH_REQUIRED"


def test_re_confirming_needs_a_signed_in_user(google_on: FakeGoogleOidc) -> None:
    from app.main import app

    with new_client(app) as client:
        response = client.get(REAUTH, params={"returnTo": PRIVACY})
    assert response.status_code == 401


async def test_a_re_confirmation_belongs_to_one_user_only(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    """Another user's re-confirmation never opens this account."""
    from app.main import app

    with new_client(app) as client:
        email, subject = await _google_user(client, db_session, google_on)
        google_on.claims = claims(email=email, subject=subject)
        state = begin(client, path=REAUTH, return_to=PRIVACY)
        assert callback(client, state=state).status_code == 302
        client.cookies.clear()  # that user walks away; somebody else signs in
        await _google_user(client, db_session, google_on)
        refused = _delete(client)
    assert refused.status_code == 403


# --------------------------------------------------------------------------
# Forgot password is how a Google-only account gets a password
# --------------------------------------------------------------------------


async def test_a_google_only_account_can_add_a_password_by_the_reset_link(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    new_password = "an-entirely-new-passphrase"
    with new_client(app) as client:
        email, subject = await _google_user(client, db_session, google_on)
        client.cookies.clear()

        asked = client.post(
            RESET_REQUEST, json={"email": email, "captcha_token": FAKE_CAPTCHA_PASS}
        )
        assert asked.status_code == 202
        token = await scalar(
            db_session,
            "SELECT payload->>'token' FROM email_outbox WHERE recipient_email = :e "
            "AND template = 'password_reset_email' ORDER BY created_at DESC LIMIT 1",
            e=email,
        )
        assert token
        confirmed = client.post(RESET_CONFIRM, json={"token": token, "new_password": new_password})
        assert confirmed.status_code == 204

        assert (
            client.post(
                "/api/v1/auth/login", json={"email": email, "password": new_password}
            ).status_code
            == 200
        )
        client.cookies.clear()
        # Google still works afterwards.
        again = sign_in(client, google_on, claims(email=email, subject=subject))
        assert urlparse(location(again)).path == "/"

    user_id = await scalar(db_session, "SELECT id FROM users WHERE email = :e", e=email)
    assert (
        await scalar(
            db_session,
            "SELECT after_data->>'had_password' FROM audit_logs "
            "WHERE action = 'user.password_reset' AND entity_id = :u",
            u=user_id,
        )
        == "false"
    )


# --------------------------------------------------------------------------
# Administrators
# --------------------------------------------------------------------------


async def test_an_account_with_no_password_cannot_be_promoted_to_administrator(
    db_session: AsyncSession,
) -> None:
    user = await passwordless_user(db_session)
    result = await PromoteToAdmin(
        UserRepository(db_session), SqlAuditWriter(db_session), OAuthIdentityRepository(db_session)
    ).execute(email=user.email)
    await db_session.commit()
    assert result.outcome is PromotionOutcome.NO_PASSWORD
    assert (
        await scalar(db_session, "SELECT role::text FROM users WHERE id = :u", u=user.id)
        == "customer"
    )


async def test_promotion_to_administrator_removes_the_google_link(
    db_session: AsyncSession,
) -> None:
    user = await create_user(db_session)
    await link_google(db_session, user.id, f"sub-{uuid.uuid4().hex}", user.email)
    result = await PromoteToAdmin(
        UserRepository(db_session), SqlAuditWriter(db_session), OAuthIdentityRepository(db_session)
    ).execute(email=user.email)
    await db_session.commit()
    assert result.outcome is PromotionOutcome.PROMOTED
    assert (
        await scalar(
            db_session, "SELECT count(*) FROM oauth_identities WHERE user_id = :u", u=user.id
        )
        == 0
    )


# --------------------------------------------------------------------------
# Data export
# --------------------------------------------------------------------------


async def test_the_data_export_lists_the_sign_in_methods(
    db_session: AsyncSession, google_on: FakeGoogleOidc
) -> None:
    from app.main import app

    with new_client(app) as client:
        _, subject = await _google_user(client, db_session, google_on)
        exported = client.get(f"{ME}/export", headers=csrf(client)).json()
    profile = exported["profile"]
    assert profile["has_password"] is False
    assert profile["google"]["subject"] == subject
    assert set(profile["google"]) == {"subject", "email_at_link", "linked_at", "last_login_at"}

    with_password = await create_user(db_session)
    with new_client(app) as client:
        login(client, with_password.email)
        plain = client.get(f"{ME}/export", headers=csrf(client)).json()["profile"]
    assert plain["has_password"] is True
    assert plain["google"] is None
    assert PASSWORD not in str(plain)
