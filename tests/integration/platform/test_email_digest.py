"""ADR-058 d4: one digest per active, verified administrator with something to report, once
per UTC day. The global transfer count is pinned (its query is `/admin/to-do`'s, tested
there), and each test runs on a day of its own."""

import asyncio
import itertools
import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
import time_machine
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.engagement.public import NotificationType, create_notification
from app.identity.domain.enums import UserRole
from app.jobs import email_quota
from app.jobs.registry import CRON_JOBS
from tests.integration.deep_support import create_user

pytestmark = pytest.mark.integration

_DAYS = itertools.count()


def _a_day_of_our_own() -> datetime:
    return datetime(2600 + next(_DAYS), 3, 10, 6, tzinfo=UTC)


async def _digests(engine: AsyncEngine, admin: uuid.UUID) -> list[dict[str, Any]]:
    async with engine.connect() as conn:
        result = await conn.scalars(
            text(
                "SELECT payload FROM email_outbox WHERE user_id = :u"
                " AND template = 'admin_email_digest' ORDER BY created_at, id"
            ),
            {"u": admin},
        )
        return list(result)


async def _alert_for(db: AsyncSession, admin: uuid.UUID, *, read: bool) -> None:
    await create_notification(
        db,
        user_id=admin,
        notification_type=NotificationType.PAYMENT,
        payload={"event": "payment.alert.manual_payment_due", "kind": "manual_payment_due"},
    )
    if read:
        await db.execute(
            text("UPDATE notifications SET read_at = now() WHERE user_id = :u"), {"u": admin}
        )


async def _run(engine: AsyncEngine, at: datetime) -> int:
    with time_machine.travel(at):
        return await email_quota.send_admin_digest(
            {"session_factory": async_sessionmaker(engine, expire_on_commit=False)}
        )


async def test_only_administrators_with_something_to_report_get_one_and_only_once_a_day(
    db_engine: AsyncEngine, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    alerted = (await create_user(db_session, role=UserRole.ADMIN)).id
    read_it = (await create_user(db_session, role=UserRole.ADMIN)).id
    unverified = (await create_user(db_session, role=UserRole.ADMIN, verified=False)).id
    await _alert_for(db_session, alerted, read=False)
    await _alert_for(db_session, read_it, read=True)
    await _alert_for(db_session, unverified, read=False)
    await db_session.commit()

    async def none_waiting(session: AsyncSession) -> int:
        return 0

    monkeypatch.setattr(email_quota, "count_awaiting_confirmation", none_waiting)
    day = _a_day_of_our_own()
    assert await _run(db_engine, day) >= 1
    assert await _run(db_engine, day) == 0  # the same UTC day: a no-op

    [digest] = await _digests(db_engine, alerted)
    assert digest == {
        "day": day.date().isoformat(),
        "transfer_orders_waiting": 0,
        "open_alerts": 1,
        "emails_sent_this_month": 0,  # nothing is sent in a month of our own
        "email_monthly_limit": 1000,
        "emails_sent_today": 0,
        "email_daily_limit": 100,
    }
    # Its alert read, nothing waiting, usage low: an empty digest is not sent.
    assert await _digests(db_engine, read_it) == []
    assert await _digests(db_engine, unverified) == []  # never a contact


async def test_a_waiting_transfer_brings_every_administrator_a_digest_each_day(
    db_engine: AsyncEngine, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = (await create_user(db_session, role=UserRole.ADMIN)).id
    await db_session.commit()

    async def two_waiting(session: AsyncSession) -> int:
        return 2

    monkeypatch.setattr(email_quota, "count_awaiting_confirmation", two_waiting)
    first = _a_day_of_our_own()
    await _run(db_engine, first)
    await _run(db_engine, first.replace(day=11))
    digests = await _digests(db_engine, admin)
    assert [(d["day"], d["transfer_orders_waiting"], d["open_alerts"]) for d in digests] == [
        (first.date().isoformat(), 2, 0),
        (first.replace(day=11).date().isoformat(), 2, 0),
    ]


async def test_no_digest_is_queued_while_sending_is_held_back(
    db_engine: AsyncEngine, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """It would wait behind the limit and go out stale at the rollover."""
    admin = (await create_user(db_session, role=UserRole.ADMIN)).id
    await db_session.commit()

    async def two_waiting(session: AsyncSession) -> int:
        return 2

    monkeypatch.setattr(email_quota, "count_awaiting_confirmation", two_waiting)
    day = _a_day_of_our_own()
    await _set_daily_limit(db_engine, 1)
    try:
        async with db_engine.begin() as conn:
            await conn.execute(
                text(
                    "INSERT INTO email_outbox (recipient_email, template, payload, status,"
                    " sent_at) VALUES ('digest-held@example.com', 'order_cancelled', '{}',"
                    " 'sent', :at)"
                ),
                {"at": day},
            )
        assert await _run(db_engine, day) == 0
    finally:
        await _set_daily_limit(db_engine, 100)
    assert await _digests(db_engine, admin) == []


async def test_two_digest_runs_at_once_queue_one_per_administrator(
    db_engine: AsyncEngine, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The advisory lock serialises them, so the second sees the first's audit row."""
    admin = (await create_user(db_session, role=UserRole.ADMIN)).id
    await db_session.commit()

    async def two_waiting(session: AsyncSession) -> int:
        return 2

    monkeypatch.setattr(email_quota, "count_awaiting_confirmation", two_waiting)
    day = _a_day_of_our_own()
    factory = async_sessionmaker(db_engine, expire_on_commit=False)
    with time_machine.travel(day):
        results = await asyncio.gather(
            *(email_quota.send_admin_digest({"session_factory": factory}) for _ in range(2))
        )
    assert sorted(results)[0] == 0 and sorted(results)[1] >= 1
    assert len(await _digests(db_engine, admin)) == 1


async def test_usage_at_the_warn_percent_alone_brings_a_digest(
    db_engine: AsyncEngine, db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Nothing waiting, no open alert, but 16 of 20 sent (80 %): the usage line is news."""
    admin = (await create_user(db_session, role=UserRole.ADMIN)).id
    await db_session.commit()

    async def none_waiting(session: AsyncSession) -> int:
        return 0

    monkeypatch.setattr(email_quota, "count_awaiting_confirmation", none_waiting)
    day = _a_day_of_our_own()
    async with db_engine.begin() as conn:
        for _ in range(16):
            await conn.execute(
                text(
                    "INSERT INTO email_outbox (recipient_email, template, payload, status,"
                    " sent_at) VALUES ('digest-usage@example.com', 'order_cancelled', '{}',"
                    " 'sent', :at)"
                ),
                {"at": day.replace(day=9)},
            )
    await _set_monthly_limit(db_engine, 20)
    try:
        await _run(db_engine, day)
    finally:
        await _set_monthly_limit(db_engine, 1000)
    [digest] = await _digests(db_engine, admin)
    assert (digest["open_alerts"], digest["emails_sent_this_month"]) == (0, 16)
    assert digest["email_monthly_limit"] == 20


async def _set_monthly_limit(engine: AsyncEngine, value: int) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE settings SET value = to_jsonb(CAST(:v AS integer))"
                " WHERE key = 'email_monthly_limit'"
            ),
            {"v": value},
        )


async def _set_daily_limit(engine: AsyncEngine, value: int) -> None:
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE settings SET value = to_jsonb(CAST(:v AS integer))"
                " WHERE key = 'email_daily_limit'"
            ),
            {"v": value},
        )


def test_the_digest_runs_from_six_utc_hourly_to_catch_up() -> None:
    [job] = [j for j in CRON_JOBS if j.coroutine is email_quota.send_admin_digest]
    assert (job.hour, job.minute, job.second) == (set(range(6, 24)), 0, 0)
