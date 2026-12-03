"""NV-01 (ADR-042 d25): `order_items.status_before_refund` and its migration. The CHECK
allows a value only on a `refunded` line, and only a state that line's type is refunded from."""

import asyncio
import os
import uuid
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from testcontainers.postgres import PostgresContainer

from app.core.config import get_settings
from tests.integration.fulfillment.delivery_support import line_of
from tests.integration.fulfillment.order_support import seed_physical_order

REVISION = "e3b7d1a9c5f2"
CHECK = "ck_order_items_status_before_refund"


async def _set(db: AsyncSession, line_id: uuid.UUID, status: str, before: str | None) -> None:
    await db.execute(
        text(
            "UPDATE order_items SET fulfillment_status = CAST(:s AS order_item_status),"
            " status_before_refund = CAST(:b AS order_item_status) WHERE id = :i"
        ),
        {"s": status, "b": before, "i": line_id},
    )


@pytest.mark.integration
@pytest.mark.parametrize(
    ("kind", "status", "before"),
    [
        ("physical", "delivered", "delivered"),  # only a refunded line has one
        ("physical", "refunded", "awaiting_delivery"),  # an STL-only state
        ("physical", "refunded", "shipped"),  # never refunded from an unfinished state
        ("stl", "refunded", "picked_up"),  # a physical-only state
        ("stl", "refunded", "pending"),
    ],
)
async def test_the_database_refuses_a_state_no_refund_can_leave(
    kind: str, status: str, before: str, db_session: AsyncSession
) -> None:
    order = await seed_physical_order(
        db_session, payment_method="online", payment_status="paid", stl_line="delivered"
    )
    line = (
        order.line_ids[0]
        if kind == "physical"
        else await line_of(db_session, order.order_id, "stl")
    )
    with pytest.raises(IntegrityError, match=CHECK):
        await _set(db_session, line, status, before)
    await db_session.rollback()


@pytest.mark.integration
@pytest.mark.parametrize(
    ("kind", "before"),
    [
        ("physical", "delivered"),
        ("physical", "picked_up"),
        ("physical", "returned"),
        ("stl", "awaiting_delivery"),
        ("stl", "delivered"),
    ],
)
async def test_each_state_a_refund_leaves_is_accepted(
    kind: str, before: str, db_session: AsyncSession
) -> None:
    order = await seed_physical_order(
        db_session, payment_method="online", payment_status="paid", stl_line="delivered"
    )
    line = (
        order.line_ids[0]
        if kind == "physical"
        else await line_of(db_session, order.order_id, "stl")
    )
    await _set(db_session, line, "refunded", before)
    await db_session.commit()


async def _seed(url: str) -> dict[str, Any]:
    """A line refunded with its history row, and one marked refunded with none."""
    engine = create_async_engine(url)
    async with async_sessionmaker(engine, expire_on_commit=False)() as db:
        order = await seed_physical_order(
            db, payment_method="online", payment_status="paid", line_states=("refunded", "refunded")
        )
        with_history, bare = order.line_ids
        await db.execute(
            text(
                "INSERT INTO order_status_history (order_id, order_item_id, from_status,"
                " to_status, reason) VALUES (:o, :i, 'returned', 'refunded', 'refund')"
            ),
            {"o": order.order_id, "i": with_history},
        )
        await db.commit()
    await engine.dispose()
    return {"with_history": with_history, "bare": bare}


async def _before(url: str, line_id: uuid.UUID) -> Any:
    engine = create_async_engine(url)
    async with engine.connect() as conn:
        found = await conn.scalar(
            text("SELECT status_before_refund::text FROM order_items WHERE id = :i"), {"i": line_id}
        )
    await engine.dispose()
    return found


@pytest.mark.integration
def test_the_migration_backfills_refunded_lines_from_their_history() -> None:
    previous = os.environ.get("DATABASE_URL")
    try:
        with PostgresContainer("postgres:16", driver="asyncpg") as postgres:
            url = postgres.get_connection_url()
            os.environ["DATABASE_URL"] = url
            get_settings.cache_clear()
            config = Config("alembic.ini")
            command.upgrade(config, "head")
            lines = asyncio.run(_seed(url))
            command.downgrade(config, f"{REVISION}-1")
            command.upgrade(config, REVISION)
            assert asyncio.run(_before(url, lines["with_history"])) == "returned"
            assert asyncio.run(_before(url, lines["bare"])) is None
    finally:
        if previous is None:
            os.environ.pop("DATABASE_URL", None)
        else:
            os.environ["DATABASE_URL"] = previous
        get_settings.cache_clear()
