"""Cash limits and blocks match a phone from any country in any spelling, and numbers stored
before ADR-038 d24 still match the hashes their orders and blocks carry."""

import random
import uuid
from typing import Any

import pytest
import pytest_asyncio
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.security import hash_phone
from app.main import app as main_app
from tests.catalog_seed import retire_seeded_catalog_values  # noqa: F401
from tests.integration.deep_support import assert_problem, client_for, create_user, csrf, mfa_admin
from tests.integration.ordering.checkout_support import (
    rows,
    shop_open,  # noqa: F401
)
from tests.integration.ordering.physical_support import (
    delivery_body,
    physical,
    pickup_body,
    post,
    seed_block,
    seed_cash_order,
    setting,
    signed_in_buyer,
)

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("configured_app", "shop_open")]

ADDRESSES = "/api/v1/me/addresses"
SEARCH = "/api/v1/admin/cash-blocks/search"


@pytest_asyncio.fixture(autouse=True)
async def _pickup_address(db_engine: AsyncEngine) -> Any:
    async with setting(db_engine, "pickup_address", "Workshop, Zahle"):
        yield


def _digits(count: int) -> str:
    return f"{random.SystemRandom().randrange(10**count):0{count}d}"


def french() -> tuple[str, list[str]]:
    """A fresh French mobile and three ways a customer might type it."""
    rest = _digits(7)
    spaced = f"+33 6 1{rest[0]} {rest[1:3]} {rest[3:5]} {rest[5:]}"
    return f"+3361{rest}", [spaced, f"0033 61{rest}", f"+33 061{rest}"]


def british() -> tuple[str, list[str]]:
    rest = _digits(6)
    e164 = f"+447400{rest}"
    return e164, [f"+44 7400 {rest}", f"+44 07400 {rest}", f"0044 7400 {rest}"]


def legacy_lebanese(prefix: str, length: int) -> tuple[str, list[str]]:
    """A Lebanese range the old parser took and libphonenumber calls invalid."""
    national = prefix + _digits(length - len(prefix))
    return f"+961{national}", [f"0{national}", f"+961 {national}", f"961{national}"]


async def _refused(client: TestClient, engine: AsyncEngine, user_id: uuid.UUID, phone: str) -> Any:
    before = await rows(engine, user_id)
    response = post(client, pickup_body(phone))
    assert (await rows(engine, user_id)).orders == before.orders
    return response


@pytest.mark.parametrize("make", [french, british], ids=["france", "uk"])
async def test_a_foreign_phone_is_one_open_order_in_any_spelling(
    make: Any, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    lamp = await physical(db_session)
    e164, spellings = make()
    with client_for(main_app) as client:
        first = await signed_in_buyer(client, db_session, lamp)
        placed = post(client, pickup_body(spellings[0]))
    assert placed.status_code == 201, placed.text
    stored = await db_session.execute(
        text("SELECT contact_phone_snapshot, contact_phone_hash FROM orders WHERE user_id = :u"),
        {"u": first},
    )
    assert stored.one() == (e164, hash_phone(e164))
    for spelling in [e164, *spellings[1:]]:
        with client_for(main_app) as other:
            buyer = await signed_in_buyer(other, db_session, lamp)
            refused = await _refused(other, db_engine, buyer, spelling)
        assert_problem(refused, 422, "CASH_NOT_AVAILABLE")


@pytest.mark.parametrize("make", [french, british], ids=["france", "uk"])
async def test_a_block_on_a_foreign_phone_refuses_cash_in_any_spelling(
    make: Any, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    lamp = await physical(db_session)
    e164, spellings = make()
    await seed_block(db_session, (await create_user(db_session)).id, e164)
    for spelling in spellings:
        with client_for(main_app) as client:
            buyer = await signed_in_buyer(client, db_session, lamp)
            refused = await _refused(client, db_engine, buyer, spelling)
        assert_problem(refused, 422, "CASH_NOT_AVAILABLE")


@pytest.mark.parametrize(
    ("prefix", "length"), [("78", 8), ("75", 8), ("89", 8), ("7", 7), ("8", 7)]
)
async def test_a_number_stored_before_any_country_still_matches_its_open_order_and_block(
    prefix: str, length: int, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    """Rows written by the old parser: the snapshot and hash are seeded as it stored them."""
    lamp = await physical(db_session)
    open_phone, open_spellings = legacy_lebanese(prefix, length)
    blocked_phone, blocked_spellings = legacy_lebanese(prefix, length)
    await seed_cash_order(db_session, (await create_user(db_session)).id, open_phone)
    await seed_block(db_session, (await create_user(db_session)).id, blocked_phone)
    for spelling in [*open_spellings, *blocked_spellings]:
        with client_for(main_app) as client:
            buyer = await signed_in_buyer(client, db_session, lamp)
            refused = await _refused(client, db_engine, buyer, spelling)
        assert_problem(refused, 422, "CASH_NOT_AVAILABLE")


async def test_a_lebanese_address_with_a_foreign_phone_delivers_cash_and_counts_once(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    lamp = await physical(db_session)
    e164, spellings = british()
    with client_for(main_app) as client:
        await signed_in_buyer(client, db_session, lamp)
        address = client.post(
            ADDRESSES,
            json={
                "label": "Home",
                "recipient_name": "Rita Customer",
                "phone": spellings[1],
                "governorate": "beirut",
                "city": "Beirut",
                "landmark_notes": "Blue door",
            },
            headers=csrf(client),
        )
        assert address.status_code == 201, address.text
        assert address.json()["phone"] == e164
        placed = post(client, delivery_body(uuid.UUID(address.json()["id"])))
    assert placed.status_code == 201, placed.text
    with client_for(main_app) as other:
        buyer = await signed_in_buyer(other, db_session, lamp)
        refused = await _refused(other, db_engine, buyer, spellings[2])
    assert_problem(refused, 422, "CASH_NOT_AVAILABLE")


async def test_a_foreign_address_is_still_refused(db_session: AsyncSession) -> None:
    """BR-071: only the phone went international, never the address."""
    with client_for(main_app) as client:
        await signed_in_buyer(client, db_session)
        response = client.post(
            ADDRESSES,
            json={
                "label": "Paris",
                "recipient_name": "Rita Customer",
                "phone": "+33 6 12 34 56 78",
                "governorate": "ile-de-france",
                "city": "Paris",
                "landmark_notes": "Blue door",
            },
            headers=csrf(client),
        )
    assert response.status_code == 422


@pytest.mark.parametrize("make", [french, british], ids=["france", "uk"])
async def test_the_admin_finds_a_foreign_block_by_any_spelling(
    make: Any, db_session: AsyncSession
) -> None:
    e164, spellings = make()
    buyer = await create_user(db_session)
    await seed_block(db_session, buyer.id, e164)
    with client_for(main_app) as client:
        await mfa_admin(client, db_session)
        found = [
            client.post(SEARCH, json={"phone": spelling}, headers=csrf(client))
            for spelling in [e164, *spellings]
        ]
    for response in found:
        assert response.status_code == 200, response.text
        assert [item["customer_id"] for item in response.json()["items"]] == [str(buyer.id)]


async def test_a_foreign_number_with_its_code_missing_is_refused_at_checkout(
    db_session: AsyncSession,
) -> None:
    """Without `+` or `00` a number is Lebanese, so a French national spelling fails."""
    lamp = await physical(db_session)
    with client_for(main_app) as client:
        await signed_in_buyer(client, db_session, lamp)
        response = post(client, pickup_body("06 12 34 56 78"))
    assert_problem(response, 422, "VALIDATION_ERROR")


async def test_extra_leading_zeros_are_a_validation_error_not_a_crash(
    db_session: AsyncSession,
) -> None:
    """Money review: `+961 00 3…` reached `hash_phone` non-canonical and returned 500."""
    lamp = await physical(db_session)
    with client_for(main_app) as client:
        await signed_in_buyer(client, db_session, lamp)
        checkout = post(client, pickup_body("+961 00 3 123 456"))
        address = client.post(
            ADDRESSES,
            json={
                "label": "Home",
                "recipient_name": "Rita Customer",
                "phone": "0003123456",
                "governorate": "beirut",
                "city": "Beirut",
                "landmark_notes": "Blue door",
            },
            headers=csrf(client),
        )
    with client_for(main_app) as admin:
        await mfa_admin(admin, db_session)
        search = admin.post(SEARCH, json={"phone": "0003123456"}, headers=csrf(admin))
    for response in (checkout, address, search):
        assert_problem(response, 422, "VALIDATION_ERROR")
