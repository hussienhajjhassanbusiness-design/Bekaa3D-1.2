"""NV-01 (ADR-042 d25): `order_items.status_before_refund`, the state a `refunded` line left,
so a void reopens it exactly. Revision ID: e3b7d1a9c5f2, revises d4a8f2c61b09."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "e3b7d1a9c5f2"
down_revision: str | None = "d4a8f2c61b09"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CHECK = (
    "status_before_refund IS NULL OR (fulfillment_status = 'refunded' AND ("
    "(product_type = 'stl' AND status_before_refund IN ('awaiting_delivery', 'delivered'))"
    " OR (product_type = 'physical'"
    " AND status_before_refund IN ('delivered', 'picked_up', 'returned'))))"
)
# Before this revision no line was ever reopened, so a refunded line has one such row.
BACKFILL = """
UPDATE order_items i SET status_before_refund = h.from_status::order_item_status
FROM (
    SELECT DISTINCT ON (order_item_id) order_item_id, from_status FROM order_status_history
    WHERE to_status = 'refunded' AND order_item_id IS NOT NULL
    ORDER BY order_item_id, created_at DESC
) h
WHERE i.id = h.order_item_id AND i.fulfillment_status = 'refunded'
"""


def upgrade() -> None:
    status = postgresql.ENUM(name="order_item_status", create_type=False)
    op.add_column("order_items", sa.Column("status_before_refund", status, nullable=True))
    op.execute(BACKFILL)
    op.create_check_constraint("ck_order_items_status_before_refund", "order_items", CHECK)


def downgrade() -> None:
    op.drop_constraint("ck_order_items_status_before_refund", "order_items", type_="check")
    op.drop_column("order_items", "status_before_refund")
