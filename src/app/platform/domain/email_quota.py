"""The outbox's sending quota (ADR-058). Pure: the counts and the clock are passed in."""

from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from enum import StrEnum
from typing import Final

# What the month's reserve may send (ADR-058 d7): sign-up and reset, and the payment alerts
# that cannot wait (`admin_payment_alert` rows of these kinds; the kinds are Payments' names).
PRIORITY_TEMPLATES: Final = frozenset({"verification_email", "password_reset_email"})
RESERVE_ALERT_TEMPLATE: Final = "admin_payment_alert"
RESERVE_ALERT_KINDS: Final = frozenset({"chargeback", "chargeback_excess", "refund_integrity"})
# The last 5 % of the month is the reserve; its start is also the second usage notice.
RESERVE_START_PERCENT: Final = 95

MONTHLY_LIMIT_SETTING: Final = "email_monthly_limit"
DAILY_LIMIT_SETTING: Final = "email_daily_limit"
WARN_PERCENT_SETTING: Final = "email_warn_percent"


class SendScope(StrEnum):
    ALL = "all"
    PRIORITY_ONLY = "priority_only"
    NONE = "none"


@dataclass(frozen=True)
class EmailUsage:
    sent_this_month: int
    monthly_limit: int
    sent_today: int
    daily_limit: int

    def scope(self) -> SendScope:
        """What may be sent now: nothing at either limit, only priority mail in the reserve."""
        if self.sent_today >= self.daily_limit or self.sent_this_month >= self.monthly_limit:
            return SendScope.NONE
        if _reached(self.sent_this_month, self.monthly_limit, RESERVE_START_PERCENT):
            return SendScope.PRIORITY_ONLY
        return SendScope.ALL

    def after_one_sent(self) -> "EmailUsage":
        return replace(
            self, sent_this_month=self.sent_this_month + 1, sent_today=self.sent_today + 1
        )

    def warnings_reached(self, warn_percent: int) -> list[int]:
        """The usage notices the month has reached, lowest first."""
        return [
            percent
            for percent in sorted({warn_percent, RESERVE_START_PERCENT})
            if _reached(self.sent_this_month, self.monthly_limit, percent)
        ]


def _reached(sent: int, limit: int, percent: int) -> bool:
    return sent * 100 >= limit * percent


def day_start(now: datetime) -> datetime:
    utc = now.astimezone(UTC)
    return datetime(utc.year, utc.month, utc.day, tzinfo=UTC)


def next_day_start(now: datetime) -> datetime:
    return day_start(now) + timedelta(days=1)


def month_start(now: datetime) -> datetime:
    utc = now.astimezone(UTC)
    return datetime(utc.year, utc.month, 1, tzinfo=UTC)


def next_month_start(now: datetime) -> datetime:
    start = month_start(now)
    return (
        start.replace(year=start.year + 1, month=1)
        if start.month == 12
        else start.replace(month=start.month + 1)
    )


def month_label(now: datetime) -> str:
    """The period a usage notice is once per, e.g. `2026-12`."""
    return month_start(now).strftime("%Y-%m")
