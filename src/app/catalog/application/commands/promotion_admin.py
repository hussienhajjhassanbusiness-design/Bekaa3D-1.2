"""Administrator writes on promotions, each atomic with its audit row (ADR-051 d11).
An update locks the promotion first; checkouts share-lock it, so it waits for them (d9)."""

from collections.abc import Callable
from datetime import datetime
from typing import Any
from uuid import UUID

from app.catalog.application.ports import PromotionStore
from app.catalog.domain.exceptions import PromotionNotFoundError, PromotionValidationError
from app.catalog.domain.promotions import (
    Promotion,
    PromotionFields,
    PromotionScope,
    normalized,
    validate_promotion,
)
from app.platform.application.ports.audit_writer import AuditWriter

ENTITY_TYPE = "promotion"


def audit_data(promotion: Promotion) -> dict[str, Any]:
    f = promotion.fields
    return {
        "name": f.name,
        "badge_text": f.badge_text,
        "discount_type": f.discount_type.value,
        "discount_value": f.discount_value,
        "currency": f.currency,
        "scope": f.scope.value,
        "product_ids": sorted(str(i) for i in f.product_ids),
        "starts_at": f.starts_at.isoformat(),
        "ends_at": f.ends_at.isoformat(),
        "active": f.active,
    }


async def _checked(promotions: PromotionStore, fields: PromotionFields) -> PromotionFields:
    clean = normalized(fields)
    errors = validate_promotion(clean)
    if clean.scope is PromotionScope.SELECTED and "product_ids" not in errors:
        missing = clean.product_ids - await promotions.live_product_ids(clean.product_ids)
        if missing:
            errors["product_ids"] = "must name existing, not deleted products"
    if errors:
        raise PromotionValidationError(errors)
    return clean


class CreatePromotion:
    def __init__(self, promotions: PromotionStore, audit: AuditWriter) -> None:
        self._promotions = promotions
        self._audit = audit

    async def execute(
        self,
        fields: PromotionFields,
        *,
        actor_user_id: UUID,
        now: datetime,
        request_id: str | None,
        ip_hash: str | None,
    ) -> Promotion:
        created = await self._promotions.create(await _checked(self._promotions, fields), now)
        await self._audit.record(
            actor_user_id=actor_user_id,
            action="promotion.created",
            entity_type=ENTITY_TYPE,
            entity_id=created.id,
            after_data=audit_data(created),
            request_id=request_id,
            ip_hash=ip_hash,
        )
        return created


class UpdatePromotion:
    def __init__(self, promotions: PromotionStore, audit: AuditWriter) -> None:
        self._promotions = promotions
        self._audit = audit

    async def execute(
        self,
        promotion_id: UUID,
        merge: Callable[[PromotionFields], PromotionFields],
        *,
        actor_user_id: UUID,
        now: datetime,
        request_id: str | None,
        ip_hash: str | None,
    ) -> Promotion:
        """`merge(current_fields)` builds the requested fields; a no-op writes nothing."""
        current = await self._promotions.get(promotion_id, for_update=True)
        if current is None:
            raise PromotionNotFoundError(promotion_id)
        fields = await _checked(self._promotions, merge(current.fields))
        if fields == current.fields:
            return current
        updated = await self._promotions.update(current, fields, now)
        await self._audit.record(
            actor_user_id=actor_user_id,
            action="promotion.updated",
            entity_type=ENTITY_TYPE,
            entity_id=updated.id,
            before_data=audit_data(current),
            after_data=audit_data(updated),
            request_id=request_id,
            ip_hash=ip_hash,
        )
        return updated
