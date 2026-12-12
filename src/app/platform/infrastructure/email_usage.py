"""The outbox's sending usage against its limits (ADR-058), on the caller's session."""

from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app.platform.application.services.settings_reader import SettingsReader
from app.platform.domain.email_quota import (
    DAILY_LIMIT_SETTING,
    MONTHLY_LIMIT_SETTING,
    EmailUsage,
    day_start,
    month_start,
    next_day_start,
    next_month_start,
)
from app.platform.infrastructure.repositories import EmailOutboxRepository, SettingRepository


async def read_email_usage(session: AsyncSession, now: datetime) -> EmailUsage:
    outbox = EmailOutboxRepository(session)
    settings = SettingsReader(SettingRepository(session))
    return EmailUsage(
        sent_this_month=await outbox.count_sent_between(month_start(now), next_month_start(now)),
        monthly_limit=await settings.get_int(MONTHLY_LIMIT_SETTING),
        sent_today=await outbox.count_sent_between(day_start(now), next_day_start(now)),
        daily_limit=await settings.get_int(DAILY_LIMIT_SETTING),
    )
