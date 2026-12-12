"""`POST /api/v1/admin/offers/{id}/counter|accept|reject` (VS-040, FR-13, SRS 20.6, ADR-035):
the admin boundary on each route, each transition and its emails, the cooldown it arms, and
a whole negotiation kept round by round."""

import uuid
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
import time_machine
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.identity.domain.enums import UserRole
from app.main import app as main_app
from app.negotiation.infrastructure import adapters
from tests.catalog_seed import retire_seeded_catalog_values  # noqa: F401
from tests.integration.deep_support import (
    assert_problem,
    client_for,
    create_user,
    login,
    mfa_admin,
)
from tests.integration.negotiation.offer_support import (
    ADMIN_OFFERS,
    act,
    offer_state,
    seed_offer,
    set_setting,
    shop_open,  # noqa: F401
    side_effects,
    stl,
    submit,
)
from tests.integration.payments.support import seed_online_order

pytestmark = [
    pytest.mark.integration,
    pytest.mark.usefixtures("configured_app", "shop_open"),
]
ACTIONS = ["counter", "accept", "reject"]
COUNTER: dict[str, Any] = {"amount_cents": 950, "currency": "USD"}
ACCEPT: dict[str, Any] = {"expected_amount_cents": 800}


@pytest.fixture
def client() -> Iterator[TestClient]:
    with client_for(main_app) as c:
        yield c


def as_customer(email: str, call: Callable[[TestClient], httpx.Response]) -> httpx.Response:
    """One request in its own client. A client's lifespan rebinds the app's engine to its
    loop, so a test that needs two actors never keeps two clients open at once."""
    with client_for(main_app) as shopper:
        login(shopper, email)
        return call(shopper)


async def as_admin(
    db: AsyncSession, call: Callable[[TestClient], httpx.Response]
) -> httpx.Response:
    with client_for(main_app) as admin:
        await mfa_admin(admin, db)
        return call(admin)


def _amount(cents: int) -> dict[str, Any]:
    return COUNTER | {"amount_cents": cents}


def _body(action: str) -> dict[str, Any] | None:
    return {"counter": COUNTER, "accept": ACCEPT}.get(action)


async def _offer(db: AsyncSession, status: str = "awaiting_admin", **over: Any) -> uuid.UUID:
    user = await create_user(db)
    return await seed_offer(db, user_id=user.id, product_id=await stl(db), status=status, **over)


@pytest.mark.parametrize("action", ACTIONS)
async def test_the_admin_boundary_on_every_action(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine, action: str
) -> None:
    owner = await create_user(db_session)
    offer = await seed_offer(db_session, user_id=owner.id, product_id=await stl(db_session))
    path = f"{ADMIN_OFFERS}/{offer}/{action}"
    before = await offer_state(db_engine, offer)
    assert_problem(client.post(path, json=_body(action)), 401, "AUTH_REQUIRED")
    login(client, owner.email)
    assert_problem(act(client, offer, action, _body(action), admin=True), 404, "NOT_FOUND")
    admin = await create_user(db_session, role=UserRole.ADMIN)
    login(client, admin.email)
    assert act(client, offer, action, _body(action), admin=True).status_code == 401
    await mfa_admin(client, db_session)
    assert_problem(client.post(path, json=_body(action)), 403, "CSRF_INVALID")
    assert await offer_state(db_engine, offer) == before


async def test_admin_counter_passes_the_turn_and_emails_the_customer(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    offer = await _offer(db_session)
    await mfa_admin(client, db_session)
    at = datetime.now(UTC).replace(microsecond=0)
    with time_machine.travel(at, tick=False):
        response = act(client, offer, "counter", COUNTER | {"message": "best I can do"}, admin=True)
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["status"], body["turn"]) == ("awaiting_customer", "customer")
    assert datetime.fromisoformat(body["responds_by"]) == at + timedelta(hours=48)
    assert body["allowed_actions"] == [] and body["customer"]["id"]
    state = await offer_state(db_engine, offer)
    assert state["remind_at"] == at + timedelta(hours=36)
    assert state["rounds"] == ["1:customer:submitted:800", "2:admin:countered:950"]
    effects = await side_effects(db_engine, offer)
    assert effects == {
        "audits": ["offer.countered"],
        "notifications": ["offer.countered"],
        "emails": ["offer_countered"],
    }


async def test_admin_counter_has_a_ceiling_but_no_floor(
    client: TestClient, db_session: AsyncSession
) -> None:
    offer = await _offer(db_session)
    await mfa_admin(client, db_session)
    above = act(client, offer, "counter", COUNTER | {"amount_cents": 1001}, admin=True)
    assert_problem(above, 422, "VALIDATION_ERROR")
    assert (
        act(client, offer, "counter", COUNTER | {"amount_cents": 1}, admin=True).status_code == 200
    )


@pytest.mark.parametrize(("list_price", "agreed"), [(1000, 800), (800, 800), (750, 750)])
async def test_admin_accept_caps_at_todays_list_price(
    client: TestClient,
    db_session: AsyncSession,
    db_engine: AsyncEngine,
    list_price: int,
    agreed: int,
) -> None:
    user = await create_user(db_session)
    product = await stl(db_session)
    offer = await seed_offer(db_session, user_id=user.id, product_id=product)
    await db_session.execute(
        text("UPDATE products SET price_cents = :c WHERE id = :p"), {"c": list_price, "p": product}
    )
    await db_session.commit()
    await mfa_admin(client, db_session)
    at = datetime.now(UTC).replace(microsecond=0)
    with time_machine.travel(at, tick=False):
        body = act(client, offer, "accept", ACCEPT, admin=True).json()
    assert (body["status"], body["agreed_amount"]["amount_cents"]) == ("accepted", agreed)
    assert datetime.fromisoformat(body["checkout_expires_at"]) == at + timedelta(hours=24)
    effects = await side_effects(db_engine, offer)
    assert effects["emails"] == ["offer_accepted"]
    assert effects["notifications"] == ["offer.accepted"]


async def test_reject_arms_the_cooldown_and_a_resubmission_waits_for_it(
    db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    customer = await create_user(db_session)
    product = await stl(db_session)
    offer = await seed_offer(db_session, user_id=customer.id, product_id=product)
    frozen: list[datetime] = []

    def reject_at(admin: TestClient) -> httpx.Response:
        """Frozen after the login, so the session is never issued in the future."""
        frozen.append(datetime.now(UTC).replace(microsecond=0))
        with time_machine.travel(frozen[0], tick=False):
            return act(admin, offer, "reject", {"reason": "  too low  "}, admin=True)

    response = await as_admin(db_session, reject_at)
    at = frozen[0]
    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["status"], body["turn"]) == ("rejected", None)
    assert datetime.fromisoformat(body["cooldown_until"]) == at + timedelta(days=7)
    assert body["rounds"][-1]["message"] == "too low"
    effects = await side_effects(db_engine, offer)
    assert (effects["emails"], effects["notifications"]) == ([], ["offer.rejected"])  # ADR-058
    retry = as_customer(customer.email, lambda c: submit(c, product))
    assert_problem(retry, 422, "OFFER_COOLDOWN_ACTIVE")


async def test_with_a_zero_cooldown_the_customer_may_offer_again_at_once(
    db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    customer = await create_user(db_session)
    product = await stl(db_session)
    offer = await seed_offer(db_session, user_id=customer.id, product_id=product)
    before = await set_setting(db_engine, "offer_rejection_cooldown", "0")
    try:
        rejected = await as_admin(db_session, lambda c: act(c, offer, "reject", admin=True))
        assert rejected.status_code == 200, rejected.text
        retry = as_customer(customer.email, lambda c: submit(c, product))
        assert retry.status_code == 201, retry.text
    finally:
        await set_setting(db_engine, "offer_rejection_cooldown", before)


@pytest.mark.parametrize("action", ACTIONS)
async def test_out_of_turn_is_409(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine, action: str
) -> None:
    offer = await _offer(db_session, status="awaiting_customer")
    await mfa_admin(client, db_session)
    before = await offer_state(db_engine, offer)
    response = act(client, offer, action, _body(action), admin=True)
    assert_problem(response, 409, "OFFER_NOT_YOUR_TURN")
    assert await offer_state(db_engine, offer) == before
    assert await side_effects(db_engine, offer) == {
        "audits": [],
        "notifications": [],
        "emails": [],
    }


@pytest.mark.parametrize("status", ["accepted", "rejected", "withdrawn", "paid", "auto_closed"])
@pytest.mark.parametrize("action", ACTIONS)
async def test_a_closed_or_accepted_offer_is_409(
    client: TestClient, db_session: AsyncSession, status: str, action: str
) -> None:
    offer = await _offer(db_session, status=status)
    await mfa_admin(client, db_session)
    response = act(client, offer, action, _body(action), admin=True)
    assert_problem(response, 409, "INVALID_STATE_TRANSITION")
    assert response.json()["offer_status"] == status


@pytest.mark.parametrize(("offset", "code"), [(-1, 200), (0, 410), (1, 410)])
@pytest.mark.parametrize("action", ACTIONS)
async def test_the_deadline_holds_to_the_second(
    client: TestClient, db_session: AsyncSession, action: str, offset: int, code: int
) -> None:
    deadline = datetime.now(UTC).replace(microsecond=0) + timedelta(minutes=1)
    offer = await _offer(db_session, responds_by=deadline)
    await mfa_admin(client, db_session)
    with time_machine.travel(deadline + timedelta(seconds=offset), tick=False):
        response = act(client, offer, action, _body(action), admin=True)
    assert response.status_code == code, response.text


async def test_unknown_offer_is_404(client: TestClient, db_session: AsyncSession) -> None:
    await mfa_admin(client, db_session)
    for action in ACTIONS:
        response = act(client, uuid.uuid4(), action, _body(action), admin=True)
        assert_problem(response, 404, "NOT_FOUND")


async def test_a_whole_negotiation_is_kept_round_by_round(
    db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    """BR-082, BR-091: unlimited alternating counters, then acceptance; every round kept."""
    customer = await create_user(db_session)
    product = await stl(db_session)
    email = customer.email
    offer = uuid.UUID(as_customer(email, lambda c: submit(c, product, 700)).json()["id"])
    steps = [
        await as_admin(db_session, lambda c: act(c, offer, "counter", _amount(950), admin=True)),
        as_customer(email, lambda c: act(c, offer, "counter", _amount(800))),
        await as_admin(db_session, lambda c: act(c, offer, "counter", _amount(900), admin=True)),
        as_customer(email, lambda c: c.get(f"/api/v1/me/offers/{offer}")),
        as_customer(email, lambda c: act(c, offer, "accept", {"expected_amount_cents": 900})),
        await as_admin(db_session, lambda c: c.get(f"{ADMIN_OFFERS}/{offer}")),
    ]
    assert all(step.status_code == 200 for step in steps), [s.text for s in steps]
    mine, accepted, detail = steps[3].json(), steps[4].json(), steps[5].json()
    assert mine["allowed_actions"] == ["counter", "accept", "withdraw"]
    assert accepted["agreed_amount"]["amount_cents"] == 900
    assert [(r["sequence"], r["actor"], r["action"]) for r in detail["rounds"]] == [
        (1, "customer", "submitted"),
        (2, "admin", "countered"),
        (3, "customer", "countered"),
        (4, "admin", "countered"),
        (5, "customer", "accepted"),
    ]
    assert detail["initial_amount"]["amount_cents"] == 700
    effects = await side_effects(db_engine, offer)
    # The customer's own accept is in-app only (SRS 16.1, ADR-058).
    assert effects["emails"] == ["offer_countered", "offer_countered"]


async def test_accepting_from_a_stale_admin_page_is_409_and_writes_nothing(
    db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    """ADR-035 d9: the page showed 700; meanwhile another tab countered and the customer
    countered back lower, so accepting the page's amount must not bind the shop to 850."""
    customer = await create_user(db_session)
    product = await stl(db_session)
    email = customer.email
    offer = uuid.UUID(as_customer(email, lambda c: submit(c, product, 700)).json()["id"])
    page = await as_admin(db_session, lambda c: c.get(f"{ADMIN_OFFERS}/{offer}"))
    seen = page.json()["current_amount"]["amount_cents"]
    steps = [
        await as_admin(db_session, lambda c: act(c, offer, "counter", _amount(950), admin=True)),
        as_customer(email, lambda c: act(c, offer, "counter", _amount(850))),
    ]
    assert all(step.status_code == 200 for step in steps), [s.text for s in steps]
    before = await offer_state(db_engine, offer)
    effects = await side_effects(db_engine, offer)
    stale = await as_admin(
        db_session,
        lambda c: act(c, offer, "accept", {"expected_amount_cents": seen}, admin=True),
    )
    assert_problem(stale, 409, "OFFER_AMOUNT_CHANGED")
    assert stale.json()["current_amount"] == {"amount_cents": 850, "currency": "USD"}
    assert await offer_state(db_engine, offer) == before
    assert await side_effects(db_engine, offer) == effects
    fresh = await as_admin(
        db_session, lambda c: act(c, offer, "accept", {"expected_amount_cents": 850}, admin=True)
    )
    assert fresh.status_code == 200, fresh.text
    assert fresh.json()["agreed_amount"]["amount_cents"] == 850


async def test_admin_accept_requires_the_amount_seen(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    offer = await _offer(db_session)
    await mfa_admin(client, db_session)
    before = await offer_state(db_engine, offer)
    for body in (None, {}, {"expected_amount_cents": -1}, {"expected_amount_cents": 800.0}):
        response = act(client, offer, "accept", body, admin=True)
        assert_problem(response, 422, "VALIDATION_ERROR")
    assert await offer_state(db_engine, offer) == before


async def test_a_customer_withdraws_after_a_real_admin_counter(
    db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    """A-06: the counter arms a reminder, which the withdrawal must clear (its CHECK)."""
    customer = await create_user(db_session)
    product = await stl(db_session)
    email = customer.email
    offer = uuid.UUID(as_customer(email, lambda c: submit(c, product)).json()["id"])
    countered = await as_admin(db_session, lambda c: act(c, offer, "counter", COUNTER, admin=True))
    assert countered.status_code == 200, countered.text
    assert (await offer_state(db_engine, offer))["remind_at"] is not None
    withdrawn = as_customer(email, lambda c: act(c, offer, "withdraw", {"reason": "no"}))
    assert withdrawn.status_code == 200, withdrawn.text
    state = await offer_state(db_engine, offer)
    assert (state["status"], state["remind_at"]) == ("withdrawn", None)


@pytest.mark.parametrize("action", ACTIONS)
async def test_the_kill_switch_never_blocks_an_administrators_answer(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine, action: str
) -> None:
    """BR-040 / INV-10."""
    offer = await _offer(db_session)
    await mfa_admin(client, db_session)
    before = await set_setting(db_engine, "accepting_orders", "false")
    try:
        assert act(client, offer, action, _body(action), admin=True).status_code == 200
    finally:
        await set_setting(db_engine, "accepting_orders", before)


@pytest.mark.parametrize(
    "body",
    [
        {"reason": "x" * 1001},
        {"reason": "a" + chr(0) + "b"},
        {"reason": "a" + chr(7) + "b"},
        {"reason": 5},
        {"note": "extra field"},
    ],
)
async def test_a_bad_reject_reason_is_422_and_writes_nothing(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine, body: dict[str, Any]
) -> None:
    offer = await _offer(db_session)
    await mfa_admin(client, db_session)
    before = await offer_state(db_engine, offer)
    assert_problem(act(client, offer, "reject", body, admin=True), 422, "VALIDATION_ERROR")
    assert await offer_state(db_engine, offer) == before


@pytest.mark.parametrize("refused", ["hidden", "owned"])
async def test_allowed_actions_leave_the_administrator_only_reject(
    client: TestClient, db_session: AsyncSession, refused: str
) -> None:
    """A-01: counter and accept are hidden and refused; reject always works (ADR-035 d4)."""
    user = await create_user(db_session)
    product = await stl(db_session)
    offer = await seed_offer(db_session, user_id=user.id, product_id=product)
    if refused == "owned":
        await seed_online_order(
            db_session, user_id=user.id, stl_id=product, line_status="awaiting_delivery"
        )
    else:
        await db_session.execute(
            text("UPDATE products SET deleted_at = now() WHERE id = :p"), {"p": product}
        )
        await db_session.commit()
    await mfa_admin(client, db_session)
    assert client.get(f"{ADMIN_OFFERS}/{offer}").json()["allowed_actions"] == ["reject"]
    assert act(client, offer, "reject", admin=True).status_code == 200


# A rejection sends no email since ADR-058, so only these two can fail on the outbox.
@pytest.mark.parametrize("action", ["counter", "accept"])
async def test_a_failing_email_rolls_the_whole_answer_back(
    db_session: AsyncSession,
    db_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
    action: str,
) -> None:
    """FR-13 failure behaviour: the email is written last, so everything else is undone."""
    offer = await _offer(db_session)
    before = await offer_state(db_engine, offer)

    class BrokenOutbox:
        def __init__(self, _: AsyncSession) -> None:
            pass

        async def add(self, **_: Any) -> None:
            raise RuntimeError("the outbox is down")

    with client_for(main_app, raise_server_exceptions=False) as admin:
        await mfa_admin(admin, db_session)
        monkeypatch.setattr(adapters, "SqlOutboxWriter", BrokenOutbox)
        response = act(admin, offer, action, _body(action), admin=True)
    assert response.status_code == 500
    assert await offer_state(db_engine, offer) == before
    assert await side_effects(db_engine, offer) == {
        "audits": [],
        "notifications": [],
        "emails": [],
    }


@pytest.mark.parametrize(
    ("action", "event"),
    [
        ("counter", "offer.countered"),
        ("accept", "offer.accepted"),
        ("reject", "offer.rejected"),
    ],
)
async def test_a_deactivated_customer_gets_no_offer_email(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine, action: str, event: str
) -> None:
    """ADR-035 d10: the answer still lands and is kept in-app; only the email is dropped."""
    customer = await create_user(db_session, active=False)
    offer = await seed_offer(db_session, user_id=customer.id, product_id=await stl(db_session))
    await mfa_admin(client, db_session)
    response = act(client, offer, action, _body(action), admin=True)
    assert response.status_code == 200, response.text
    effects = await side_effects(db_engine, offer)
    assert (effects["emails"], effects["notifications"]) == ([], [event])


@pytest.mark.parametrize("column", ["anonymized_at", "deleted_at"])
async def test_an_anonymised_or_deleted_account_gets_no_offer_email(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine, column: str
) -> None:
    """The mailer's filter covers every account that can no longer be mailed (ADR-035 d10)."""
    customer = await create_user(db_session)
    offer = await seed_offer(db_session, user_id=customer.id, product_id=await stl(db_session))
    await db_session.execute(
        text(f"UPDATE users SET {column} = now() WHERE id = :u"), {"u": customer.id}
    )
    await db_session.commit()
    await mfa_admin(client, db_session)
    assert act(client, offer, "counter", COUNTER, admin=True).status_code == 200
    assert (await side_effects(db_engine, offer))["emails"] == []


async def test_countering_an_owned_stl_is_409_and_writes_nothing(
    client: TestClient, db_session: AsyncSession, db_engine: AsyncEngine
) -> None:
    user = await create_user(db_session)
    product = await stl(db_session)
    offer = await seed_offer(db_session, user_id=user.id, product_id=product)
    await seed_online_order(
        db_session, user_id=user.id, stl_id=product, line_status="awaiting_delivery"
    )
    await mfa_admin(client, db_session)
    before = await offer_state(db_engine, offer)
    response = act(client, offer, "counter", COUNTER, admin=True)
    assert_problem(response, 409, "PRODUCT_ALREADY_OWNED")
    assert await offer_state(db_engine, offer) == before
    assert (await side_effects(db_engine, offer))["emails"] == []
