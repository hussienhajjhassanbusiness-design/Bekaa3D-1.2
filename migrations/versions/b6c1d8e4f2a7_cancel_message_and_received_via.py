"""The customer-visible cancel message on a line (ADR-043 revision) and how a `manual`
payment's money arrived (ADR-049 d15).

Revision ID: b6c1d8e4f2a7, revises 5e0715ef867c."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "b6c1d8e4f2a7"
down_revision: str | None = "5e0715ef867c"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("order_items", sa.Column("cancel_message", sa.Text(), nullable=True))
    op.create_check_constraint(
        "ck_order_items_cancel_message_state",
        "order_items",
        "cancel_message IS NULL OR (fulfillment_status = 'cancelled' "
        "AND char_length(cancel_message) BETWEEN 1 AND 500)",
    )
    op.add_column("payments", sa.Column("received_via", sa.Text(), nullable=True))
    op.add_column("payments", sa.Column("received_via_other", sa.Text(), nullable=True))
    op.create_check_constraint(
        "ck_payments_received_via_shape",
        "payments",
        "(received_via IS NULL AND received_via_other IS NULL) "
        "OR (provider = 'manual' AND received_via IS NOT NULL "
        "AND (status IN ('paid', 'partially_refunded', 'refunded') "
        "OR late_captured_at IS NOT NULL) "
        "AND ("
        "(received_via IN ('whish', 'omt', 'bank_transfer') AND received_via_other IS NULL) "
        "OR (received_via = 'other' AND received_via_other IS NOT NULL "
        "AND char_length(received_via_other) BETWEEN 1 AND 100)))",
    )


def downgrade() -> None:
    op.drop_constraint("ck_payments_received_via_shape", "payments", type_="check")
    op.drop_column("payments", "received_via_other")
    op.drop_column("payments", "received_via")
    op.drop_constraint("ck_order_items_cancel_message_state", "order_items", type_="check")
    op.drop_column("order_items", "cancel_message")
