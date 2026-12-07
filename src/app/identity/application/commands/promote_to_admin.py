"""Create the first administrator (VS-021): there is no admin-creation endpoint, and raw SQL
skips the audit log and the session revocation. Run from `python -m app.cli create-admin`."""

from dataclasses import dataclass
from datetime import UTC, datetime
from enum import StrEnum
from uuid import UUID

from app.identity.application.ports import UserStore
from app.identity.domain.enums import UserRole
from app.platform.application.ports.audit_writer import AuditWriter

AUDIT_ACTION = "user.promoted_to_admin"
CLI_ACTOR = "system:cli"


class PromotionOutcome(StrEnum):
    PROMOTED = "promoted"
    ALREADY_ADMIN = "already_admin"
    NOT_FOUND = "not_found"
    NOT_LIVE = "not_live"
    NOT_VERIFIED = "not_verified"


@dataclass(frozen=True)
class PromotionResult:
    outcome: PromotionOutcome
    user_id: UUID | None = None


class PromoteToAdmin:
    """Promote an existing, live, verified account. Runs in the caller's transaction, which
    owns the commit: the role change, the epoch bump and the audit row land together or not
    at all (BR-132). The actor is the system, not a user (`actor_user_id` is NULL)."""

    def __init__(self, user_repo: UserStore, audit_writer: AuditWriter) -> None:
        self._users = user_repo
        self._audit = audit_writer

    async def execute(self, *, email: str) -> PromotionResult:
        user = await self._users.get_by_email_for_update(email.strip())
        if user is None:
            return PromotionResult(PromotionOutcome.NOT_FOUND)
        if not user.can_authenticate:
            return PromotionResult(PromotionOutcome.NOT_LIVE, user.id)
        if not user.is_verified:
            return PromotionResult(PromotionOutcome.NOT_VERIFIED, user.id)

        before = {"role": user.role.value, "auth_epoch": user.auth_epoch}
        if not user.promote_to_admin(datetime.now(UTC)):
            return PromotionResult(PromotionOutcome.ALREADY_ADMIN, user.id)

        await self._users.save(user)
        await self._audit.record(
            actor_user_id=None,
            action=AUDIT_ACTION,
            entity_type="User",
            entity_id=user.id,
            before_data=before,
            after_data={
                "role": UserRole.ADMIN.value,
                "auth_epoch": user.auth_epoch,
                "actor": CLI_ACTOR,
            },
        )
        return PromotionResult(PromotionOutcome.PROMOTED, user.id)
