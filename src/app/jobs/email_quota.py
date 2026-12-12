"""Administrators' view of the sending quota (ADR-058): in-app usage notices, at most once a
month per threshold, and the daily digest email that replaces most alert emails."""

from datetime import UTC, datetime
from typing import Any, Final

import structlog
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.engagement.public import (
    NotificationType,
    count_unread_payment_alerts,
    create_notification,
)
from app.identity.public import active_administrator_contacts
from app.payments.public import count_awaiting_confirmation
from app.platform.domain.email_quota import SendScope, day_start, month_label
from app.platform.public import (
    WARN_PERCENT_SETTING,
    EmailUsage,
    SqlAuditWriter,
    SqlOutboxWriter,
    read_email_usage,
    settings_reader,
)

logger = structlog.get_logger()

WARNING_ACTION: Final = "email.quota_warning"
DIGEST_ACTION: Final = "email.digest_sent"
DIGEST_TEMPLATE = "admin_email_digest"
ENTITY_TYPE: Final = "email_outbox"


async def warn_on_email_usage(factory: async_sessionmaker[AsyncSession]) -> int:
    """One in-app notice per administrator for each threshold first reached this month.
    Never raises: a failed notice must not stop the outbox."""
    try:
        async with factory() as session, session.begin():
            return await _warn(session, datetime.now(UTC))
    except Exception as exc:
        # The type only: a database error's text carries its bound parameters.
        await logger.aerror("email_quota_warning_failed", error=type(exc).__name__)
        return 0


async def _warn(session: AsyncSession, now: datetime) -> int:
    usage = await read_email_usage(session, now)
    warn_percent = await settings_reader(session).get_int(WARN_PERCENT_SETTING)
    reached = usage.warnings_reached(warn_percent)
    if not reached:
        return 0
    await _lock(session, WARNING_ACTION)
    period = month_label(now)
    audit = SqlAuditWriter(session)
    raised = 0
    for percent in reached:
        matching = {"period": period, "threshold_percent": str(percent)}
        if await audit.recorded(
            action=WARNING_ACTION,
            entity_type=ENTITY_TYPE,
            entity_id=None,
            matching=matching,
            since=None,  # the label names the month; few rows, on the action index
        ):
            continue
        await audit.record(
            actor_user_id=None,
            action=WARNING_ACTION,
            entity_type=ENTITY_TYPE,
            entity_id=None,
            after_data=matching | _usage_data(usage),
        )
        payload = {
            "event": WARNING_ACTION,
            "threshold_percent": percent,
            "sent": usage.sent_this_month,
            "limit": usage.monthly_limit,
            "period": period,
        }
        for admin_id, _email in await active_administrator_contacts(session):
            await create_notification(
                session,
                user_id=admin_id,
                notification_type=NotificationType.ACCOUNT,
                payload=payload,
            )
        raised += 1
        await logger.awarning(
            "email_quota_warning", threshold_percent=percent, **_usage_data(usage)
        )
    return raised


async def send_admin_digest(ctx: dict[str, Any]) -> int:
    """arq job, daily: one digest email per active, verified administrator with something to
    report (ADR-058 d4). An audit row per UTC day makes a second run that day a no-op."""
    now = datetime.now(UTC)
    day = day_start(now).date().isoformat()
    async with ctx["session_factory"]() as session, session.begin():
        await _lock(session, DIGEST_ACTION)
        audit = SqlAuditWriter(session)
        if await audit.recorded(
            action=DIGEST_ACTION,
            entity_type=ENTITY_TYPE,
            entity_id=None,
            matching={"day": day},
            since=None,  # the label names the day; one row a day, on the action index
        ):
            return 0
        usage = await read_email_usage(session, now)
        if usage.scope() is not SendScope.ALL:
            # It would wait behind the limit and go out stale; the in-app notices said why.
            await logger.awarning("admin_email_digest_skipped", **_usage_data(usage))
            return 0
        warn_percent = await settings_reader(session).get_int(WARN_PERCENT_SETTING)
        waiting = await count_awaiting_confirmation(session)
        contacts = await active_administrator_contacts(session)
        open_alerts = await count_unread_payment_alerts(session, [admin for admin, _ in contacts])
        sent = 0
        for admin_id, email in contacts:
            alerts = open_alerts.get(admin_id, 0)
            if not (waiting or alerts or usage.warnings_reached(warn_percent)):
                continue  # an empty digest would spend quota to say nothing
            await SqlOutboxWriter(session).add(
                user_id=admin_id,
                recipient_email=email,
                template=DIGEST_TEMPLATE,
                payload={"day": day, "transfer_orders_waiting": waiting, "open_alerts": alerts}
                | _usage_data(usage),
            )
            sent += 1
        await audit.record(
            actor_user_id=None,
            action=DIGEST_ACTION,
            entity_type=ENTITY_TYPE,
            entity_id=None,
            after_data={"day": day, "administrators": sent},
        )
    await logger.ainfo("admin_email_digest", administrators=sent)
    return sent


def _usage_data(usage: EmailUsage) -> dict[str, int]:
    return {
        "emails_sent_this_month": usage.sent_this_month,
        "email_monthly_limit": usage.monthly_limit,
        "emails_sent_today": usage.sent_today,
        "email_daily_limit": usage.daily_limit,
    }


async def _lock(session: AsyncSession, name: str) -> None:
    """Serialises two runs of one check, so the audit lookup sees the other's row."""
    await session.execute(select(func.pg_advisory_xact_lock(func.hashtextextended(name, 0))))
