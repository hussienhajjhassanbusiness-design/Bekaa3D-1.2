"""VS-021: `python -m app.cli create-admin`, against a real database.

The CLI opens its own engine from DATABASE_URL, which the `db_engine` fixture points at the
test container, so these call the real entry point."""

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app import cli
from app.identity.domain.enums import UserRole
from app.identity.infrastructure.models import UserModel
from app.identity.infrastructure.repositories import UserRepository
from app.platform.infrastructure.models import AuditLogModel


async def _user(
    db_session: AsyncSession,
    *,
    verified: bool = True,
    active: bool = True,
    anonymised: bool = False,
    role: UserRole = UserRole.CUSTOMER,
) -> UserModel:
    email = f"Test-{uuid.uuid4().hex}@Example.com"
    created = await UserRepository(db_session).add(email=email, password_hash="not-a-real-hash")
    row = await db_session.get(UserModel, created.id)
    assert row is not None
    now = datetime.now(UTC)
    row.email_verified_at = now if verified else None
    row.is_active = active
    row.anonymized_at = now if anonymised else None
    row.role = role
    await db_session.commit()
    await db_session.refresh(row)
    return row


async def _audit_rows(db_session: AsyncSession, user_id: uuid.UUID) -> list[AuditLogModel]:
    rows = await db_session.scalars(
        select(AuditLogModel).where(
            AuditLogModel.entity_id == user_id,
            AuditLogModel.action == "user.promoted_to_admin",
        )
    )
    return list(rows)


async def _reload(db_session: AsyncSession, user_id: uuid.UUID) -> UserModel:
    db_session.expire_all()
    row = await db_session.get(UserModel, user_id)
    assert row is not None
    return row


@pytest.mark.integration
async def test_it_promotes_a_verified_customer_bumps_the_epoch_and_audits(
    db_engine: object, db_session: AsyncSession, capsys: pytest.CaptureFixture[str]
) -> None:
    user = await _user(db_session)
    epoch = user.auth_epoch

    code = await cli.create_admin(user.email.lower())

    assert code == cli.EXIT_OK
    out = capsys.readouterr().out
    assert "promoted" in out and str(user.id) in out
    after = await _reload(db_session, user.id)
    assert after.role == UserRole.ADMIN
    assert after.auth_epoch == epoch + 1
    (audit,) = await _audit_rows(db_session, user.id)
    assert audit.actor_user_id is None
    assert audit.entity_type == "User"
    assert audit.before_data == {"role": "customer", "auth_epoch": epoch}
    assert audit.after_data == {"role": "admin", "auth_epoch": epoch + 1, "actor": "system:cli"}


@pytest.mark.integration
async def test_an_existing_admin_is_left_alone_without_a_second_audit_row(
    db_engine: object, db_session: AsyncSession, capsys: pytest.CaptureFixture[str]
) -> None:
    user = await _user(db_session)
    assert await cli.create_admin(user.email) == cli.EXIT_OK
    epoch = (await _reload(db_session, user.id)).auth_epoch

    assert await cli.create_admin(user.email) == cli.EXIT_OK

    assert "already an admin" in capsys.readouterr().out
    assert (await _reload(db_session, user.id)).auth_epoch == epoch
    assert len(await _audit_rows(db_session, user.id)) == 1


@pytest.mark.integration
@pytest.mark.parametrize(
    ("kwargs", "message"),
    [
        ({"verified": False}, "not verified"),
        ({"active": False}, "deactivated"),
        ({"anonymised": True}, "deactivated"),
    ],
)
async def test_it_refuses_an_account_that_is_not_live_and_verified(
    db_engine: object,
    db_session: AsyncSession,
    capsys: pytest.CaptureFixture[str],
    kwargs: dict[str, Any],
    message: str,
) -> None:
    user = await _user(db_session, **kwargs)
    epoch = user.auth_epoch

    code = await cli.create_admin(user.email)

    assert code == cli.EXIT_REFUSED
    assert message in capsys.readouterr().err
    after = await _reload(db_session, user.id)
    assert after.role == UserRole.CUSTOMER
    assert after.auth_epoch == epoch
    assert await _audit_rows(db_session, user.id) == []


@pytest.mark.integration
async def test_it_refuses_an_unknown_email(
    db_engine: object, capsys: pytest.CaptureFixture[str]
) -> None:
    code = await cli.create_admin(f"nobody-{uuid.uuid4().hex}@example.com")

    assert code == cli.EXIT_REFUSED
    assert "no account" in capsys.readouterr().err


@pytest.mark.integration
def test_the_argument_parser_requires_an_email(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as caught:
        cli.main(["create-admin"])
    assert caught.value.code == 2
