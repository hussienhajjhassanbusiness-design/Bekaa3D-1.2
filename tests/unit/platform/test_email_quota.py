"""ADR-058's sending quota as pure rules: what may be sent, the reserve, the notices and the
UTC periods they are counted in."""

import uuid
from datetime import UTC, datetime, timedelta, timezone

import pytest

from app.integrations.email.errors import EmailRateLimitedError
from app.jobs.outbox import _deferred_until
from app.platform.domain.email_quota import (
    PRIORITY_TEMPLATES,
    RESERVE_ALERT_KINDS,
    EmailUsage,
    SendScope,
    day_start,
    month_label,
    month_start,
    next_day_start,
    next_month_start,
)
from app.platform.domain.entities import EmailOutboxMessage
from app.platform.domain.enums import OutboxStatus


def usage(month: int = 0, today: int = 0, monthly: int = 1000, daily: int = 100) -> EmailUsage:
    return EmailUsage(
        sent_this_month=month, monthly_limit=monthly, sent_today=today, daily_limit=daily
    )


@pytest.mark.parametrize(
    ("month", "today", "scope"),
    [
        (0, 0, SendScope.ALL),
        (949, 99, SendScope.ALL),
        (950, 0, SendScope.PRIORITY_ONLY),  # the last 5 % of 1000
        (999, 0, SendScope.PRIORITY_ONLY),
        (1000, 0, SendScope.NONE),
        (1001, 0, SendScope.NONE),
        (10, 100, SendScope.NONE),  # the day's limit
        (960, 100, SendScope.NONE),  # the day's limit beats the reserve
    ],
)
def test_the_scope_follows_the_limits_and_the_reserve(
    month: int, today: int, scope: SendScope
) -> None:
    assert usage(month, today).scope() is scope


def test_a_tiny_monthly_limit_still_sends_before_its_reserve() -> None:
    assert usage(0, 0, monthly=1).scope() is SendScope.ALL
    assert usage(1, 0, monthly=1).scope() is SendScope.NONE


def test_the_reserve_is_for_verification_reset_and_the_urgent_alerts() -> None:
    assert {"verification_email", "password_reset_email"} == PRIORITY_TEMPLATES
    assert {"chargeback", "chargeback_excess", "refund_integrity"} == RESERVE_ALERT_KINDS


def test_each_send_counts_against_both_periods() -> None:
    after = usage(949, 99).after_one_sent()
    assert (after.sent_this_month, after.sent_today) == (950, 100)
    assert after.scope() is SendScope.NONE


@pytest.mark.parametrize(
    ("month", "warn", "reached"),
    [(799, 80, []), (800, 80, [80]), (949, 80, [80]), (950, 80, [80, 95]), (500, 50, [50])],
)
def test_the_usage_notices_are_the_warn_percent_and_95(
    month: int, warn: int, reached: list[int]
) -> None:
    assert usage(month).warnings_reached(warn) == reached


def test_periods_are_utc_days_and_months() -> None:
    beirut = timezone(timedelta(hours=2))
    late = datetime(2026, 12, 31, 23, 30, tzinfo=UTC)
    assert day_start(late) == datetime(2026, 12, 31, tzinfo=UTC)
    assert next_day_start(late) == datetime(2027, 1, 1, tzinfo=UTC)
    assert month_start(late) == datetime(2026, 12, 1, tzinfo=UTC)
    assert next_month_start(late) == datetime(2027, 1, 1, tzinfo=UTC)
    assert next_month_start(datetime(2026, 1, 31, tzinfo=UTC)) == datetime(2026, 2, 1, tzinfo=UTC)
    # 00:30 in Beirut on 1 January is still 31 December in UTC.
    assert month_label(datetime(2027, 1, 1, 0, 30, tzinfo=beirut)) == "2026-12"


@pytest.mark.parametrize(
    ("quota", "at", "until"),
    [
        ("daily", datetime(2026, 12, 12, 10, tzinfo=UTC), datetime(2026, 12, 12, 11, tzinfo=UTC)),
        ("daily", datetime(2026, 12, 12, 23, 30, tzinfo=UTC), datetime(2026, 12, 13, tzinfo=UTC)),
        ("monthly", datetime(2026, 12, 12, 10, tzinfo=UTC), datetime(2026, 12, 12, 11, tzinfo=UTC)),
        ("monthly", datetime(2026, 12, 31, 23, 50, tzinfo=UTC), datetime(2027, 1, 1, tzinfo=UTC)),
        (
            None,
            datetime(2026, 12, 12, 10, tzinfo=UTC),
            datetime(2026, 12, 12, 10, 0, 42, tzinfo=UTC),
        ),
    ],
)
def test_a_429_waits_for_the_period_or_an_hourly_probe_whichever_is_sooner(
    quota: str | None, at: datetime, until: datetime
) -> None:
    error = EmailRateLimitedError("resend http 429", quota=quota, retry_after_seconds=42)
    assert _deferred_until(error, at) == until


def test_a_deferred_message_keeps_its_attempts_and_payload() -> None:
    now = datetime(2026, 12, 12, 10, tzinfo=UTC)
    message = EmailOutboxMessage(
        id=uuid.uuid4(),
        user_id=None,
        recipient_email="a@example.com",
        template="verification_email",
        payload={"token": "raw-secret"},
        status=OutboxStatus.PENDING,
        send_after=now,
        attempt_count=2,
        last_error=None,
        sent_at=None,
        created_at=now,
        updated_at=now,
    )
    message.defer(
        "resend http 429 (daily_quota_exceeded) raw-secret", until=now + timedelta(1), at=now
    )
    assert (message.status, message.attempt_count) == (OutboxStatus.PENDING, 2)
    assert message.send_after == now + timedelta(days=1)
    assert message.payload == {"token": "raw-secret"}
    assert message.last_error is not None and "raw-secret" not in message.last_error
