"""A promotion ended while a checkout is priced under it (ADR-051 d9). Checkout share-locks
the active promotions it reads, so the administrator's end waits for that checkout: no
order commits at a promotional price after the promotion's end has been written."""

import asyncio
import uuid
from collections.abc import AsyncIterator, Callable, Sequence
from dataclasses import replace
from typing import Any

import pytest
import pytest_asyncio
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.catalog.application.commands.promotion_admin import UpdatePromotion
from app.catalog.domain.promotions import PromotionFields
from app.catalog.infrastructure.cart_product_reader import SqlCartProductReader
from app.catalog.infrastructure.promotion_repository import SqlPromotions
from app.platform.public import SqlAuditWriter
from tests.catalog_seed import retire_seeded_catalog_values  # noqa: F401
from tests.concurrency.barrier import meet_or_fail
from tests.integration.catalog.promotion_support import (
    no_promotions,  # noqa: F401
    seed_promotion,
)
from tests.integration.deep_support import PASSWORD, async_client, create_user, running_app
from tests.integration.negotiation.offer_support import seed_offer
from tests.integration.ordering.checkout_support import (
    CHECKOUT,
    ITEMS,
    checkout_body,
    new_key,
    shop_open,  # noqa: F401
)
from tests.integration.ordering.physical_support import stl

pytestmark = [
    pytest.mark.concurrency,
    pytest.mark.integration,
    pytest.mark.usefixtures("configured_app", "shop_open", "no_promotions"),
]
HOLD_SECONDS = 0.5


@pytest_asyncio.fixture
async def app(make_app: Callable[[], FastAPI]) -> AsyncIterator[FastAPI]:
    async with running_app(make_app) as running:
        yield running


def _switched_off(fields: PromotionFields) -> PromotionFields:
    return replace(fields, active=False)


def _held_reader(barrier: asyncio.Barrier) -> Any:
    original = SqlCartProductReader.get_many

    async def synced(
        self: SqlCartProductReader, product_ids: Sequence[uuid.UUID], *, for_checkout: bool = False
    ) -> Any:
        found = await original(self, product_ids, for_checkout=for_checkout)
        if for_checkout:  # the promotion is share-locked now; hold it while the admin moves
            await meet_or_fail(barrier)
            await asyncio.sleep(HOLD_SECONDS)
        return found

    return synced


async def _end_and_count(
    engine: AsyncEngine,
    barrier: asyncio.Barrier,
    promotion: uuid.UUID,
    admin_id: uuid.UUID,
    buyer_id: uuid.UUID,
) -> int:
    """Ends the promotion, then counts the buyer's orders as the end's own transaction sees them."""
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    await meet_or_fail(barrier)
    async with sessions() as db, db.begin():
        await UpdatePromotion(SqlPromotions(db), SqlAuditWriter(db)).execute(
            promotion,
            _switched_off,
            actor_user_id=admin_id,
            now=await db.scalar(text("SELECT now()")),
            request_id=None,
            ip_hash=None,
        )
        seen = await db.scalar(
            text("SELECT count(*) FROM orders WHERE user_id = :u"), {"u": buyer_id}
        )
    return int(seen or 0)


async def _after(engine: AsyncEngine, promotion: uuid.UUID, buyer_id: uuid.UUID) -> Any:
    """The promotion's `is_active` and the buyer's one order line."""
    async with engine.connect() as conn:
        active = await conn.scalar(
            text("SELECT is_active FROM promotions WHERE id = :p"), {"p": promotion}
        )
        line = (
            await conn.execute(
                text("SELECT unit_price_cents, promotion_id FROM order_items WHERE user_id = :u"),
                {"u": buyer_id},
            )
        ).one()
    return active, (line.unit_price_cents, line.promotion_id)


async def test_ending_a_promotion_waits_for_the_checkout_priced_under_it(
    app: FastAPI,
    db_engine: AsyncEngine,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    product = await stl(db_session, price_cents=2500)
    promotion = await seed_promotion(db_session, discount_value=20)
    buyer, admin = await create_user(db_session), await create_user(db_session)
    barrier = asyncio.Barrier(2)
    client = async_client(app)
    login = await client.post(
        "/api/v1/auth/login", json={"email": buyer.email, "password": PASSWORD}
    )
    assert login.status_code == 200, login.text
    headers = {"X-CSRF-Token": client.cookies["csrf_token"]}
    added = await client.post(ITEMS, json={"product_id": str(product)}, headers=headers)
    assert added.status_code == 200, added.text
    monkeypatch.setattr(SqlCartProductReader, "get_many", _held_reader(barrier))

    try:
        response, orders_seen_by_the_end = await asyncio.gather(
            client.post(
                CHECKOUT, json=checkout_body(), headers=headers | {"Idempotency-Key": new_key()}
            ),
            _end_and_count(db_engine, barrier, promotion, admin.id, buyer.id),
        )
    finally:
        await client.aclose()

    assert response.status_code == 201, response.text
    assert response.json()["order"]["total"]["amount_cents"] == 2000
    # The end was written only after the order at the promotional price had committed.
    assert orders_seen_by_the_end == 1
    assert await _after(db_engine, promotion, buyer.id) == (False, (2000, promotion))


async def test_ending_a_promotion_waits_for_the_offer_checkout_priced_under_it(
    app: FastAPI,
    db_engine: AsyncEngine,
    db_session: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Agreed $24 on a $25 list; 20 % off makes today's price $20, so the order is $20."""
    product = await stl(db_session, price_cents=2500)
    buyer, admin = await create_user(db_session), await create_user(db_session)
    offer = await seed_offer(
        db_session,
        user_id=buyer.id,
        product_id=product,
        status="accepted",
        responds_by=None,
        current_amount_cents=2400,
        agreed_amount_cents=2400,
    )
    promotion = await seed_promotion(db_session, discount_value=20)
    barrier = asyncio.Barrier(2)
    client = async_client(app)
    login = await client.post(
        "/api/v1/auth/login", json={"email": buyer.email, "password": PASSWORD}
    )
    assert login.status_code == 200, login.text
    headers = {"X-CSRF-Token": client.cookies["csrf_token"], "Idempotency-Key": new_key()}
    monkeypatch.setattr(SqlCartProductReader, "get_many", _held_reader(barrier))

    try:
        response, orders_seen_by_the_end = await asyncio.gather(
            client.post(
                f"/api/v1/me/offers/{offer}/checkout",
                json={"accept_terms": True, "accept_digital_final_sale": True},
                headers=headers,
            ),
            _end_and_count(db_engine, barrier, promotion, admin.id, buyer.id),
        )
    finally:
        await client.aclose()

    assert response.status_code == 201, response.text
    assert response.json()["order"]["total"]["amount_cents"] == 2000
    assert orders_seen_by_the_end == 1
    assert await _after(db_engine, promotion, buyer.id) == (False, (2000, promotion))
