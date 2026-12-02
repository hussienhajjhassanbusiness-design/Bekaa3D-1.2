"""Promotion rules held by PostgreSQL itself (ADR-051 d3, d8, d10), each refused by name:
percentage and fixed ranges, the currency of a fixed discount, the window, one live
`promotion_products` row per pair, and the order line's list price and promotion CHECKs."""

import uuid
from collections.abc import Iterator, Mapping
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.main import app as main_app
from tests.catalog_seed import retire_seeded_catalog_values  # noqa: F401
from tests.integration.catalog.promotion_support import (
    ADMIN_PROMOTIONS,
    no_promotions,  # noqa: F401
    promotion_body,
    seed_promotion,
)
from tests.integration.catalog.storefront_support import seed_product, seed_refs
from tests.integration.deep_support import client_for, create_user, csrf, mfa_admin
from tests.integration.ordering.physical_support import random_phone, seed_cash_order

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("configured_app", "no_promotions")]

NOW = datetime.now(UTC)
_PROMOTION = (
    "INSERT INTO promotions (name, discount_type, discount_value, currency, scope, starts_at,"
    " ends_at) VALUES ('Eid', CAST(:t AS promotion_discount_type), :v, :c, 'all', :s, :e)"
)


@pytest.fixture
def client() -> Iterator[TestClient]:
    with client_for(main_app) as c:
        yield c


def _constraint(error: IntegrityError) -> str | None:
    name = getattr(getattr(error.orig, "__cause__", None), "constraint_name", None)
    return name if isinstance(name, str) else None


async def _refused_by(engine: AsyncEngine, sql: str, params: Mapping[str, Any]) -> str | None:
    """The constraint that refuses `sql`, or None if it is accepted; always rolled back."""
    async with engine.connect() as conn:
        outer = await conn.begin()
        try:
            await conn.execute(text(sql), dict(params))
        except IntegrityError as exc:
            return _constraint(exc)
        finally:
            await outer.rollback()
    return None


def _promotion(**over: Any) -> dict[str, Any]:
    values = {"t": "percentage", "v": 20, "c": None, "s": NOW, "e": NOW + timedelta(days=1)}
    return values | over


@pytest.mark.parametrize(
    ("over", "constraint"),
    [
        ({"v": 91}, "ck_promotions_percentage_range"),
        ({"v": 0}, "ck_promotions_discount_positive"),
        ({"t": "fixed", "v": 100_000_001, "c": "USD"}, "ck_promotions_fixed_range"),
        ({"t": "fixed", "v": 500}, "ck_promotions_currency"),  # a fixed amount names USD
        ({"t": "fixed", "v": 500, "c": "EUR"}, "ck_promotions_currency"),
        ({"c": "USD"}, "ck_promotions_currency"),  # a percentage has no currency
        ({"e": NOW}, "ck_promotions_window_order"),
    ],
)
async def test_promotion_checks(
    db_engine: AsyncEngine, over: dict[str, Any], constraint: str
) -> None:
    assert await _refused_by(db_engine, _PROMOTION, _promotion(**over)) == constraint


@pytest.mark.parametrize(
    "over", [{"v": 90}, {"t": "fixed", "v": 100_000_000, "c": "USD"}, {"v": 1}]
)
async def test_promotion_limits_are_inclusive(db_engine: AsyncEngine, over: dict[str, Any]) -> None:
    assert await _refused_by(db_engine, _PROMOTION, _promotion(**over)) is None


async def test_one_live_row_per_promotion_and_product_any_number_of_removed_ones(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    product = (await seed_product(db_session, await seed_refs(db_session))).id
    promotion = await seed_promotion(db_session, products=[product])
    sql = (
        "INSERT INTO promotion_products (promotion_id, product_id, deleted_at) VALUES (:p, :q, :d)"
    )
    live = {"p": promotion, "q": product, "d": None}
    assert await _refused_by(db_engine, sql, live) == "uq_promotion_products_live"
    assert await _refused_by(db_engine, sql, live | {"d": NOW}) is None


async def test_an_order_line_is_never_above_its_list_price_and_a_promotion_line_is_below(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    user = await create_user(db_session)
    order = await seed_cash_order(db_session, user.id, random_phone(), total_cents=1000)
    promotion = await seed_promotion(db_session)
    sql = "UPDATE order_items SET list_price_cents_snapshot = :l, promotion_id = :p"
    sql += " WHERE order_id = :o"
    base = {"o": order, "p": None}
    assert await _refused_by(db_engine, sql, base | {"l": 999}) == "ck_order_items_list_price"
    assert await _refused_by(db_engine, sql, base | {"l": 1000, "p": promotion}) == (
        "ck_order_items_promotion_discounts"
    )
    assert await _refused_by(db_engine, sql, base | {"l": 1250, "p": promotion}) is None
    unknown = base | {"l": 1250, "p": uuid.uuid4()}
    assert await _refused_by(db_engine, sql, unknown) == "order_items_promotion_id_fkey"


async def test_changing_a_promotions_products_soft_deletes_the_removed_ones(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    """ADR-051 d10: nothing is hard-deleted; a product added back gets a new live row."""
    await mfa_admin(client, db_session)
    refs = await seed_refs(db_session)
    a, b = (await seed_product(db_session, refs)).id, (await seed_product(db_session, refs)).id
    created = client.post(
        ADMIN_PROMOTIONS,
        json=promotion_body(scope="selected", product_ids=[str(a)]),
        headers=csrf(client),
    ).json()
    path = f"{ADMIN_PROMOTIONS}/{created['id']}"
    for ids in ([str(b)], [str(a), str(b)]):
        patched = client.patch(path, json={"product_ids": ids}, headers=csrf(client))
        assert patched.status_code == 200, patched.text
    assert sorted(client.get(path).json()["product_ids"]) == sorted([str(a), str(b)])
    sql = (
        "SELECT product_id, deleted_at IS NULL AS live FROM promotion_products"
        " WHERE promotion_id = :p ORDER BY created_at, deleted_at NULLS LAST"
    )
    async with db_engine.connect() as conn:
        rows = (await conn.execute(text(sql), {"p": created["id"]})).all()
    history = sorted((str(r.product_id), r.live) for r in rows)
    assert history == sorted([(str(a), False), (str(a), True), (str(b), True)])
