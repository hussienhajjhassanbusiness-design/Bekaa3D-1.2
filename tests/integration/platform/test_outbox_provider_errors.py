"""VS-021: what the outbox does with the two kinds of provider failure, and that the
row id reaches the provider as its idempotency key."""

import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.integrations.email.errors import EmailSendError, PermanentEmailError
from app.integrations.email.ports import EmailProviderPort
from app.jobs import outbox as outbox_job
from app.platform.infrastructure.models import EmailOutboxModel
from app.platform.infrastructure.repositories import EmailOutboxRepository

# ADR-058: these tests send through the outbox in a shared database.
pytestmark = pytest.mark.usefixtures("email_limits_lifted")

TOKEN = "raw-token-must-not-survive"


async def _empty_the_queue(session_factory: async_sessionmaker[AsyncSession]) -> None:
    async with session_factory() as session, session.begin():
        await session.execute(
            update(EmailOutboxModel)
            .where(EmailOutboxModel.status == "pending")
            .values(status="sent", sent_at=datetime.now(UTC))
        )


async def _queue_one(session_factory: async_sessionmaker[AsyncSession]) -> uuid.UUID:
    async with session_factory() as session, session.begin():
        message = await EmailOutboxRepository(session).add(
            user_id=None,
            recipient_email=f"test-{uuid.uuid4().hex}@example.com",
            template="verification_email",
            payload={"token": TOKEN},
        )
    return message.id


class _Raises(EmailProviderPort):
    def __init__(self, error: Exception) -> None:
        self._error = error

    async def send(
        self,
        *,
        to: str,
        template: str,
        payload: dict[str, Any],
        idempotency_key: str | None = None,
    ) -> None:
        raise self._error


@pytest.mark.integration
async def test_a_retryable_failure_leaves_the_row_pending_and_unsent(
    db_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    factory = async_sessionmaker(db_engine, expire_on_commit=False)
    await _empty_the_queue(factory)
    message_id = await _queue_one(factory)
    error = EmailSendError(f"resend http 503 (unknown) {TOKEN}")
    monkeypatch.setattr(outbox_job, "get_email_provider", lambda settings: _Raises(error))

    await outbox_job.dispatch_outbox({"session_factory": factory})

    async with factory() as session:
        row = await session.get(EmailOutboxModel, message_id)
        assert row is not None
        assert row.status == "pending"
        assert row.sent_at is None
        assert row.attempt_count == 1
        assert row.send_after > datetime.now(UTC)
        assert row.payload == {"token": TOKEN}  # still deliverable
        assert row.last_error is not None
        assert TOKEN not in row.last_error


@pytest.mark.integration
async def test_a_permanent_failure_fails_the_row_at_once_and_redacts_it(
    db_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    factory = async_sessionmaker(db_engine, expire_on_commit=False)
    await _empty_the_queue(factory)
    message_id = await _queue_one(factory)
    error = PermanentEmailError(f"resend http 422 (validation_error) {TOKEN}")
    monkeypatch.setattr(outbox_job, "get_email_provider", lambda settings: _Raises(error))

    await outbox_job.dispatch_outbox({"session_factory": factory})

    async with factory() as session:
        row = await session.get(EmailOutboxModel, message_id)
        assert row is not None
        assert row.status == "failed"
        assert row.sent_at is None
        assert row.attempt_count == 1
        assert row.payload == {"token": "[redacted]"}
        assert row.last_error is not None
        assert TOKEN not in row.last_error


@pytest.mark.integration
async def test_the_provider_receives_the_row_id_as_the_idempotency_key(
    db_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    factory = async_sessionmaker(db_engine, expire_on_commit=False)
    await _empty_the_queue(factory)
    message_id = await _queue_one(factory)
    keys: list[str | None] = []

    class Recording(EmailProviderPort):
        async def send(
            self,
            *,
            to: str,
            template: str,
            payload: dict[str, Any],
            idempotency_key: str | None = None,
        ) -> None:
            keys.append(idempotency_key)

    monkeypatch.setattr(outbox_job, "get_email_provider", lambda settings: Recording())

    await outbox_job.dispatch_outbox({"session_factory": factory})

    assert keys == [str(message_id)]


@pytest.mark.integration
async def test_a_provider_in_the_worker_context_is_used_instead_of_resolving_one(
    db_engine: AsyncEngine, monkeypatch: pytest.MonkeyPatch
) -> None:
    factory = async_sessionmaker(db_engine, expire_on_commit=False)
    await _empty_the_queue(factory)
    await _queue_one(factory)
    sent: list[str] = []

    class Recording(EmailProviderPort):
        async def send(
            self,
            *,
            to: str,
            template: str,
            payload: dict[str, Any],
            idempotency_key: str | None = None,
        ) -> None:
            sent.append(to)

    def must_not_resolve(settings: Any) -> None:
        raise AssertionError("the worker's provider should be used")

    monkeypatch.setattr(outbox_job, "get_email_provider", must_not_resolve)

    await outbox_job.dispatch_outbox({"session_factory": factory, "email_provider": Recording()})

    assert len(sent) == 1
