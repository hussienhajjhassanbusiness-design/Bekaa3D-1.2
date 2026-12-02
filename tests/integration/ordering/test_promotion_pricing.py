"""Promotions through checkout (ADR-051): the price charged and its snapshots, cash limits on
the discounted total, physical, STL and mixed carts, never a free line, and offers that stay
on the list price (BR-090) while offer checkout charges min(agreed, today's price)."""

import uuid
from collections.abc import Iterator
from typing import Any

import httpx
import pytest
import pytest_asyncio
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.catalog.domain.promotions import DiscountType, PromotionScope
from app.main import app as main_app
from tests.catalog_seed import retire_seeded_catalog_values  # noqa: F401
from tests.integration.catalog.promotion_support import (
    no_promotions,  # noqa: F401
    seed_promotion,
)
from tests.integration.catalog.storefront_support import seed_refs
from tests.integration.deep_support import assert_problem, client_for, create_user, csrf, login
from tests.integration.negotiation.offer_support import act, seed_offer, submit
from tests.integration.ordering.checkout_support import (
    add_to_cart,
    checkout_body,
    new_key,
    post_checkout,
    shop_open,  # noqa: F401
)
from tests.integration.ordering.physical_support import (
    physical,
    pickup_body,
    post,
    random_phone,
    setting,
    signed_in_buyer,
    stl,
)

pytestmark = [
    pytest.mark.integration,
    pytest.mark.usefixtures("configured_app", "shop_open", "no_promotions"),
]

CART = "/api/v1/cart"
CAP = {"amount_cents": 10_000, "currency": "USD"}


@pytest.fixture
def client() -> Iterator[TestClient]:
    with client_for(main_app) as c:
        yield c


@pytest_asyncio.fixture(autouse=True)
async def _pickup_address(db_engine: AsyncEngine) -> Any:
    async with setting(db_engine, "pickup_address", "Workshop, Zahle"):
        yield


def _line(client: TestClient) -> dict[str, Any]:
    [line] = client.get(CART).json()["items"]
    return dict(line)


def _online_pickup() -> dict[str, Any]:
    return checkout_body(fulfillment_method="pickup", contact_phone=random_phone())


async def _snapshots(engine: AsyncEngine, order_id: str) -> dict[str, tuple[int, int, Any]]:
    """Per product type: (unit price, list price snapshot, promotion id)."""
    sql = (
        "SELECT product_type::text, unit_price_cents, list_price_cents_snapshot, promotion_id"
        " FROM order_items WHERE order_id = :o"
    )
    async with engine.connect() as conn:
        rows = (await conn.execute(text(sql), {"o": order_id})).all()
    return {r[0]: (r[1], r[2], r[3]) for r in rows}


# ------------------------------------------------------------- cart and online


async def test_cart_and_checkout_charge_and_snapshot_the_promotional_price(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    product = await stl(db_session, price_cents=2500)
    promotion = await seed_promotion(db_session, discount_value=20)
    await signed_in_buyer(client, db_session, product)

    line = _line(client)
    assert (line["snapshot_price"]["amount_cents"], line["current_price"]["amount_cents"]) == (
        2000,
        2000,
    )
    response = post_checkout(client, checkout_body())
    assert response.status_code == 201, response.text
    order = response.json()["order"]
    assert order["total"]["amount_cents"] == 2000

    # The line keeps what was charged, the list price and the promotion, whatever follows.
    async with db_engine.begin() as conn:
        await conn.execute(text("UPDATE promotions SET is_active = false"))
    assert await _snapshots(db_engine, order["id"]) == {"stl": (2000, 2500, promotion)}


async def test_a_promotion_starting_after_add_to_cart_is_a_price_change_to_confirm(
    client: TestClient, db_session: AsyncSession
) -> None:
    product = await stl(db_session, price_cents=2500)
    await signed_in_buyer(client, db_session, product)
    await seed_promotion(db_session, discount_type=DiscountType.FIXED, discount_value=500)

    assert _line(client)["price_changed"] is True
    refused = post_checkout(client, checkout_body())
    assert_problem(refused, 409, "CART_PRICE_CHANGED")
    assert refused.json()["price_changes"][0]["new_amount_cents"] == 2000
    confirmed = post_checkout(
        client,
        checkout_body(
            accepted_price_changes=[
                {"product_id": str(product), "amount_cents": 2000, "currency": "USD"}
            ]
        ),
    )
    assert confirmed.status_code == 201, confirmed.text
    assert confirmed.json()["order"]["total"]["amount_cents"] == 2000


async def test_a_promotion_ending_after_add_to_cart_is_a_price_change_back_to_the_list_price(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    product = await stl(db_session, price_cents=2500)
    await seed_promotion(db_session, discount_value=20)
    await signed_in_buyer(client, db_session, product)
    async with db_engine.begin() as conn:
        await conn.execute(text("UPDATE promotions SET is_active = false"))

    refused = post_checkout(client, checkout_body())
    assert_problem(refused, 409, "CART_PRICE_CHANGED")
    change = refused.json()["price_changes"][0]
    assert (change["old_amount_cents"], change["new_amount_cents"]) == (2000, 2500)
    confirmed = post_checkout(
        client,
        checkout_body(
            accepted_price_changes=[
                {"product_id": str(product), "amount_cents": 2500, "currency": "USD"}
            ]
        ),
    )
    assert confirmed.status_code == 201, confirmed.text
    order = confirmed.json()["order"]
    assert await _snapshots(db_engine, order["id"]) == {"stl": (2500, 2500, None)}


async def test_out_of_scope_products_keep_their_list_price_in_the_cart(
    client: TestClient, db_session: AsyncSession
) -> None:
    product = await stl(db_session, price_cents=2500)
    await seed_promotion(db_session, scope=PromotionScope.PHYSICAL)
    await signed_in_buyer(client, db_session, product)
    assert _line(client)["current_price"]["amount_cents"] == 2500


async def test_a_physical_cart_online_is_charged_and_snapshotted_at_the_promotional_price(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    lamp = await physical(db_session, price_cents=4000)
    promotion = await seed_promotion(db_session, discount_value=25, scope=PromotionScope.PHYSICAL)
    await signed_in_buyer(client, db_session, lamp)
    add_to_cart(client, lamp)  # quantity 2
    response = post(client, _online_pickup())
    assert response.status_code == 201, response.text
    order = response.json()["order"]
    assert order["total"]["amount_cents"] == 6000
    assert await _snapshots(db_engine, order["id"]) == {"physical": (3000, 4000, promotion)}


async def test_a_mixed_cart_online_prices_each_line_under_the_promotion(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    refs = await seed_refs(db_session)
    lamp = await physical(db_session, refs, price_cents=2500)
    model = await stl(db_session, refs, price_cents=900)
    promotion = await seed_promotion(db_session, discount_value=20)
    await signed_in_buyer(client, db_session, lamp, model)
    response = post(client, _online_pickup())
    assert response.status_code == 201, response.text
    order = response.json()["order"]
    assert order["total"]["amount_cents"] == 2000 + 720
    assert await _snapshots(db_engine, order["id"]) == {
        "physical": (2000, 2500, promotion),
        "stl": (720, 900, promotion),
    }


# --------------------------------------------------------- never a free line


async def test_online_a_fixed_discount_at_the_price_does_not_apply_so_nothing_is_free(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    """BR-152: before ADR-051 the line went to $0 and checkout refused `zero_total`."""
    product = await stl(db_session, price_cents=900)
    await seed_promotion(db_session, discount_type=DiscountType.FIXED, discount_value=900)
    await signed_in_buyer(client, db_session, product)
    assert _line(client)["current_price"]["amount_cents"] == 900
    response = post_checkout(client, checkout_body())
    assert response.status_code == 201, response.text
    order = response.json()["order"]
    assert await _snapshots(db_engine, order["id"]) == {"stl": (900, 900, None)}


async def test_a_mixed_cart_discounts_only_the_lines_the_fixed_amount_leaves_above_zero(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    refs = await seed_refs(db_session)
    lamp = await physical(db_session, refs, price_cents=2500)
    model = await stl(db_session, refs, price_cents=900)
    promotion = await seed_promotion(
        db_session, discount_type=DiscountType.FIXED, discount_value=1000
    )
    await signed_in_buyer(client, db_session, lamp, model)
    response = post(client, _online_pickup())
    assert response.status_code == 201, response.text
    order = response.json()["order"]
    assert order["total"]["amount_cents"] == 1500 + 900
    assert await _snapshots(db_engine, order["id"]) == {
        "physical": (1500, 2500, promotion),
        "stl": (900, 900, None),
    }


async def test_cash_a_fixed_discount_above_the_price_does_not_apply_so_cash_stays_allowed(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    """Before ADR-051 the $0 line refused cash (`zero_total`, ADR-043 d12)."""
    lamp = await physical(db_session, price_cents=800)
    await seed_promotion(db_session, discount_type=DiscountType.FIXED, discount_value=1000)
    await signed_in_buyer(client, db_session, lamp)
    response = post(client, pickup_body(random_phone()))
    assert response.status_code == 201, response.text
    order = response.json()["order"]
    assert await _snapshots(db_engine, order["id"]) == {"physical": (800, 800, None)}


# ------------------------------------------------------------------ cash cap


@pytest.mark.parametrize(("percent", "allowed"), [(40, True), (20, False)])
async def test_the_cash_cap_is_checked_on_the_discounted_total(
    client: TestClient,
    db_session: AsyncSession,
    db_engine: AsyncEngine,
    percent: int,
    allowed: bool,
) -> None:
    """$150 list: 40 % off is $90 (under the $100 cap), 20 % off is $120 (over it)."""
    lamp = await physical(db_session, price_cents=15_000)
    await seed_promotion(db_session, discount_value=percent)
    async with setting(db_engine, "cash_max_order_total", CAP):
        await signed_in_buyer(client, db_session, lamp)
        response = post(client, pickup_body(random_phone()))
    if allowed:
        assert response.status_code == 201, response.text
        assert response.json()["order"]["total"]["amount_cents"] == 9000
        return
    assert_problem(response, 422, "CASH_PAYMENT_LIMIT_REACHED")
    assert response.json()["reason"] == "order_total"


# -------------------------------------------------------------------- offers


@pytest.mark.parametrize(
    ("amount", "status", "code"),
    [(1749, 422, "OFFER_BELOW_MINIMUM"), (1750, 201, None), (2500, 201, None)],
)
async def test_an_offer_is_bounded_by_the_list_price_not_the_promotional_price(
    client: TestClient, db_session: AsyncSession, amount: int, status: int, code: str | None
) -> None:
    """BR-090: 70 % of the $25 list price, up to $25, while a 50 % promotion runs."""
    product = await stl(db_session, price_cents=2500)
    await seed_promotion(db_session, discount_value=50)
    login(client, (await create_user(db_session)).email)
    response = submit(client, product, amount)
    if code is None:
        assert response.status_code == status, response.text
    else:
        assert_problem(response, status, code)


async def test_a_customer_counter_uses_the_list_price_floor_under_a_promotion(
    client: TestClient, db_session: AsyncSession
) -> None:
    product = await stl(db_session, price_cents=2500)
    await seed_promotion(db_session, discount_value=50)
    user = await create_user(db_session)
    login(client, user.email)
    offer = await seed_offer(
        db_session, user_id=user.id, product_id=product, status="awaiting_customer"
    )
    below = act(client, offer, "counter", {"amount_cents": 1749, "currency": "USD"})
    assert_problem(below, 422, "OFFER_BELOW_MINIMUM")
    at_floor = act(client, offer, "counter", {"amount_cents": 1750, "currency": "USD"})
    assert at_floor.status_code == 200, at_floor.text


async def test_accept_caps_the_agreed_price_at_the_list_price_not_the_promotional_one(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    product = await stl(db_session, price_cents=2500)
    await seed_promotion(db_session, discount_value=50)
    user = await create_user(db_session)
    login(client, user.email)
    offer = await seed_offer(
        db_session,
        user_id=user.id,
        product_id=product,
        status="awaiting_customer",
        current_amount_cents=2000,
    )
    accepted = act(client, offer, "accept", {"expected_amount_cents": 2000})
    assert accepted.status_code == 200, accepted.text
    async with db_engine.connect() as conn:
        agreed = await conn.scalar(
            text("SELECT agreed_amount_cents FROM offers WHERE id = :o"), {"o": offer}
        )
    assert agreed == 2000


def _offer_checkout(client: TestClient, offer_id: uuid.UUID) -> httpx.Response:
    response: httpx.Response = client.post(
        f"/api/v1/me/offers/{offer_id}/checkout",
        json={"accept_terms": True, "accept_digital_final_sale": True},
        headers=csrf(client) | {"Idempotency-Key": new_key()},
    )
    return response


@pytest.mark.parametrize(
    ("percent", "charged", "keeps_promotion"), [(50, 1250, True), (10, 2000, False)]
)
async def test_offer_checkout_charges_the_lower_of_agreed_and_promotional_price(
    client: TestClient,
    db_session: AsyncSession,
    db_engine: AsyncEngine,
    percent: int,
    charged: int,
    keeps_promotion: bool,
) -> None:
    """ADR-051 d7: agreed $20 on a $25 list; 50 % off ($12.50) wins, 10 % off ($22.50) not."""
    product = await stl(db_session, price_cents=2500)
    user = await create_user(db_session)
    login(client, user.email)
    offer = await seed_offer(
        db_session,
        user_id=user.id,
        product_id=product,
        status="accepted",
        responds_by=None,
        current_amount_cents=2000,
        agreed_amount_cents=2000,
    )
    promotion = await seed_promotion(db_session, discount_value=percent)
    response = _offer_checkout(client, offer)
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["order"]["total"]["amount_cents"] == charged
    async with db_engine.connect() as conn:
        paid = await conn.scalar(
            text("SELECT amount_cents FROM payments WHERE id = :p"), {"p": body["payment"]["id"]}
        )
    assert paid == charged
    expected = (charged, 2500, promotion if keeps_promotion else None)
    assert await _snapshots(db_engine, body["order"]["id"]) == {"stl": expected}
