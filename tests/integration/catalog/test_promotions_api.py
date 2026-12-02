"""Seasonal promotions: the admin API (boundary, CSRF, validation, audit), the public list,
and the storefront's server-computed price (`price`, `list_price`, `promotion`)."""

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.catalog.domain.enums import ProductType
from app.catalog.domain.promotions import DiscountType, PromotionScope
from app.main import app as main_app
from app.platform.infrastructure.models import AuditLogModel
from tests.catalog_seed import retire_seeded_catalog_values  # noqa: F401
from tests.integration.catalog.promotion_support import (
    ADMIN_PROMOTIONS,
    PUBLIC_PROMOTIONS,
    no_promotions,  # noqa: F401
    promotion_body,
    seed_promotion,
)
from tests.integration.catalog.storefront_support import seed_product, seed_refs
from tests.integration.deep_support import (
    assert_problem,
    client_for,
    create_user,
    csrf,
    login,
    mfa_admin,
)

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("configured_app", "no_promotions")]

PRODUCTS = "/api/v1/products"


@pytest.fixture
def client() -> Iterator[TestClient]:
    with client_for(main_app) as c:
        yield c


def _create(client: TestClient, **over: Any) -> Any:
    return client.post(ADMIN_PROMOTIONS, json=promotion_body(**over), headers=csrf(client))


def _locs(response: Any) -> set[str]:
    return {e["loc"][-1] for e in response.json().get("errors", [])}


async def _product(db: AsyncSession, **over: Any) -> Any:
    return await seed_product(db, await seed_refs(db), **over)


def _listed(client: TestClient, slug_or_id: str, **params: Any) -> dict[str, Any]:
    items = client.get(PRODUCTS, params={"limit": 100} | params).json()["items"]
    [item] = [i for i in items if slug_or_id in (i["slug"], i["id"])]
    return dict(item)


# ------------------------------------------------------------------ admin API


async def test_create_list_read_and_switch_off(
    client: TestClient, db_session: AsyncSession
) -> None:
    admin, _, _ = await mfa_admin(client, db_session)
    admin_id = admin.id  # read before expire_all() below
    created = _create(client)
    assert created.status_code == 201, created.text
    body = created.json()
    assert (body["name"], body["badge_text"], body["status"], body["active"]) == (
        "Ramadan Sale",
        "Ramadan",
        "active",
        True,
    )
    assert (body["discount_type"], body["discount_value"], body["scope"]) == (
        "percentage",
        25,
        "all",
    )
    listed = client.get(ADMIN_PROMOTIONS).json()["items"]
    assert listed[0]["id"] == body["id"]  # newest first
    assert client.get(f"{ADMIN_PROMOTIONS}/{body['id']}").json()["name"] == "Ramadan Sale"

    off = client.patch(
        f"{ADMIN_PROMOTIONS}/{body['id']}", json={"active": False}, headers=csrf(client)
    )
    assert off.status_code == 200, off.text
    assert (off.json()["active"], off.json()["status"]) == (False, "inactive")
    assert client.get(PUBLIC_PROMOTIONS).json()["items"] == []

    db_session.expire_all()
    audit = list(
        await db_session.scalars(
            select(AuditLogModel)
            .where(AuditLogModel.entity_id == uuid.UUID(body["id"]))
            .order_by(AuditLogModel.created_at)
        )
    )
    assert [(a.action, a.actor_user_id) for a in audit] == [
        ("promotion.created", admin_id),
        ("promotion.updated", admin_id),
    ]
    assert audit[1].before_data is not None and audit[1].before_data["active"] is True
    assert audit[1].after_data is not None and audit[1].after_data["active"] is False


async def test_status_is_derived_scheduled_and_ended(
    client: TestClient, db_session: AsyncSession
) -> None:
    await mfa_admin(client, db_session)
    now = datetime.now(UTC)
    later = _create(
        client,
        starts_at=(now + timedelta(days=2)).isoformat(),
        ends_at=(now + timedelta(days=3)).isoformat(),
    ).json()
    assert later["status"] == "scheduled"
    ended = await seed_promotion(
        db_session, starts_at=now - timedelta(days=3), ends_at=now - timedelta(days=2)
    )
    mine = {later["id"], str(ended)}
    listed = client.get(ADMIN_PROMOTIONS).json()["items"]
    assert sorted(p["status"] for p in listed if p["id"] in mine) == ["ended", "scheduled"]


@pytest.mark.parametrize(
    ("over", "field"),
    [
        ({"discount_value": 91}, "discount_value"),  # BR-152: at most 90 %
        ({"discount_value": 100}, "discount_value"),
        ({"discount_value": 0}, "discount_value"),
        ({"discount_type": "fixed", "discount_value": 0}, "discount_value"),
        ({"discount_type": "fixed", "discount_value": 100_000_001}, "discount_value"),
        ({"ends_at": (datetime.now(UTC) - timedelta(days=2)).isoformat()}, "ends_at"),
        ({"scope": "selected"}, "product_ids"),
        ({"product_ids": [str(uuid.uuid4())]}, "product_ids"),
        ({"name": "   "}, "name"),
        ({"starts_at": "2026-12-01T10:00:00"}, "starts_at"),  # no offset
        ({"stacking": True}, "stacking"),  # unknown field
    ],
)
async def test_validation(
    client: TestClient, db_session: AsyncSession, over: dict[str, Any], field: str
) -> None:
    await mfa_admin(client, db_session)
    before = client.get(ADMIN_PROMOTIONS).json()["items"]
    response = _create(client, **over)
    assert_problem(response, 422, "VALIDATION_ERROR")
    assert field in _locs(response)
    assert client.get(ADMIN_PROMOTIONS).json()["items"] == before


async def test_selected_products_must_exist_and_not_be_deleted(
    client: TestClient, db_session: AsyncSession
) -> None:
    await mfa_admin(client, db_session)
    gone = await _product(db_session, deleted_at=datetime.now(UTC))
    response = _create(client, scope="selected", product_ids=[str(gone.id)])
    assert_problem(response, 422, "VALIDATION_ERROR")
    assert _locs(response) == {"product_ids"}


async def test_patch_validates_the_merged_promotion(
    client: TestClient, db_session: AsyncSession
) -> None:
    await mfa_admin(client, db_session)
    created = _create(client, discount_type="fixed", discount_value=500).json()
    # 500 is a fine fixed amount but not a percentage.
    response = client.patch(
        f"{ADMIN_PROMOTIONS}/{created['id']}",
        json={"discount_type": "percentage"},
        headers=csrf(client),
    )
    assert_problem(response, 422, "VALIDATION_ERROR")
    assert client.get(f"{ADMIN_PROMOTIONS}/{created['id']}").json()["discount_type"] == "fixed"


async def test_writes_need_csrf(client: TestClient, db_session: AsyncSession) -> None:
    await mfa_admin(client, db_session)
    assert_problem(client.post(ADMIN_PROMOTIONS, json=promotion_body()), 403, "CSRF_INVALID")
    promotion = await seed_promotion(db_session)
    patched = client.patch(f"{ADMIN_PROMOTIONS}/{promotion}", json={"active": False})
    assert_problem(patched, 403, "CSRF_INVALID")


async def test_admin_boundary(client: TestClient, db_session: AsyncSession) -> None:
    promotion = await seed_promotion(db_session)
    assert client.get(ADMIN_PROMOTIONS).status_code == 401
    customer = await create_user(db_session)
    login(client, customer.email)
    assert_problem(client.get(ADMIN_PROMOTIONS), 404)
    assert_problem(client.get(f"{ADMIN_PROMOTIONS}/{promotion}"), 404)
    assert_problem(_create(client), 404)


# ------------------------------------------------------------ public reads


async def test_public_list_shows_only_active_promotions(
    client: TestClient, db_session: AsyncSession
) -> None:
    now = datetime.now(UTC)
    active = await seed_promotion(db_session, name="Christmas Sale", badge_text="Xmas")
    await seed_promotion(db_session, name="Off", is_active=False)
    await seed_promotion(
        db_session,
        name="Future",
        starts_at=now + timedelta(days=1),
        ends_at=now + timedelta(days=2),
    )
    await seed_promotion(
        db_session,
        name="Past",
        starts_at=now - timedelta(days=3),
        ends_at=now - timedelta(days=1),
    )
    items = client.get(PUBLIC_PROMOTIONS).json()["items"]
    assert [(i["id"], i["name"], i["badge_text"]) for i in items] == [
        (str(active), "Christmas Sale", "Xmas")
    ]
    assert "product_ids" not in items[0]


async def test_storefront_price_is_the_promotional_price(
    client: TestClient, db_session: AsyncSession
) -> None:
    product = await _product(db_session, price_cents=2500)
    promotion = await seed_promotion(db_session, discount_value=20)
    item = _listed(client, product.slug)
    assert item["price"] == {"amount_cents": 2000, "currency": "USD"}
    assert item["list_price"] == {"amount_cents": 2500, "currency": "USD"}
    assert item["promotion"]["id"] == str(promotion)
    assert (item["promotion"]["discount_type"], item["promotion"]["discount_value"]) == (
        "percentage",
        20,
    )
    detail = client.get(f"{PRODUCTS}/{product.slug}").json()
    assert (detail["price"]["amount_cents"], detail["list_price"]["amount_cents"]) == (2000, 2500)
    assert detail["promotion"]["name"] == "Eid Sale"


async def test_fixed_discount(client: TestClient, db_session: AsyncSession) -> None:
    product = await _product(db_session, price_cents=2500)
    await seed_promotion(db_session, discount_type=DiscountType.FIXED, discount_value=500)
    assert _listed(client, product.slug)["price"]["amount_cents"] == 2000


@pytest.mark.parametrize("state", ["inactive", "future", "expired"])
async def test_promotion_outside_its_window_changes_nothing(
    client: TestClient, db_session: AsyncSession, state: str
) -> None:
    now = datetime.now(UTC)
    states: dict[str, dict[str, Any]] = {
        "inactive": {"is_active": False},
        "future": {"starts_at": now + timedelta(hours=1), "ends_at": now + timedelta(days=1)},
        "expired": {"starts_at": now - timedelta(days=2), "ends_at": now - timedelta(seconds=1)},
    }
    over = states[state]
    product = await _product(db_session, price_cents=2500)
    await seed_promotion(db_session, **over)
    item = _listed(client, product.slug)
    assert (item["price"], item["promotion"]) == (item["list_price"], None)


async def test_scopes(client: TestClient, db_session: AsyncSession) -> None:
    physical = await _product(db_session, price_cents=1000)
    stl = await _product(db_session, type=ProductType.STL, price_cents=1000)
    chosen = await _product(db_session, type=ProductType.STL, price_cents=1000)
    await seed_promotion(db_session, scope=PromotionScope.PHYSICAL, discount_value=10)
    selected = await seed_promotion(
        db_session, scope=PromotionScope.SELECTED, discount_value=30, products=[chosen.id]
    )
    assert _listed(client, physical.slug)["price"]["amount_cents"] == 900
    assert _listed(client, stl.slug)["promotion"] is None
    assert _listed(client, chosen.slug)["price"]["amount_cents"] == 700
    covered = client.get(PRODUCTS, params={"promotion_id": str(selected)}).json()["items"]
    assert [i["id"] for i in covered] == [str(chosen.id)]


async def test_a_product_removed_from_a_promotion_leaves_its_page(
    client: TestClient, db_session: AsyncSession
) -> None:
    kept, removed = await _product(db_session), await _product(db_session)
    await mfa_admin(client, db_session)
    ids = [str(kept.id), str(removed.id)]
    created = _create(client, scope="selected", product_ids=ids).json()
    patched = client.patch(
        f"{ADMIN_PROMOTIONS}/{created['id']}",
        json={"product_ids": [str(kept.id)]},
        headers=csrf(client),
    )
    assert patched.status_code == 200, patched.text
    covered = client.get(PRODUCTS, params={"promotion_id": created["id"]}).json()["items"]
    assert [i["id"] for i in covered] == [str(kept.id)]
    assert _listed(client, removed.slug)["promotion"] is None


async def test_no_stacking(client: TestClient, db_session: AsyncSession) -> None:
    product = await _product(db_session, price_cents=2500)
    await seed_promotion(db_session, name="Ten", discount_value=10)
    best = await seed_promotion(
        db_session, name="Five off", discount_type=DiscountType.FIXED, discount_value=500
    )
    item = _listed(client, product.slug)
    # $20.00 (only the $5 one), never $25 - 10% - $5 = $17.50.
    assert item["price"]["amount_cents"] == 2000
    assert item["promotion"]["id"] == str(best)


async def test_promotion_filter_lists_nothing_for_an_inactive_promotion(
    client: TestClient, db_session: AsyncSession
) -> None:
    await _product(db_session)
    off = await seed_promotion(db_session, is_active=False)
    assert client.get(PRODUCTS, params={"promotion_id": str(off)}).json()["items"] == []
    assert client.get(PRODUCTS, params={"promotion_id": str(uuid.uuid4())}).json() == {
        "items": [],
        "next_cursor": None,
    }


# ------------------------------------------------- CC-01: price filter and sort


def _walk(client: TestClient, page: int, **params: Any) -> list[dict[str, Any]]:
    """Every item, following cursors `page` at a time; a cursor never repeats or skips."""
    items: list[dict[str, Any]] = []
    cursor = None
    while True:
        query = {"limit": page, **params} | ({"cursor": cursor} if cursor else {})
        body = client.get(PRODUCTS, params=query).json()
        items.extend(body["items"])
        if (cursor := body["next_cursor"]) is None:
            return items


async def test_price_filters_match_the_promotional_price(
    client: TestClient, db_session: AsyncSession
) -> None:
    refs = await seed_refs(db_session)
    on_sale = await seed_product(db_session, refs, price_cents=2500)
    full = await seed_product(db_session, refs, price_cents=2100)
    await seed_promotion(
        db_session, scope=PromotionScope.SELECTED, discount_value=20, products=[on_sale.id]
    )

    def ids(**params: Any) -> set[str]:
        return {i["id"] for i in _walk(client, 100, category_id=str(refs.category.id), **params)}

    assert ids(price_max_cents=2000) == {str(on_sale.id)}
    assert ids(price_min_cents=2001) == {str(full.id)}
    assert ids(price_min_cents=2000, price_max_cents=2000) == {str(on_sale.id)}
    assert ids(price_min_cents=2500) == set()


async def test_price_filters_round_like_the_displayed_price(
    client: TestClient, db_session: AsyncSession
) -> None:
    refs = await seed_refs(db_session)
    product = await seed_product(db_session, refs, price_cents=999)
    await seed_promotion(
        db_session, scope=PromotionScope.SELECTED, discount_value=15, products=[product.id]
    )
    shown = _listed(client, product.slug)["price"]["amount_cents"]
    assert shown == 849  # 999 - round_half_up(149.85)
    for bound, found in ((849, [str(product.id)]), (848, [])):
        got = _walk(client, 100, category_id=str(refs.category.id), price_max_cents=bound)
        assert [i["id"] for i in got] == found


@pytest.mark.parametrize("sort", ["price", "-price"])
async def test_price_sort_pages_by_the_promotional_price(
    client: TestClient, db_session: AsyncSession, sort: str
) -> None:
    refs = await seed_refs(db_session)
    lists = [3000, 1000, 2500, 1500, 2000, 900, 2**62]
    rows = [await seed_product(db_session, refs, price_cents=p) for p in lists]
    # 50% off three of them: 3000 -> 1500 (ties a list price), 2500 -> 1250, 2**62 halves.
    chosen = [rows[0].id, rows[2].id, rows[6].id]
    await seed_promotion(
        db_session, scope=PromotionScope.SELECTED, discount_value=50, products=chosen
    )
    # A fixed discount that would reach 0 never applies (BR-152): 900 stays 900.
    await seed_promotion(
        db_session,
        scope=PromotionScope.SELECTED,
        discount_type=DiscountType.FIXED,
        discount_value=900,
        products=[rows[5].id],
    )
    walked = _walk(client, 2, category_id=str(refs.category.id), sort=sort)
    keys = [(i["price"]["amount_cents"], i["id"]) for i in walked]
    assert keys == sorted(keys, reverse=sort == "-price")
    assert len(keys) == len({i for _, i in keys}) == len(rows)
    prices = {i: p for p, i in keys}
    assert (prices[str(rows[5].id)], prices[str(rows[6].id)]) == (900, 2**61)


@pytest.mark.parametrize("sort", ["price", "-price"])
async def test_scope_promotions_price_filters_and_sorts_like_the_shown_price(
    client: TestClient, db_session: AsyncSession, sort: str
) -> None:
    refs = await seed_refs(db_session)
    phys_a = await seed_product(db_session, refs, price_cents=1000)
    phys_b = await seed_product(db_session, refs, price_cents=2000)
    stl_a = await seed_product(db_session, refs, type=ProductType.STL, price_cents=800)
    stl_b = await seed_product(db_session, refs, type=ProductType.STL, price_cents=750)
    await seed_promotion(db_session, name="All ten", scope=PromotionScope.ALL, discount_value=10)
    await seed_promotion(
        db_session, name="Physical thirty", scope=PromotionScope.PHYSICAL, discount_value=30
    )
    expected = {
        str(phys_a.id): 700,  # physical 30% beats all 10%
        str(phys_b.id): 1400,
        str(stl_a.id): 720,  # only all 10% covers STL
        str(stl_b.id): 675,
    }
    category = str(refs.category.id)
    walked = _walk(client, 1, category_id=category, sort=sort)
    shown = {i["id"]: i["price"]["amount_cents"] for i in walked}
    assert shown == expected
    keys = [(i["price"]["amount_cents"], i["id"]) for i in walked]
    assert keys == sorted(keys, reverse=sort == "-price")

    def ids(**params: Any) -> set[str]:
        return {i["id"] for i in _walk(client, 100, category_id=category, **params)}

    assert ids(price_max_cents=700) == {str(phys_a.id), str(stl_b.id)}
    assert ids(price_min_cents=720) == {str(stl_a.id), str(phys_b.id)}
    assert ids(price_min_cents=701, price_max_cents=719) == set()


async def test_an_inactive_promotion_leaves_price_filters_on_the_list_price(
    client: TestClient, db_session: AsyncSession
) -> None:
    refs = await seed_refs(db_session)
    product = await seed_product(db_session, refs, price_cents=2500)
    await seed_promotion(db_session, discount_value=20, is_active=False)
    listed = _walk(client, 100, category_id=str(refs.category.id), price_max_cents=2000)
    assert listed == []
    walked = _walk(client, 100, category_id=str(refs.category.id), price_min_cents=2500)
    assert [i["id"] for i in walked] == [str(product.id)]


# ----------------------------------------------- CC-02: wishlist promotional price


async def test_the_wishlist_shows_the_promotional_price(
    client: TestClient, db_session: AsyncSession
) -> None:
    product = await _product(db_session, price_cents=2500)
    plain = await _product(db_session, price_cents=1200)
    promotion = await seed_promotion(
        db_session, scope=PromotionScope.SELECTED, discount_value=20, products=[product.id]
    )
    user = await create_user(db_session, verified=True)
    login(client, user.email)
    for p in (product, plain):
        assert client.put(f"/api/v1/me/wishlist/{p.id}", headers=csrf(client)).status_code == 204
    items = {i["product_id"]: i for i in client.get("/api/v1/me/wishlist").json()["items"]}

    sale, full = items[str(product.id)], items[str(plain.id)]
    assert (sale["price_cents"], sale["list_price_cents"]) == (2000, 2500)
    assert sale["promotion"]["id"] == str(promotion)
    assert sale["price_cents"] == _listed(client, product.slug)["price"]["amount_cents"]
    assert (full["price_cents"], full["list_price_cents"], full["promotion"]) == (1200, 1200, None)
