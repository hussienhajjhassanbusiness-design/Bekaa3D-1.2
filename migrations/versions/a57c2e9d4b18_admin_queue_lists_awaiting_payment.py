"""The admin order queue lists awaiting-payment orders (ADR-057). Revision ID: a57c2e9d4b18,
revises e3b7d1a9c5f2."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "a57c2e9d4b18"
down_revision: str | None = "e3b7d1a9c5f2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_OLD = "status <> 'pending_payment' AND (payment_method = 'cash' OR cancelled_at IS NULL)"
_NEW = "(payment_method = 'cash' OR cancelled_at IS NULL)"


def _recreate(predicate: str) -> None:
    op.drop_index("ix_orders_admin_queue", table_name="orders")
    op.create_index(
        "ix_orders_admin_queue",
        "orders",
        [sa.text("placed_at DESC"), sa.text("id DESC")],
        postgresql_where=sa.text(predicate),
    )


def upgrade() -> None:
    _recreate(_NEW)


def downgrade() -> None:
    _recreate(_OLD)
