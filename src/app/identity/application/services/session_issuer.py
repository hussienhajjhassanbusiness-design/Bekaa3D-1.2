"""Mints a login session: the row, the two tokens, the CSRF value, and the audit row (VS-051).

The same steps `Login` performs after its password and MFA checks. `Login` and
`CompleteMfaLogin` are deliberately left as they are in this slice; moving them onto this helper
is a follow-up refactor, kept out so a new feature cannot regress the password login."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

from app.core.config import get_settings
from app.core.security import csrf_token_for_session
from app.identity.application.ports import SessionStore
from app.identity.application.security.session_tokens import issue_access_token, issue_refresh_token
from app.identity.application.security.token_service import hash_token
from app.identity.domain.entities import User
from app.platform.application.ports.audit_writer import AuditWriter


@dataclass(frozen=True)
class IssuedSession:
    session_id: UUID
    expires_at: datetime
    access_token: str
    refresh_token: str
    csrf_token: str


async def issue_session(
    *,
    user: User,
    sessions: SessionStore,
    audit: AuditWriter,
    audit_action: str,
    audit_after: dict[str, Any] | None,
    ip_hash: str | None,
    user_agent: str | None,
    request_id: str | None,
) -> IssuedSession:
    """The caller holds the `users` row lock and has decided this user may sign in."""
    settings = get_settings()
    now = datetime.now(UTC)
    session_id = uuid4()
    expires_at = now + timedelta(days=settings.refresh_token_days)
    refresh_token = issue_refresh_token(
        session_id=session_id, token_version=1, expires_at=expires_at, now=now
    )
    await sessions.add(
        session_id=session_id,
        user_id=user.id,
        refresh_token_hash=hash_token(refresh_token),
        expires_at=expires_at,
        ip_hash=ip_hash,
        user_agent=user_agent,
    )
    await audit.record(
        actor_user_id=user.id,
        action=audit_action,
        entity_type="Session",
        entity_id=session_id,
        after_data=audit_after,
        request_id=request_id,
        ip_hash=ip_hash,
    )
    return IssuedSession(
        session_id=session_id,
        expires_at=expires_at,
        access_token=issue_access_token(
            user_id=user.id,
            session_id=session_id,
            role=user.role,
            email_verified=user.is_verified,
            now=now,
            auth_epoch=user.auth_epoch,
        ),
        refresh_token=refresh_token,
        csrf_token=csrf_token_for_session(session_id),
    )
