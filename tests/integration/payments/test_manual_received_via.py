"""ADR-049 d15 over HTTP: a `manual` confirm says how the money arrived (Whish, OMT, a bank
transfer, or another named method), the transaction code or link stays optional, and the
note is optional. The exact-amount rule and the audit row are unchanged."""

import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.main import app as main_app
from app.payments.infrastructure.providers.manual import ManualPaymentProvider
from tests.catalog_seed import retire_seeded_catalog_values  # noqa: F401
from tests.integration.deep_support import assert_problem, client_for, csrf, mfa_admin
from tests.integration.ordering.checkout_support import new_key, shop_open  # noqa: F401
from tests.integration.payments.recovery_support import (
    YEARS_AHEAD,
    drop_alert_emails,  # noqa: F401
    one,
    seed_attempt,
    seed_order,
)

pytestmark = [
    pytest.mark.integration,
    pytest.mark.usefixtures("configured_app", "shop_open", "drop_alert_emails"),
]

AT = datetime(2031 + YEARS_AHEAD, 3, 1, tzinfo=UTC)
STATE = """
    SELECT status, provider_payment_id, received_via, received_via_other
    FROM payments WHERE id = :p
"""
AUDIT = """
    SELECT actor_user_id, created_at, after_data FROM audit_logs
    WHERE entity_id = :p AND action = 'payment.manual_confirmation' ORDER BY created_at
"""


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    with client_for(main_app) as c:
        monkeypatch.setattr(
            main_app.state, "payment_providers", {"manual": ManualPaymentProvider()}
        )
        yield c


def _confirm(client: TestClient, payment_id: Any, **body: Any) -> httpx.Response:
    response: httpx.Response = client.post(
        f"/api/v1/admin/payments/{payment_id}/confirm",
        json={"verified_amount_cents": 1000} | body,
        headers=csrf(client),
    )
    return response


async def _attempt(db: AsyncSession, provider: str = "manual") -> uuid.UUID:
    order = await seed_order(db, placed_at=AT)
    return await seed_attempt(db, order, initiated_at=AT, provider=provider)


async def _audits(engine: AsyncEngine, payment_id: uuid.UUID) -> list[Any]:
    async with engine.connect() as conn:
        return list(await conn.execute(text(AUDIT), {"p": payment_id}))


async def test_the_method_is_stored_shown_and_audited_without_a_note(
    client: TestClient, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    payment_id = await _attempt(db_session)
    admin, _, _ = await mfa_admin(client, db_session)
    link = f"https://whish.money/t/{uuid.uuid4().hex[:8]}"
    confirmed = _confirm(client, payment_id, received_via="whish", provider_reference=link)
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["outcome"] == "apply_paid"
    summary = confirmed.json()["payment"]
    assert (summary["received_via"], summary["received_via_other"]) == ("whish", None)
    state = await one(db_engine, STATE, p=payment_id)
    assert tuple(state) == ("paid", link, "whish", None)
    detail = client.get(f"/api/v1/admin/payments/{payment_id}").json()["payment"]
    assert (detail["received_via"], detail["provider_payment_id"]) == ("whish", link)
    [audit] = await _audits(db_engine, payment_id)
    assert audit.actor_user_id == admin.id and audit.created_at is not None
    data = audit.after_data
    assert (data["typed_amount_cents"], data["received_via"], data["reason"]) == (
        1000,
        "whish",
        None,
    )
    assert data["provider_reference"] == link


async def test_other_needs_its_name_and_only_other_takes_one(
    client: TestClient, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    payment_id = await _attempt(db_session)
    await mfa_admin(client, db_session)
    for body in (
        {"received_via": "other"},
        {"received_via": "other", "received_via_other": ""},
        {"received_via": "other", "received_via_other": "   "},
        {"received_via": "omt", "received_via_other": "Western Union"},
        {"received_via": "other", "received_via_other": "x" * 101},
        {"received_via": "paypal"},
    ):
        assert_problem(_confirm(client, payment_id, **body), 422, "VALIDATION_ERROR")
    assert (await one(db_engine, STATE, p=payment_id)).status == "pending"
    named = _confirm(
        client, payment_id, received_via="other", received_via_other="  Western Union ", reason="ok"
    )
    assert named.status_code == 200, named.text
    state = await one(db_engine, STATE, p=payment_id)
    assert tuple(state) == ("paid", None, "other", "Western Union")
    [audit] = await _audits(db_engine, payment_id)
    assert audit.after_data["received_via_other"] == "Western Union"
    assert audit.after_data["reason"] == "ok"


async def test_a_manual_confirm_without_a_method_is_refused_unwritten(
    client: TestClient, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    payment_id = await _attempt(db_session)
    await mfa_admin(client, db_session)
    refused = _confirm(client, payment_id, reason="customer paid")
    assert_problem(refused, 422, "RECEIVED_VIA_REQUIRED")
    assert tuple(await one(db_engine, STATE, p=payment_id)) == ("pending", None, None, None)
    assert await _audits(db_engine, payment_id) == []


async def test_the_exact_amount_rule_is_unchanged(
    client: TestClient, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    payment_id = await _attempt(db_session)
    await mfa_admin(client, db_session)
    short = _confirm(client, payment_id, verified_amount_cents=999, received_via="omt")
    assert_problem(short, 422, "PAYMENT_AMOUNT_MISMATCH")
    assert tuple(await one(db_engine, STATE, p=payment_id)) == ("pending", None, None, None)


async def test_another_provider_refuses_a_method_and_still_needs_a_reason(
    client: TestClient, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    payment_id = await _attempt(db_session, provider="mock")
    await mfa_admin(client, db_session)
    reference = f"PROV-{uuid.uuid4().hex[:8]}"
    note = "dashboard shows it paid"
    refused = _confirm(
        client, payment_id, provider_reference=reference, received_via="whish", reason=note
    )
    assert_problem(refused, 422, "RECEIVED_VIA_NOT_ALLOWED")
    for short in ({}, {"reason": "   seen    "}):
        unexplained = _confirm(client, payment_id, provider_reference=reference, **short)
        assert_problem(unexplained, 422, "CONFIRM_REASON_REQUIRED")
    assert (await one(db_engine, STATE, p=payment_id)).status == "pending"
    paid = _confirm(client, payment_id, provider_reference=reference, reason=note)
    assert paid.status_code == 200, paid.text
    assert tuple(await one(db_engine, STATE, p=payment_id)) == ("paid", reference, None, None)


async def test_a_repeat_confirm_never_changes_the_recorded_method(
    client: TestClient, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    payment_id = await _attempt(db_session)
    await mfa_admin(client, db_session)
    assert _confirm(client, payment_id, received_via="bank_transfer").status_code == 200
    again = _confirm(client, payment_id, received_via="other", received_via_other="Cash")
    assert (again.status_code, again.json()["outcome"]) == (200, "noop"), again.text
    state = await one(db_engine, STATE, p=payment_id)
    assert (state.received_via, state.received_via_other) == ("bank_transfer", None)


async def test_money_that_arrives_after_the_hold_keeps_its_method_on_the_late_capture(
    client: TestClient, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    """ADR-049 d10, d15: a confirm on an expired attempt is a late capture; it records how."""
    order = await seed_order(db_session, placed_at=AT)
    payment_id = await seed_attempt(
        db_session, order, initiated_at=AT, provider="manual", status="expired"
    )
    await mfa_admin(client, db_session)
    late = _confirm(client, payment_id, received_via="omt")
    assert late.status_code == 200, late.text
    assert late.json()["outcome"] == "late_capture"
    state = await one(db_engine, STATE, p=payment_id)
    assert (state.status, state.received_via) == ("expired", "omt")
    again = _confirm(client, payment_id, received_via="whish")
    assert (again.status_code, again.json()["outcome"]) == (200, "noop"), again.text
    assert (await one(db_engine, STATE, p=payment_id)).received_via == "omt"


async def test_a_second_transfer_refusal_writes_no_method(
    client: TestClient, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    payment_id = await _attempt(db_session)
    await mfa_admin(client, db_session)
    first = f"WH-{uuid.uuid4().hex[:6]}"
    assert (
        _confirm(client, payment_id, received_via="whish", provider_reference=first).status_code
        == 200
    )
    second = _confirm(
        client, payment_id, received_via="omt", provider_reference=f"OMT-{uuid.uuid4().hex[:6]}"
    )
    assert_problem(second, 409, "PAYMENT_ALREADY_PAID_OTHER_REFERENCE")
    assert tuple(await one(db_engine, STATE, p=payment_id)) == ("paid", first, "whish", None)


async def test_the_reference_is_capped_and_unique_only_when_given(
    client: TestClient, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    first, one_id, two_id = [await _attempt(db_session) for _ in range(3)]
    await mfa_admin(client, db_session)
    too_long = "https://x.example/" + "a" * 240
    assert_problem(
        _confirm(client, first, received_via="omt", provider_reference=too_long),
        422,
        "VALIDATION_ERROR",
    )
    assert _confirm(client, one_id, received_via="omt").status_code == 200
    assert _confirm(client, two_id, received_via="omt").status_code == 200  # nulls never collide


CAPTURE_AUDIT = """
    SELECT after_data FROM audit_logs
    WHERE entity_id = :p AND action = 'payment.capture_recorded'
"""


def _record(client: TestClient, payment_id: Any, **body: Any) -> httpx.Response:
    response: httpx.Response = client.post(
        f"/api/v1/admin/payments/{payment_id}/record-capture",
        json={
            "captured_amount_cents": 900,
            "captured_currency": "USD",
            "reason": "the customer sent 9 USD instead of 10",
        }
        | body,
        headers=csrf(client) | {"Idempotency-Key": new_key()},
    )
    return response


async def test_record_capture_on_manual_records_how_the_money_arrived(
    client: TestClient, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    """ADR-049 d15: a differing amount is a late capture, and it says how it arrived."""
    payment_id = await _attempt(db_session)
    await mfa_admin(client, db_session)
    missing = _record(client, payment_id)
    assert_problem(missing, 422, "RECEIVED_VIA_REQUIRED")
    for body in (
        {"received_via": "other"},
        {"received_via": "other", "received_via_other": "  "},
        {"received_via": "whish", "received_via_other": "named"},
    ):
        assert_problem(_record(client, payment_id, **body), 422, "VALIDATION_ERROR")
    assert tuple(await one(db_engine, STATE, p=payment_id)) == ("pending", None, None, None)
    recorded = _record(
        client, payment_id, received_via="other", received_via_other=" Western Union "
    )
    assert recorded.status_code == 201, recorded.text
    body = recorded.json()
    assert body["outcome"] in ("late_capture", "late_capture_and_fail")
    assert body["refund_id"] is not None
    summary = body["payment"]
    assert (summary["received_via"], summary["received_via_other"]) == ("other", "Western Union")
    state = await one(db_engine, STATE, p=payment_id)
    assert (state.received_via, state.received_via_other) == ("other", "Western Union")
    data = (await one(db_engine, CAPTURE_AUDIT, p=payment_id)).after_data
    assert (data["received_via"], data["received_via_other"]) == ("other", "Western Union")
    again = _confirm(client, payment_id, received_via="whish")  # already late-captured: noop
    assert again.json()["outcome"] == "noop", again.text
    assert (await one(db_engine, STATE, p=payment_id)).received_via == "other"


async def test_record_capture_on_an_expired_manual_attempt_keeps_the_method(
    client: TestClient, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    order = await seed_order(db_session, placed_at=AT)
    payment_id = await seed_attempt(
        db_session, order, initiated_at=AT, provider="manual", status="expired"
    )
    await mfa_admin(client, db_session)
    recorded = _record(client, payment_id, received_via="bank_transfer")
    assert recorded.status_code == 201, recorded.text
    assert recorded.json()["outcome"] == "late_capture"
    state = await one(db_engine, STATE, p=payment_id)
    assert (state.status, state.received_via) == ("expired", "bank_transfer")
    again = _record(client, payment_id, received_via="omt")
    assert_problem(again, 409, "INVALID_STATE_TRANSITION")
    assert (await one(db_engine, STATE, p=payment_id)).received_via == "bank_transfer"


async def test_a_refused_record_capture_writes_no_method(
    client: TestClient, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    payment_id = await _attempt(db_session)
    await mfa_admin(client, db_session)
    matching = _record(client, payment_id, captured_amount_cents=1000, received_via="whish")
    assert_problem(matching, 409, "INVALID_STATE_TRANSITION")
    assert matching.json()["reason"] == "use_confirm"
    assert tuple(await one(db_engine, STATE, p=payment_id)) == ("pending", None, None, None)


async def test_record_capture_replays_by_key_and_a_changed_method_conflicts(
    client: TestClient, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    payment_id = await _attempt(db_session)
    await mfa_admin(client, db_session)
    key = new_key()
    body = {
        "captured_amount_cents": 900,
        "captured_currency": "USD",
        "reason": "the customer sent 9 USD instead of 10",
        "received_via": "omt",
    }
    path = f"/api/v1/admin/payments/{payment_id}/record-capture"
    headers = csrf(client) | {"Idempotency-Key": key}
    first = client.post(path, json=body, headers=headers)
    replay = client.post(path, json=body, headers=headers)
    changed = client.post(path, json=body | {"received_via": "whish"}, headers=headers)
    assert first.status_code == 201, first.text
    assert (replay.status_code, replay.json()) == (201, first.json())
    assert_problem(changed, 409, "IDEMPOTENCY_KEY_CONFLICT")
    assert (await one(db_engine, STATE, p=payment_id)).received_via == "omt"
    async with db_engine.connect() as conn:
        refunds = await conn.scalar(
            text("SELECT count(*) FROM refunds WHERE payment_id = :p"), {"p": payment_id}
        )
    assert refunds == 1


async def test_record_capture_on_another_provider_refuses_a_method(
    client: TestClient, db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    payment_id = await _attempt(db_session, provider="mock")
    await mfa_admin(client, db_session)
    reference = f"DASH-{uuid.uuid4().hex[:8]}"
    refused = _record(client, payment_id, dashboard_reference=reference, received_via="omt")
    assert_problem(refused, 422, "RECEIVED_VIA_NOT_ALLOWED")
    recorded = _record(client, payment_id, dashboard_reference=reference)
    assert recorded.status_code == 201, recorded.text
    state = await one(db_engine, STATE, p=payment_id)
    assert (state.received_via, state.received_via_other) == (None, None)


async def test_the_database_holds_a_method_for_manual_payments_only(
    db_engine: AsyncEngine, db_session: AsyncSession
) -> None:
    """`ck_payments_received_via_shape`: a known value, a name exactly for `other`, `manual`."""
    order = await seed_order(db_session, placed_at=AT)
    manual_id = await seed_attempt(
        db_session, order, initiated_at=AT, provider="manual", status="paid"
    )
    pending_id = await _attempt(db_session)
    mock_id = await _attempt(db_session, provider="mock")
    for payment_id, via, other in (
        (pending_id, "whish", None),  # no money arrived yet
        (mock_id, "whish", None),
        (manual_id, "paypal", None),
        (manual_id, "other", None),
        (manual_id, "other", ""),
        (manual_id, "other", "x" * 101),
        (manual_id, "whish", "named"),
        (manual_id, None, "named"),
    ):
        with pytest.raises(IntegrityError, match="ck_payments_received_via_shape"):
            async with db_engine.begin() as conn:
                await conn.execute(
                    text(
                        "UPDATE payments SET received_via = :v, received_via_other = :o "
                        "WHERE id = :p"
                    ),
                    {"v": via, "o": other, "p": payment_id},
                )
    async with db_engine.begin() as conn:  # the shapes it does hold
        for via, other in (("other", "x" * 100), ("bank_transfer", None)):
            await conn.execute(
                text(
                    "UPDATE payments SET received_via = :v, received_via_other = :o WHERE id = :p"
                ),
                {"v": via, "o": other, "p": manual_id},
            )
