from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from enum import Enum
from typing import Any

import structlog

from app.core.config import get_settings
from app.integrations.email.errors import EmailRateLimitedError, PermanentEmailError
from app.integrations.email.factory import get_email_provider
from app.integrations.email.ports import EmailProviderPort
from app.jobs.email_quota import warn_on_email_usage
from app.platform.domain.email_quota import SendScope, next_day_start, next_month_start
from app.platform.domain.entities import EmailOutboxMessage
from app.platform.domain.enums import OutboxStatus
from app.platform.infrastructure.repositories import EmailOutboxRepository
from app.platform.public import read_email_usage

logger = structlog.get_logger()

BATCH_SIZE = 20
RETRY_BASE_SECONDS = 60
QUOTA_PROBE_INTERVAL = timedelta(hours=1)


async def dispatch_outbox(ctx: dict[str, Any]) -> int:
    """arq job, every minute (SRS 23): one transaction per message, so a failed commit
    re-sends one message only; `claim_due` keeps workers apart. The quota (ADR-058 d7) is
    read once per tick and counted as it goes."""
    session_factory = ctx["session_factory"]
    # The worker resolves it once at startup; resolving here is the path for direct callers.
    provider = ctx.get("email_provider") or get_email_provider(get_settings())
    async with session_factory() as session:
        usage = await read_email_usage(session, datetime.now(UTC))

    processed = sent = 0
    for _ in range(BATCH_SIZE):
        scope = usage.scope()
        if scope is SendScope.NONE:
            async with session_factory() as session:
                if await EmailOutboxRepository(session).has_due(datetime.now(UTC)):
                    await logger.awarning("outbox_quota_reached", **asdict(usage))
            break
        async with session_factory() as session, session.begin():
            repo = EmailOutboxRepository(session)
            claimed = await repo.claim_due(
                limit=1, now=datetime.now(UTC), priority_only=scope is SendScope.PRIORITY_ONLY
            )
            if not claimed:
                break
            message = claimed[0]
            outcome = await _send_one(provider, message)
            await repo.save(message)
        processed += 1
        if outcome is _Outcome.SENT:
            sent += 1
            usage = usage.after_one_sent()
        elif outcome is _Outcome.DEFERRED:
            break  # the provider refuses everything for now; the next tick asks again

    if sent:
        await warn_on_email_usage(session_factory)
    return processed


class _Outcome(Enum):
    SENT = "sent"
    FAILED = "failed"
    DEFERRED = "deferred"


async def _send_one(provider: EmailProviderPort, message: EmailOutboxMessage) -> _Outcome:
    try:
        await provider.send(
            to=message.recipient_email,
            template=message.template,
            payload=message.payload,
            # Lets the provider drop a duplicate when a commit failure after a
            # successful send re-delivers this row.
            idempotency_key=str(message.id),
        )
    except EmailRateLimitedError as exc:
        now = datetime.now(UTC)
        message.defer(str(exc), until=_deferred_until(exc, now), at=now)
        await logger.awarning(
            "outbox_send_deferred",
            outbox_id=str(message.id),
            quota=exc.quota,
            send_after=message.send_after.isoformat(),
        )
        return _Outcome.DEFERRED
    except PermanentEmailError as exc:
        # The provider will reject this message every time: no point in 4 more tries.
        message.mark_failed_permanently(str(exc), at=datetime.now(UTC))
        await logger.aerror(
            "outbox_message_permanently_failed",
            outbox_id=str(message.id),
            attempts=message.attempt_count,
            error=message.last_error,
        )
        return _Outcome.FAILED
    except Exception as exc:
        next_attempt = datetime.now(UTC) + timedelta(
            seconds=RETRY_BASE_SECONDS * (2**message.attempt_count)
        )
        message.mark_failed(str(exc), next_attempt_at=next_attempt, at=datetime.now(UTC))
        if message.status == OutboxStatus.FAILED:
            await logger.aerror(
                "outbox_message_permanently_failed",
                outbox_id=str(message.id),
                attempts=message.attempt_count,
            )
        else:
            await logger.awarning(
                "outbox_send_failed",
                outbox_id=str(message.id),
                attempt=message.attempt_count,
                # The scrubbed text, never str(exc): see mark_failed.
                error=message.last_error,
            )
        return _Outcome.FAILED
    message.mark_sent(datetime.now(UTC))
    return _Outcome.SENT


def _deferred_until(exc: EmailRateLimitedError, now: datetime) -> datetime:
    """A spent provider quota is probed again within the hour: its window may not be ours."""
    probe = now + QUOTA_PROBE_INTERVAL
    if exc.quota == "daily":
        return min(next_day_start(now), probe)
    if exc.quota == "monthly":
        return min(next_month_start(now), probe)
    return now + timedelta(seconds=exc.retry_after_seconds)
