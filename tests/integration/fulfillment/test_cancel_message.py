"""ADR-043 R1 over HTTP: the reason an administrator types on a cancel reaches the customer
(order page, notification, email); the internal note stays in the admin-only history."""

import json
import uuid
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.main import app as main_app
from tests.catalog_seed import retire_seeded_catalog_values  # noqa: F401
from tests.integration.deep_support import (
    assert_problem,
    client_for,
    create_user,
    csrf,
    login,
    mfa_admin,
)
from tests.integration.fulfillment.cancel_support import cancel_audits, cancel_history
from tests.integration.fulfillment.order_support import (
    ORDERS,
    emails,
    move,
    seed_physical_order,
    states,
)

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("configured_app")]

TOLD = "The colour you chose is discontinued."
SECRET = "Customer was rude on the phone"


async def _notice(engine: AsyncEngine, order_id: uuid.UUID) -> dict[str, Any]:
    async with engine.connect() as conn:
        payload = await conn.scalar(
            text(
                "SELECT payload FROM notifications WHERE payload->>'order_id' = CAST(:o AS text)"
                " AND payload->>'event' = 'order.cancelled'"
            ),
            {"o": str(order_id)},
        )
    assert payload is not None
    found: dict[str, Any] = payload
    return found


async def _messages(engine: AsyncEngine, order_id: uuid.UUID) -> dict[uuid.UUID, str | None]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text("SELECT id, cancel_message FROM order_items WHERE order_id = :o"),
            {"o": order_id},
        )
        return {row.id: row.cancel_message for row in rows}


def _customer_view(email: str, order_id: uuid.UUID) -> tuple[dict[str, Any], str]:
    with client_for(main_app) as client:
        login(client, email)
        response = client.get(f"/api/v1/me/orders/{order_id}")
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body, response.text


async def test_the_order_cancel_reason_is_the_customers_and_the_note_stays_internal(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    buyer = await create_user(db_session)
    order = await seed_physical_order(
        db_session,
        user_id=buyer.id,
        email=buyer.email,
        payment_method="online",
        payment_status="paid",
        line_states=["pending", "in_production"],
    )
    with client_for(main_app) as client:
        admin, _, _ = await mfa_admin(client, db_session)
        response = client.post(
            f"{ORDERS}/{order.order_id}/cancel",
            json={"reason": f"  {TOLD}  ", "internal_note": SECRET},
            headers=csrf(client),
        )
    assert response.status_code == 200, response.text
    admin_lines = response.json()["lines"]
    assert {line["cancel_message"] for line in admin_lines} == {TOLD}
    assert await _messages(db_engine, order.order_id) == dict.fromkeys(order.line_ids, TOLD)
    history = await cancel_history(db_engine, order.order_id)
    assert {(row[0], row[2], row[3]) for row in history} == {
        (line, admin.id, SECRET) for line in order.line_ids
    }
    [audit] = await cancel_audits(db_engine, order.order_id)
    assert (audit.after_data["has_note"], audit.after_data["has_message"]) == (True, True)
    assert SECRET not in json.dumps(audit.after_data) and TOLD not in json.dumps(audit.after_data)

    body, raw = _customer_view(buyer.email, order.order_id)
    assert [line["cancel_message"] for line in body["lines"]] == [TOLD, TOLD]
    assert SECRET not in raw
    notice = await _notice(db_engine, order.order_id)
    assert notice["message"] == TOLD
    assert SECRET not in json.dumps(notice)
    [cancel_mail] = [
        p for t, p in await emails(db_engine, order.order_id) if t == "order_cancelled"
    ]
    assert cancel_mail["message"] == TOLD
    assert SECRET not in json.dumps(cancel_mail)


async def test_the_order_cancel_still_requires_the_customer_reason(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await seed_physical_order(
        db_session, payment_method="cash", payment_status=None, line_states=["pending"]
    )
    with client_for(main_app) as client:
        await mfa_admin(client, db_session)
        missing = client.post(
            f"{ORDERS}/{order.order_id}/cancel",
            json={"internal_note": SECRET},
            headers=csrf(client),
        )
        blank = client.post(
            f"{ORDERS}/{order.order_id}/cancel",
            json={"reason": " \n  ", "internal_note": SECRET},
            headers=csrf(client),
        )
        too_long = client.post(
            f"{ORDERS}/{order.order_id}/cancel",
            json={"reason": TOLD, "internal_note": "x" * 501},
            headers=csrf(client),
        )
    assert_problem(missing, 422, "VALIDATION_ERROR")
    assert_problem(blank, 422, "VALIDATION_ERROR")
    assert_problem(too_long, 422, "VALIDATION_ERROR")
    assert (await states(db_engine, order.order_id))[1] == ["pending"]


async def test_a_line_cancel_carries_the_reason_to_the_customer_and_the_note_to_history(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    buyer = await create_user(db_session)
    order = await seed_physical_order(
        db_session,
        user_id=buyer.id,
        email=buyer.email,
        payment_method="cash",
        payment_status=None,
        line_states=["pending", "pending"],
    )
    with client_for(main_app) as client:
        admin, _, _ = await mfa_admin(client, db_session)
        response = move(client, order, "cancelled", line=0, reason=TOLD, internal_note=SECRET)
    assert response.status_code == 200, response.text
    first, second = order.line_ids
    assert await _messages(db_engine, order.order_id) == {first: TOLD, second: None}
    assert await cancel_history(db_engine, order.order_id) == {(first, "pending", admin.id, SECRET)}
    body, raw = _customer_view(buyer.email, order.order_id)
    by_id = {line["id"]: line["cancel_message"] for line in body["lines"]}
    assert by_id == {str(first): TOLD, str(second): None}
    assert SECRET not in raw
    notice = await _notice(db_engine, order.order_id)
    assert (notice["message"], notice["order_cancelled"]) == (TOLD, False)


async def test_a_line_cancel_without_a_reason_tells_the_customer_nothing(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await seed_physical_order(
        db_session, payment_method="cash", payment_status=None, line_states=["pending"]
    )
    with client_for(main_app) as client:
        await mfa_admin(client, db_session)
        response = move(client, order, "cancelled", internal_note=SECRET)
    assert response.status_code == 200, response.text
    assert await _messages(db_engine, order.order_id) == {order.line_ids[0]: None}
    assert (await _notice(db_engine, order.order_id))["message"] is None


async def test_an_internal_note_is_refused_on_any_other_transition(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await seed_physical_order(
        db_session, payment_method="cash", payment_status=None, line_states=["pending"]
    )
    with client_for(main_app) as client:
        await mfa_admin(client, db_session)
        refused = move(client, order, "in_production", internal_note=SECRET)
        moved = move(client, order, "in_production", reason="Printer 2")
    assert_problem(refused, 422, "VALIDATION_ERROR")
    assert moved.status_code == 200, moved.text
    assert await _messages(db_engine, order.order_id) == {order.line_ids[0]: None}


async def test_the_database_keeps_a_cancel_message_on_cancelled_lines_only(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    """`ck_order_items_cancel_message_state`: a live line, or an empty message, is refused."""
    order = await seed_physical_order(
        db_session, payment_method="cash", payment_status=None, line_states=["pending"]
    )
    live = order.line_ids[0]
    cancelled = (
        await seed_physical_order(
            db_session, payment_method="cash", payment_status=None, line_states=["cancelled"]
        )
    ).line_ids[0]
    for line, message in ((live, "told"), (cancelled, ""), (cancelled, "x" * 501)):
        with pytest.raises(IntegrityError, match="ck_order_items_cancel_message_state"):
            async with db_engine.begin() as conn:
                await conn.execute(
                    text("UPDATE order_items SET cancel_message = :m WHERE id = :i"),
                    {"m": message, "i": line},
                )
    async with db_engine.begin() as conn:
        await conn.execute(
            text("UPDATE order_items SET cancel_message = :m WHERE id = :i"),
            {"m": "x" * 500, "i": cancelled},
        )
