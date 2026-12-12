"""ADR-058 on PostgreSQL: limits that leave rows untouched, the 5 % reserve, a deferred 429
and the monthly in-app notices. Each test travels to a month of its own, so the shared
database's sent rows never count."""

import asyncio
import itertools
import uuid
from collections.abc import AsyncGenerator, AsyncIterator, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
import time_machine
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.identity.domain.enums import UserRole
from app.integrations.email.errors import EmailRateLimitedError
from app.integrations.email.ports import EmailProviderPort
from app.jobs import outbox as outbox_job
from app.jobs.email_quota import warn_on_email_usage
from app.platform.domain.email_quota import next_day_start, next_month_start
from tests.integration.deep_support import create_user

pytestmark = pytest.mark.integration

RECIPIENT = "quota-{}@example.com"
_MONTHS = itertools.count()


def _a_month_of_our_own() -> datetime:
    """Mid-month, mid-day, in a year no other test sends in."""
    return datetime(2400 + next(_MONTHS), 6, 15, 12, tzinfo=UTC)


class Recording(EmailProviderPort):
    def __init__(self, error: Callable[[], Exception] | None = None) -> None:
        self.sent: list[str] = []
        self._error = error

    async def send(
        self,
        *,
        to: str,
        template: str,
        payload: dict[str, Any],
        idempotency_key: str | None = None,
    ) -> None:
        if self._error is not None:
            raise self._error()
        self.sent.append(template)


@pytest.fixture
async def factory(db_engine: AsyncEngine) -> AsyncIterator[async_sessionmaker[AsyncSession]]:
    """Empties the queue first, and removes this file's rows after."""
    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE email_outbox SET status = 'sent', sent_at = now() WHERE status = 'pending'"
            )
        )
    yield async_sessionmaker(db_engine, expire_on_commit=False)
    async with db_engine.begin() as conn:
        await conn.execute(
            text("DELETE FROM email_outbox WHERE recipient_email LIKE 'quota-%@example.com'")
        )


@asynccontextmanager
async def limits(engine: AsyncEngine, **values: int) -> AsyncGenerator[None]:
    defaults = {"email_monthly_limit": 1000, "email_daily_limit": 100, "email_warn_percent": 80}
    await _set(engine, defaults | {f"email_{key}": value for key, value in values.items()})
    try:
        yield
    finally:
        await _set(engine, defaults)


async def _set(engine: AsyncEngine, values: dict[str, int]) -> None:
    async with engine.begin() as conn:
        for key, value in values.items():
            await conn.execute(
                text("UPDATE settings SET value = to_jsonb(CAST(:v AS integer)) WHERE key = :k"),
                {"k": key, "v": value},
            )


async def queue(engine: AsyncEngine, *templates: str) -> list[uuid.UUID]:
    """Pending rows in order, each due a second after the one before."""
    ids = []
    async with engine.begin() as conn:
        for index, template in enumerate(templates):
            ids.append(
                await conn.scalar(
                    text(
                        "INSERT INTO email_outbox (recipient_email, template, payload, send_after)"
                        ' VALUES (:r, :t, CAST(\'{"token": "t"}\' AS jsonb),'
                        " now() - make_interval(secs => :age)) RETURNING id"
                    ),
                    {"r": RECIPIENT.format(uuid.uuid4().hex), "t": template, "age": 100 - index},
                )
            )
    return ids


async def already_sent(engine: AsyncEngine, count: int, at: datetime) -> None:
    async with engine.begin() as conn:
        for _ in range(count):
            await conn.execute(
                text(
                    "INSERT INTO email_outbox (recipient_email, template, payload, status,"
                    " sent_at) VALUES (:r, 'order_cancelled', '{}', 'sent', :at)"
                ),
                {"r": RECIPIENT.format(uuid.uuid4().hex), "at": at},
            )


async def rows(engine: AsyncEngine, ids: list[uuid.UUID]) -> list[tuple[str, int, datetime]]:
    async with engine.connect() as conn:
        result = await conn.execute(
            text(
                "SELECT id, status, attempt_count, send_after FROM email_outbox"
                " WHERE id = ANY(:ids)"
            ),
            {"ids": ids},
        )
        by_id = {row.id: (str(row.status), row.attempt_count, row.send_after) for row in result}
    return [by_id[i] for i in ids]


async def dispatch(factory: async_sessionmaker[AsyncSession], provider: EmailProviderPort) -> int:
    return await outbox_job.dispatch_outbox(
        {"session_factory": factory, "email_provider": provider}
    )


async def test_at_the_daily_limit_the_rest_wait_for_the_next_day_untouched(
    db_engine: AsyncEngine, factory: async_sessionmaker[AsyncSession]
) -> None:
    at = _a_month_of_our_own()
    ids = await queue(db_engine, "order_cancelled", "order_refund_issued", "verification_email")
    before = await rows(db_engine, ids)
    provider = Recording()
    async with limits(db_engine, daily_limit=2):
        with time_machine.travel(at):
            assert await dispatch(factory, provider) == 2
            assert await dispatch(factory, provider) == 0
        # Oldest first, whatever the template; the third waits with no attempt spent.
        assert provider.sent == ["order_cancelled", "order_refund_issued"]
        assert (await rows(db_engine, ids))[2] == before[2]
        with time_machine.travel(next_day_start(at) + timedelta(minutes=1)):
            assert await dispatch(factory, provider) == 1
    assert provider.sent[-1] == "verification_email"
    assert [status for status, _, _ in await rows(db_engine, ids)] == ["sent"] * 3


async def test_at_the_monthly_limit_the_rest_wait_for_the_next_month(
    db_engine: AsyncEngine, factory: async_sessionmaker[AsyncSession]
) -> None:
    at = _a_month_of_our_own()
    await already_sent(db_engine, 20, at - timedelta(days=10))
    ids = await queue(db_engine, "order_cancelled", "password_reset_email")
    provider = Recording()
    async with limits(db_engine, monthly_limit=20):
        with time_machine.travel(at):
            assert await dispatch(factory, provider) == 0  # even a reset waits at the limit
        assert [(s, n) for s, n, _ in await rows(db_engine, ids)] == [("pending", 0)] * 2
        with time_machine.travel(next_month_start(at)):
            assert await dispatch(factory, provider) == 2
    assert provider.sent == ["order_cancelled", "password_reset_email"]


async def _alert(engine: AsyncEngine, kind: str) -> uuid.UUID:
    async with engine.begin() as conn:
        alert_id: uuid.UUID = await conn.scalar(
            text(
                "INSERT INTO email_outbox (recipient_email, template, payload, send_after)"
                " VALUES (:r, 'admin_payment_alert', jsonb_build_object('kind', CAST(:k AS text)),"
                " now() - interval '1 minute') RETURNING id"
            ),
            {"r": RECIPIENT.format(uuid.uuid4().hex), "k": kind},
        )
    return alert_id


async def test_the_last_five_percent_is_for_verification_reset_and_urgent_payment_alerts(
    db_engine: AsyncEngine, factory: async_sessionmaker[AsyncSession]
) -> None:
    """ADR-058 d7: chargeback, chargeback_excess and refund_integrity alerts share the reserve."""
    at = _a_month_of_our_own()
    await already_sent(db_engine, 95, at - timedelta(days=1))  # 95 % of 100
    waits = await queue(db_engine, "order_payment_confirmed")
    waits.append(await _alert(db_engine, "manual_payment_due"))
    goes = await queue(db_engine, "verification_email", "password_reset_email")
    for kind in ("chargeback", "chargeback_excess", "refund_integrity"):
        goes.append(await _alert(db_engine, kind))
    provider = Recording()
    async with limits(db_engine, monthly_limit=100):
        with time_machine.travel(at):
            assert await dispatch(factory, provider) == 5
    assert sorted(provider.sent) == sorted(
        ["verification_email", "password_reset_email", *["admin_payment_alert"] * 3]
    )
    assert [status for status, _, _ in await rows(db_engine, goes)] == ["sent"] * 5
    assert [(s, n) for s, n, _ in await rows(db_engine, waits)] == [("pending", 0)] * 2


@pytest.mark.parametrize(
    ("quota", "until"),
    [
        # A spent quota is probed again within the hour (its window may not be ours).
        ("daily", lambda at: at + timedelta(hours=1)),
        ("monthly", lambda at: at + timedelta(hours=1)),
        (None, lambda at: at + timedelta(seconds=30)),
    ],
)
async def test_a_provider_429_defers_without_spending_an_attempt_and_stops_the_tick(
    db_engine: AsyncEngine,
    factory: async_sessionmaker[AsyncSession],
    quota: str | None,
    until: Callable[[datetime], datetime],
) -> None:
    at = _a_month_of_our_own()
    ids = await queue(db_engine, "verification_email", "order_cancelled")
    before = await rows(db_engine, ids)

    def refused() -> Exception:
        return EmailRateLimitedError("resend http 429 (x) t", quota=quota, retry_after_seconds=30)

    with time_machine.travel(at, tick=False):
        assert await dispatch(factory, Recording(refused)) == 1
    first, second = await rows(db_engine, ids)
    assert first == ("pending", 0, until(at))
    assert second == before[1]  # never tried: the tick stopped
    async with db_engine.connect() as conn:
        payload, error = (
            await conn.execute(
                text("SELECT payload, last_error FROM email_outbox WHERE id = :i"), {"i": ids[0]}
            )
        ).one()
    assert payload == {"token": "t"}  # still deliverable, so not redacted
    assert error is not None  # scrubbed of payload values by `defer`, as unit-tested


async def _quota_notices(engine: AsyncEngine, admin: uuid.UUID) -> list[tuple[int, str]]:
    async with engine.connect() as conn:
        result = await conn.execute(
            text(
                "SELECT payload FROM notifications WHERE user_id = :u"
                " AND payload->>'event' = 'email.quota_warning' ORDER BY created_at, id"
            ),
            {"u": admin},
        )
        return [(p["threshold_percent"], p["period"]) for (p,) in result]


async def test_administrators_are_warned_in_app_once_a_month_at_each_threshold(
    db_engine: AsyncEngine, db_session: AsyncSession, factory: async_sessionmaker[AsyncSession]
) -> None:
    admin = (await create_user(db_session, role=UserRole.ADMIN)).id
    await db_session.commit()
    at = _a_month_of_our_own()
    period = at.strftime("%Y-%m")
    provider = Recording()
    async with limits(db_engine, monthly_limit=20, warn_percent=80):
        with time_machine.travel(at):
            await queue(db_engine, *["order_cancelled"] * 15)
            await dispatch(factory, provider)
            assert await _quota_notices(db_engine, admin) == []  # 75 %
            await queue(db_engine, "order_cancelled")
            await dispatch(factory, provider)
            assert await _quota_notices(db_engine, admin) == [(80, period)]
            await queue(db_engine, "order_cancelled", "order_cancelled")
            await dispatch(factory, provider)  # 90 %: nothing new
            assert await _quota_notices(db_engine, admin) == [(80, period)]
            await queue(db_engine, "verification_email")
            await dispatch(factory, provider)  # 95 %
    assert len(provider.sent) == 19
    assert await _quota_notices(db_engine, admin) == [(80, period), (95, period)]
    async with db_engine.connect() as conn:
        audited = await conn.scalar(
            text(
                "SELECT count(*) FROM audit_logs WHERE action = 'email.quota_warning'"
                " AND after_data->>'period' = :p"
            ),
            {"p": period},
        )
    assert audited == 2


async def test_two_usage_checks_at_once_warn_each_administrator_once(
    db_engine: AsyncEngine, db_session: AsyncSession, factory: async_sessionmaker[AsyncSession]
) -> None:
    """The advisory lock serialises them, so the second sees the first's audit row."""
    admin = (await create_user(db_session, role=UserRole.ADMIN)).id
    await db_session.commit()
    at = _a_month_of_our_own()
    await already_sent(db_engine, 16, at - timedelta(days=1))  # 80 % of 20
    async with limits(db_engine, monthly_limit=20):
        with time_machine.travel(at):
            results = await asyncio.gather(
                warn_on_email_usage(factory), warn_on_email_usage(factory)
            )
    assert sorted(results) == [0, 1]
    assert await _quota_notices(db_engine, admin) == [(80, at.strftime("%Y-%m"))]
