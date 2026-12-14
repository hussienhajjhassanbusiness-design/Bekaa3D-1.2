"""`GET /api/v1/admin/to-do` (ADR-057): one count per admin work list, each matching the
list it links to. Counts are global, so each test reads them before and after seeding."""

from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app as main_app
from tests.catalog_seed import retire_seeded_catalog_values  # noqa: F401
from tests.integration.deep_support import (
    assert_problem,
    client_for,
    create_user,
    login,
    mfa_admin,
)
from tests.integration.fulfillment.delivery_support import seed_stl_order
from tests.integration.fulfillment.order_support import seed_physical_order
from tests.integration.payments.recovery_support import seed_attempt, seed_order

pytestmark = [pytest.mark.integration, pytest.mark.usefixtures("configured_app")]

TODO = "/api/v1/admin/to-do"
KEYS = (
    "payments_to_confirm",
    "digital_files_to_email",
    "orders_to_start",
    "new_contact_messages",
    "new_custom_requests",
)


def _counts(client: TestClient) -> dict[str, int]:
    response = client.get(TODO)
    assert response.status_code == 200, response.text
    assert set(response.json()) == {*KEYS, "emails"}
    return {key: response.json()[key] for key in KEYS}


async def _seed_one_of_each(db: AsyncSession) -> None:
    now = datetime.now(UTC)
    waiting = await seed_order(db, placed_at=now)
    await seed_attempt(db, waiting, initiated_at=now, provider="manual")
    await seed_stl_order(db)
    await seed_physical_order(db)  # a cash order with a pending printed line
    await db.execute(
        text("INSERT INTO contact_messages (name, email, message) VALUES ('A', 'a@x.io', 'Hi')")
    )
    await db.execute(
        text(
            "INSERT INTO custom_requests (name, email, phone, project_title, description,"
            " created_at, updated_at) VALUES ('B', 'b@x.io', '+96170000000', 'Lamp', 'A lamp.',"
            " now(), now())"
        )
    )
    await db.commit()


async def _seed_what_never_counts(db: AsyncSession) -> None:
    now = datetime.now(UTC)
    paid = await seed_order(db, placed_at=now)
    await seed_attempt(db, paid, initiated_at=now, provider="manual", status="paid")
    await seed_stl_order(db, line_status="delivered")
    await seed_physical_order(db, line_states=["in_production"])
    await seed_physical_order(db, payment_method="online")  # unpaid: nothing to start
    await db.execute(
        text(
            "INSERT INTO contact_messages (name, email, message, status)"
            " VALUES ('A', 'a@x.io', 'Hi', 'read')"
        )
    )
    await db.commit()


async def test_each_count_moves_with_its_work_list(db_session: AsyncSession) -> None:
    with client_for(main_app) as client:
        await mfa_admin(client, db_session)
        before = _counts(client)
        await _seed_what_never_counts(db_session)
        unchanged = _counts(client)
        await _seed_one_of_each(db_session)
        after = _counts(client)
    assert unchanged == before
    assert {key: after[key] - before[key] for key in KEYS} == dict.fromkeys(KEYS, 1)


async def test_the_counts_are_admin_only(db_session: AsyncSession) -> None:
    customer = await create_user(db_session)
    with client_for(main_app) as anonymous:
        assert_problem(anonymous.get(TODO), 401, "AUTH_REQUIRED")
    with client_for(main_app) as client:
        login(client, customer.email)
        assert_problem(client.get(TODO), 404, "NOT_FOUND")


async def test_the_email_tile_counts_sends_this_month_and_today_against_the_settings(
    db_session: AsyncSession,
) -> None:
    """ADR-058 d5: the "Emails this month: X / limit · today: Y / limit" tile."""
    limits = {"email_monthly_limit": 1234, "email_daily_limit": 56}
    for key, value in limits.items():
        await db_session.execute(
            text("UPDATE settings SET value = to_jsonb(CAST(:v AS integer)) WHERE key = :k"),
            {"k": key, "v": value},
        )
    await db_session.commit()
    try:
        with client_for(main_app) as client:
            await mfa_admin(client, db_session)
            before = client.get(TODO).json()["emails"]
            await db_session.execute(
                text(
                    "INSERT INTO email_outbox (recipient_email, template, payload, status, sent_at)"
                    " VALUES ('tile@example.com', 'order_cancelled', '{}', 'sent', now()),"
                    " ('tile@example.com', 'order_cancelled', '{}', 'pending', NULL)"
                )
            )
            await db_session.commit()
            after = client.get(TODO).json()["emails"]
    finally:
        for key, value in {"email_monthly_limit": 1000, "email_daily_limit": 100}.items():
            await db_session.execute(
                text("UPDATE settings SET value = to_jsonb(CAST(:v AS integer)) WHERE key = :k"),
                {"k": key, "v": value},
            )
        await db_session.execute(
            text("DELETE FROM email_outbox WHERE recipient_email = 'tile@example.com'")
        )
        await db_session.commit()
    assert (after["monthly_limit"], after["daily_limit"]) == (1234, 56)
    assert after["sent_this_month"] == before["sent_this_month"] + 1  # the pending row is not
    assert after["sent_today"] == before["sent_today"] + 1
