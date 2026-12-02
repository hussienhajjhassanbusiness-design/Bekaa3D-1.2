"""Refunds of promotional lines in a mixed order (ADR-051 d8): what is refundable is what was
charged, the line's `unit_price_cents`, never its list price, even after the promotion ends."""

import json
import uuid
from collections.abc import AsyncIterator

import pytest
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.main import app as main_app
from app.payments.infrastructure.providers.mock import MockPaymentProvider
from tests.catalog_seed import retire_seeded_catalog_values  # noqa: F401
from tests.integration.catalog.promotion_support import (
    no_promotions,  # noqa: F401
    seed_promotion,
)
from tests.integration.catalog.storefront_support import seed_refs
from tests.integration.deep_support import assert_problem, client_for, mfa_admin
from tests.integration.ordering.checkout_support import (
    checkout_body,
    shop_open,  # noqa: F401
)
from tests.integration.ordering.physical_support import (
    physical,
    post,
    random_phone,
    setting,
    signed_in_buyer,
    stl,
)
from tests.integration.payments.refund_support import create, ok, statuses
from tests.integration.payments.verification_support import (
    WEBHOOK,
    mock_fixture,  # noqa: F401
    signed,
)

pytestmark = [
    pytest.mark.integration,
    pytest.mark.usefixtures("configured_app", "shop_open", "no_promotions"),
]


@pytest_asyncio.fixture(autouse=True)
async def _pickup_address(db_engine: AsyncEngine) -> AsyncIterator[None]:
    async with setting(db_engine, "pickup_address", "Workshop, Zahle"):
        yield


async def _paid_mixed_order(
    db: AsyncSession, engine: AsyncEngine, mock: MockPaymentProvider
) -> tuple[uuid.UUID, dict[str, uuid.UUID]]:
    """Lamp $25 and STL $9 at 20 % off, checked out online ($27.20), verified as paid."""
    refs = await seed_refs(db)
    lamp = await physical(db, refs, price_cents=2500)
    model = await stl(db, refs, price_cents=900)
    await seed_promotion(db, discount_value=20)
    with client_for(main_app) as client:
        await signed_in_buyer(client, db, lamp, model)
        body = checkout_body(fulfillment_method="pickup", contact_phone=random_phone())
        placed = post(client, body)
    assert placed.status_code == 201, placed.text
    assert placed.json()["order"]["total"]["amount_cents"] == 2720
    order_id, payment_id = placed.json()["order"]["id"], placed.json()["payment"]["id"]

    await mock.simulate(uuid.UUID(payment_id), "paid")
    async with engine.connect() as conn:
        reference = await conn.scalar(
            text("SELECT provider_payment_id FROM payments WHERE id = :p"), {"p": payment_id}
        )
        lines = (
            await conn.execute(
                text("SELECT product_type::text, id FROM order_items WHERE order_id = :o"),
                {"o": order_id},
            )
        ).all()
    event = {
        "event_id": f"ev_{uuid.uuid4().hex}",
        "type": "payment",
        "payment_reference": payment_id,
        "provider_payment_id": reference,
    }
    raw = json.dumps(event).encode()
    with client_for(main_app) as provider:
        assert provider.post(WEBHOOK, content=raw, headers=signed(raw)).status_code == 200
    return uuid.UUID(order_id), dict(lines)


async def test_a_partial_refund_of_a_promotional_line_is_bounded_by_the_charged_price(
    db_engine: AsyncEngine, db_session: AsyncSession, mock: MockPaymentProvider
) -> None:
    order, line = await _paid_mixed_order(db_session, db_engine, mock)
    async with db_engine.begin() as conn:  # the promotion's end must not reprice a paid order
        await conn.execute(text("UPDATE promotions SET is_active = false"))

    with client_for(main_app) as admin:
        await mfa_admin(admin, db_session)
        # The STL was charged $7.20 (list $9): $7.21 is more than the customer paid for it.
        refused = create(admin, order, [(line["stl"], 721)])
        assert_problem(refused, 422, "REFUND_EXCEEDS_AVAILABLE")
        assert ok(create(admin, order, [(line["physical"], 500)]), 201)["amount_cents"] == 500
        # $15.00 is left of the $20.00 charged for the lamp, not $20.00 of its $25.00 list.
        over = create(admin, order, [(line["physical"], 1501)])
        assert_problem(over, 422, "REFUND_EXCEEDS_AVAILABLE")
        both = ok(create(admin, order, [(line["physical"], 1000), (line["stl"], 720)]), 201)
        assert both["amount_cents"] == 1720

    assert await statuses(db_engine, order) == ("partially_refunded", "partially_refunded")
    async with db_engine.connect() as conn:
        refunded = await conn.scalar(
            text("SELECT sum(amount_cents) FROM refunds WHERE order_id = :o"), {"o": order}
        )
    assert refunded == 500 + 1720  # $22.20 of the $27.20 paid; $5.00 of the lamp remains
