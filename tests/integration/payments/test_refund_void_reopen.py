"""NV-01 (ADR-042 d25) over HTTP: a pending refund's void reopens the lines it closed, back
to their state before `refunded`, with order and payment recomputed in the same transaction."""

import uuid
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.main import app as main_app
from app.ordering.public import stl_owned
from tests.integration.deep_support import assert_problem, client_for, mfa_admin
from tests.integration.fulfillment.order_support import seed_physical_order
from tests.integration.payments.refund_support import (
    REFUNDS,
    act,
    audit_rows,
    cancel_notices,
    chargeback,
    create,
    line_state,
    ok,
    paid_cash,
    paid_online,
    payment_of,
    queue_ids,
    refund_rows,
    statuses,
)

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("configured_app")]
VOID = {"reason": "Recorded by mistake."}


async def _admin(client: TestClient, db: AsyncSession) -> uuid.UUID:
    return (await mfa_admin(client, db))[0].id


async def _history(engine: AsyncEngine, line_id: uuid.UUID) -> list[tuple[str, str, str]]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT from_status, to_status, reason FROM order_status_history"
                " WHERE order_item_id = :i AND to_status <> from_status"
                " AND 'refunded' IN (from_status, to_status) ORDER BY created_at, id"
            ),
            {"i": line_id},
        )
        return [(r.from_status, r.to_status, r.reason) for r in rows]


async def _balance(client: TestClient, order_id: uuid.UUID) -> dict[str, Any]:
    body: dict[str, Any] = ok(client.get(f"/api/v1/admin/orders/{order_id}"))["refund_balance"]
    return body


async def test_the_real_run_a_reissued_twin_is_voided_and_the_line_reopens(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    """Order B3D-WQMG40BW: $5 settled, $31 failed then reissued, the twin voided."""
    order = await paid_online(db_session, stl=None, physical=("delivered",))
    line = order.physical[0]
    with client_for(main_app) as client:
        admin = await _admin(client, db_session)
        first = ok(create(client, order.order_id, [(line, 200)]), 201)["id"]
        ok(act(client, first, "settle", {}))
        rest = ok(create(client, order.order_id, [(line, 800)]), 201)["id"]
        assert await line_state(db_engine, line) == "refunded"
        ok(act(client, rest, "fail", {"reason": "Bounced."}))
        twin = ok(act(client, rest, "reissue"), 201)["id"]
        assert await statuses(db_engine, order.order_id) == ("refunded", "refunded")
        voided = ok(act(client, twin, "void", VOID))
        assert voided["status"] == "voided" and twin not in queue_ids(client, order.order_id)
        assert rest not in queue_ids(client, order.order_id)  # reissued: nothing owed
        balance = await _balance(client, order.order_id)
    assert await line_state(db_engine, line) == "delivered"
    assert await statuses(db_engine, order.order_id) == ("partially_refunded", "partially_refunded")
    assert balance["payment_cents"] == 800
    assert await _history(db_engine, line) == [
        ("delivered", "refunded", "refund"),
        ("refunded", "delivered", "refund_voided"),
    ]
    (audit,) = await audit_rows(db_engine, "refund.voided", twin)
    assert audit.actor_user_id == admin
    assert audit.after_data["lines_reopened"] == [str(line)]
    assert await cancel_notices(db_engine, twin) == (1, 1)


async def test_void_then_a_new_refund_closes_the_line_again(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await paid_online(db_session, stl=None)
    line = order.physical[0]
    with client_for(main_app) as client:
        await _admin(client, db_session)
        whole = ok(create(client, order.order_id, [(line, 1000)]), 201)["id"]
        ok(act(client, whole, "void", VOID))
        assert await line_state(db_engine, line) == "delivered"
        assert await statuses(db_engine, order.order_id) == ("completed", "paid")
        over = create(client, order.order_id, [(line, 1001)])
        assert_problem(over, 422, "REFUND_EXCEEDS_AVAILABLE")
        again = ok(create(client, order.order_id, [(line, 1000)]), 201)["id"]
        assert await line_state(db_engine, line) == "refunded"
        ok(act(client, again, "settle", {}))
        late = act(client, whole, "void", {"reason": "A repeat."})
    assert ok(late)["void_reason"] == VOID["reason"]  # the first void stands, nothing moves
    assert await line_state(db_engine, line) == "refunded"
    assert await statuses(db_engine, order.order_id) == ("refunded", "refunded")
    assert [h[1] for h in await _history(db_engine, line)] == ["refunded", "delivered", "refunded"]


async def test_a_repeated_void_reopens_once(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await paid_online(db_session, stl=None)
    line = order.physical[0]
    with client_for(main_app) as client:
        await _admin(client, db_session)
        whole = ok(create(client, order.order_id, [(line, 1000)]), 201)["id"]
        ok(act(client, whole, "void", VOID))
        ok(act(client, whole, "void", {"reason": "Again."}))
    assert len(await _history(db_engine, line)) == 2
    assert len(await audit_rows(db_engine, "refund.voided", whole)) == 1
    assert await cancel_notices(db_engine, whole) == (1, 1)


@pytest.mark.parametrize(
    ("state", "fulfillment"),
    [("delivered", "delivery"), ("returned", "delivery"), ("picked_up", "pickup")],
)
async def test_a_physical_line_goes_back_to_the_state_it_was_refunded_from(
    state: str, fulfillment: str, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await paid_online(db_session, stl=None, physical=(state,), fulfillment=fulfillment)
    line = order.physical[0]
    with client_for(main_app) as client:
        await _admin(client, db_session)
        whole = ok(create(client, order.order_id, [(line, 1000)]), 201)["id"]
        ok(act(client, whole, "void", VOID))
    assert await line_state(db_engine, line) == state
    expected = "in_progress" if state == "returned" else "completed"
    assert await statuses(db_engine, order.order_id) == (expected, "paid")


async def test_partial_refunds_on_one_line_reopen_it_by_the_voided_share_only(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await paid_online(db_session, stl=None, physical=("delivered", "delivered"))
    a, b = order.physical
    with client_for(main_app) as client:
        await _admin(client, db_session)
        six = ok(create(client, order.order_id, [(a, 600)]), 201)["id"]
        four = ok(create(client, order.order_id, [(a, 400), (b, 250)]), 201)["id"]
        assert await line_state(db_engine, a) == "refunded"
        ok(act(client, four, "void", VOID))
        assert await line_state(db_engine, a) == "delivered"
        assert await line_state(db_engine, b) == "delivered"
        assert_problem(create(client, order.order_id, [(a, 401)]), 422, "REFUND_EXCEEDS_AVAILABLE")
        ok(act(client, six, "void", VOID))  # the line is open: an ordinary void
        assert await line_state(db_engine, a) == "delivered"
        ok(create(client, order.order_id, [(a, 1000), (b, 1000)]), 201)
    assert await statuses(db_engine, order.order_id) == ("refunded", "refunded")


async def test_a_mixed_order_reopens_its_stl_line_back_into_the_queue(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await paid_online(db_session)  # one delivered physical line + an awaiting STL
    assert order.stl is not None
    product = await db_session.scalar(
        text("SELECT product_id FROM order_items WHERE id = :i"), {"i": order.stl}
    )
    with client_for(main_app) as client:
        await _admin(client, db_session)
        goodwill = ok(create(client, order.order_id, [(order.physical[0], 300)]), 201)["id"]
        ok(act(client, goodwill, "settle", {}))
        stl = ok(create(client, order.order_id, [(order.stl, 500)]), 201)["id"]
        assert await line_state(db_engine, order.stl) == "refunded"
        await db_session.rollback()
        assert not await stl_owned(db_session, user_id=order.user_id, product_id=product)
        ok(act(client, stl, "void", VOID))
        queue = ok(client.get("/api/v1/admin/stl-deliveries", params={"product_id": str(product)}))
    assert await line_state(db_engine, order.stl) == "awaiting_delivery"
    assert [row["item_id"] for row in queue["items"]] == [str(order.stl)]
    await db_session.rollback()
    assert await stl_owned(db_session, user_id=order.user_id, product_id=product)
    assert await line_state(db_engine, order.physical[0]) == "delivered"
    assert await statuses(db_engine, order.order_id) == ("partially_refunded", "partially_refunded")


async def test_a_refund_over_every_line_of_a_mixed_order_reopens_them_all(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await paid_online(db_session, stl="delivered")
    assert order.stl is not None
    line = order.physical[0]
    with client_for(main_app) as client:
        await _admin(client, db_session)
        everything = ok(create(client, order.order_id, [(line, 1000), (order.stl, 500)]), 201)
        assert await statuses(db_engine, order.order_id) == ("refunded", "refunded")
        ok(act(client, everything["id"], "void", VOID))
    assert await line_state(db_engine, line) == "delivered"
    assert await line_state(db_engine, order.stl) == "delivered"
    assert await statuses(db_engine, order.order_id) == ("completed", "paid")
    (audit,) = await audit_rows(db_engine, "refund.voided", everything["id"])
    assert sorted(audit.after_data["lines_reopened"]) == sorted([str(line), str(order.stl)])


async def test_an_stl_bought_again_since_its_refund_refuses_the_void(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    first = await paid_online(db_session, stl="awaiting_delivery", physical=())
    assert first.stl is not None
    with client_for(main_app) as client:
        await _admin(client, db_session)
        whole = ok(create(client, first.order_id, [(first.stl, 500)]), 201)["id"]
        # BR-069: the refunded buyer bought the same file again on a new order.
        again = await seed_physical_order(
            db_session,
            payment_method="online",
            payment_status="paid",
            line_states=(),
            stl_line="awaiting_delivery",
            user_id=first.user_id,
        )
        await db_session.execute(
            text(
                "UPDATE order_items SET product_id = (SELECT product_id FROM order_items"
                " WHERE id = :old) WHERE order_id = :o AND product_type = 'stl'"
            ),
            {"old": first.stl, "o": again.order_id},
        )
        await db_session.commit()
        refused = act(client, whole, "void", VOID)
        assert whole in queue_ids(client, first.order_id)  # still owed, untouched
    assert_problem(refused, 409, "INVALID_STATE_TRANSITION")
    assert refused.json()["reason"] == "stl_owned_again"
    assert await line_state(db_engine, first.stl) == "refunded"
    assert [r.status for r in await refund_rows(db_engine, first.order_id)] == ["pending"]
    assert await cancel_notices(db_engine, whole) == (0, 0)
    assert await audit_rows(db_engine, "refund.voided", whole) == []


async def test_an_owed_refund_on_a_refunded_line_is_reissued_and_then_voided(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await paid_online(db_session, stl=None)
    line = order.physical[0]
    with client_for(main_app) as client:
        await _admin(client, db_session)
        whole = ok(create(client, order.order_id, [(line, 1000)]), 201)["id"]
        ok(act(client, whole, "fail", {"reason": "Bounced."}))
        refused = act(client, whole, "void", VOID)
        assert_problem(refused, 409, "INVALID_STATE_TRANSITION")
        assert refused.json()["reason"] == "line_already_refunded"
        twin = ok(act(client, whole, "reissue"), 201)["id"]
        ok(act(client, twin, "void", VOID))
    assert await line_state(db_engine, line) == "delivered"
    assert await statuses(db_engine, order.order_id) == ("completed", "paid")


async def test_a_refund_on_a_cancelled_line_is_still_never_voided(
    db_session: AsyncSession,
) -> None:
    order = await paid_online(db_session, stl=None)
    line = order.physical[0]
    with client_for(main_app) as client:
        await _admin(client, db_session)
        refund = ok(create(client, order.order_id, [(line, 400)]), 201)["id"]
        await db_session.execute(
            text("UPDATE order_items SET fulfillment_status = 'cancelled' WHERE id = :i"),
            {"i": line},
        )
        await db_session.commit()
        refused = act(client, refund, "void", VOID)
    assert refused.json()["reason"] == "line_already_cancelled"


async def test_a_chargebacks_remainder_void_reopens_by_the_remainder_only(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await paid_online(db_session, stl=None)
    line = order.physical[0]
    payment = await payment_of(db_engine, order.order_id)
    with client_for(main_app) as client:
        await _admin(client, db_session)
        ok(create(client, order.order_id, [(line, 1000)]), 201)
        ok(chargeback(client, order.order_id, payment, 600), 201)
        (remainder,) = [
            r for r in await refund_rows(db_engine, order.order_id) if r.status == "pending"
        ]
        ok(act(client, remainder.id, "void", VOID))
        balance = await _balance(client, order.order_id)
        assert_problem(
            create(client, order.order_id, [(line, 401)]), 422, "REFUND_EXCEEDS_AVAILABLE"
        )
        ok(create(client, order.order_id, [(line, 400)]), 201)
    assert balance["payment_cents"] == 400
    assert await line_state(db_engine, line) == "refunded"
    assert await statuses(db_engine, order.order_id) == ("refunded", "refunded")


async def test_a_cash_order_line_reopens_and_the_payment_reads_paid(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await paid_cash(db_session, lines=("delivered", "delivered"))
    a, b = order.physical
    with client_for(main_app) as client:
        await _admin(client, db_session)
        whole = ok(create(client, order.order_id, [(a, 1000), (b, 1000)]), 201)["id"]
        assert await statuses(db_engine, order.order_id) == ("refunded", "refunded")
        ok(act(client, whole, "void", VOID))
        assert not ok(client.get(f"{REFUNDS}/{whole}"))["owed"]
    assert (await line_state(db_engine, a), await line_state(db_engine, b)) == (
        "delivered",
        "delivered",
    )
    assert await statuses(db_engine, order.order_id) == ("completed", "paid")


async def test_the_reopen_uses_the_lines_latest_refund_not_its_first(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await paid_online(db_session, stl="awaiting_delivery", physical=())
    assert order.stl is not None
    with client_for(main_app) as client:
        admin = await _admin(client, db_session)
        first = ok(create(client, order.order_id, [(order.stl, 500)]), 201)["id"]
        ok(act(client, first, "void", VOID))
        assert await line_state(db_engine, order.stl) == "awaiting_delivery"
        # The administrator emails the file (VS-023b's writer stands in).
        await db_session.execute(
            text(
                "UPDATE order_items SET fulfillment_status = 'delivered', fulfilled_at = now(),"
                " delivered_by = :a WHERE id = :i"
            ),
            {"a": admin, "i": order.stl},
        )
        await db_session.commit()
        second = ok(create(client, order.order_id, [(order.stl, 500)]), 201)["id"]
        ok(act(client, second, "void", VOID))
    assert await line_state(db_engine, order.stl) == "delivered"
    assert [h[0] for h in await _history(db_engine, order.stl)] == [
        "awaiting_delivery",
        "refunded",
        "delivered",
        "refunded",
    ]


async def _before(engine: AsyncEngine, line_id: uuid.UUID) -> str | None:
    async with engine.connect() as conn:
        found = await conn.scalar(
            text("SELECT status_before_refund::text FROM order_items WHERE id = :i"),
            {"i": line_id},
        )
    return None if found is None else str(found)


async def test_the_line_keeps_the_state_it_was_refunded_from_until_it_reopens(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await paid_online(db_session, stl=None, physical=("returned",))
    line = order.physical[0]
    with client_for(main_app) as client:
        await _admin(client, db_session)
        part = ok(create(client, order.order_id, [(line, 300)]), 201)["id"]
        assert await _before(db_engine, line) is None  # a partial leaves the line open
        rest = ok(create(client, order.order_id, [(line, 700)]), 201)["id"]
        assert await _before(db_engine, line) == "returned"
        ok(act(client, part, "void", VOID))
    assert await line_state(db_engine, line) == "returned"
    assert await _before(db_engine, line) is None
    assert rest != part


async def test_a_chargeback_that_closes_a_line_records_its_state_too(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await paid_online(db_session, stl=None, physical=("picked_up",), fulfillment="pickup")
    line = order.physical[0]
    payment = await payment_of(db_engine, order.order_id)
    with client_for(main_app) as client:
        await _admin(client, db_session)
        ok(create(client, order.order_id, [(line, 1000)]), 201)
        ok(chargeback(client, order.order_id, payment, 600), 201)
        (rest,) = [r for r in await refund_rows(db_engine, order.order_id) if r.status == "pending"]
        assert await _before(db_engine, line) == "picked_up"
        ok(act(client, rest.id, "void", VOID))
    assert await line_state(db_engine, line) == "picked_up"


async def test_the_reopen_never_trusts_history_timestamps(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    """The timing case: a transaction that began earlier writes the later history row, so
    `created_at` (its start time) sorts it first. The stored state is used, not the rows."""
    order = await paid_online(db_session, stl="awaiting_delivery", physical=())
    assert order.stl is not None
    with client_for(main_app) as client:
        admin = await _admin(client, db_session)
        first = ok(create(client, order.order_id, [(order.stl, 500)]), 201)["id"]
        ok(act(client, first, "void", VOID))
        await db_session.execute(
            text(
                "UPDATE order_items SET fulfillment_status = 'delivered', fulfilled_at = now(),"
                " delivered_by = :a WHERE id = :i"
            ),
            {"a": admin, "i": order.stl},
        )
        await db_session.commit()
        second = ok(create(client, order.order_id, [(order.stl, 500)]), 201)["id"]
        await db_session.execute(
            text(
                "UPDATE order_status_history SET created_at = created_at - interval '1 day'"
                " WHERE order_item_id = :i AND from_status = 'delivered'"
                " AND to_status = 'refunded'"
            ),
            {"i": order.stl},
        )
        await db_session.commit()
        ok(act(client, second, "void", VOID))
    assert await line_state(db_engine, order.stl) == "delivered"  # never back in the queue
