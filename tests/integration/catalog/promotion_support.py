"""Helpers for the promotion suites. A promotion is global (an `all` one reprices every
product), so each test switches every promotion off before and after itself, deleting the
rows no order line names (those must stay: `order_items.promotion_id` is RESTRICT)."""

import uuid
from collections.abc import AsyncIterator, Iterable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.catalog.domain.promotions import DiscountType, PromotionScope
from app.catalog.infrastructure.models import PromotionModel, PromotionProductModel

ADMIN_PROMOTIONS = "/api/v1/admin/promotions"
PUBLIC_PROMOTIONS = "/api/v1/promotions"


_UNREFERENCED = "NOT IN (SELECT promotion_id FROM order_items WHERE promotion_id IS NOT NULL)"


async def _empty(engine: AsyncEngine) -> None:
    async with engine.begin() as conn:
        await conn.execute(text("UPDATE promotions SET is_active = false"))
        await conn.execute(
            text(f"DELETE FROM promotion_products WHERE promotion_id {_UNREFERENCED}")
        )
        await conn.execute(text(f"DELETE FROM promotions WHERE id {_UNREFERENCED}"))


@pytest_asyncio.fixture
async def no_promotions(db_engine: AsyncEngine) -> AsyncIterator[None]:
    await _empty(db_engine)
    yield
    await _empty(db_engine)


async def seed_promotion(
    db: AsyncSession, *, products: Iterable[uuid.UUID] = (), **over: Any
) -> uuid.UUID:
    """Active now by default: 20% off everything for a day either side of now."""
    now = datetime.now(UTC)
    values: dict[str, Any] = {
        "name": "Eid Sale",
        "discount_type": DiscountType.PERCENTAGE,
        "discount_value": 20,
        "scope": PromotionScope.ALL,
        "starts_at": now - timedelta(days=1),
        "ends_at": now + timedelta(days=1),
        "is_active": True,
    } | over
    if values["discount_type"] is DiscountType.FIXED:
        values.setdefault("currency", "USD")
    row = PromotionModel(**values)
    db.add(row)
    await db.flush()
    db.add_all(PromotionProductModel(promotion_id=row.id, product_id=p) for p in products)
    await db.commit()
    return row.id


def promotion_body(**over: Any) -> dict[str, Any]:
    now = datetime.now(UTC)
    return {
        "name": "Ramadan Sale",
        "badge_text": "Ramadan",
        "discount_type": "percentage",
        "discount_value": 25,
        "scope": "all",
        "starts_at": (now - timedelta(hours=1)).isoformat(),
        "ends_at": (now + timedelta(days=7)).isoformat(),
        "active": True,
    } | over
