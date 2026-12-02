"""Promotion hardening (ADR-051): percentage at most 90, fixed bounded and in USD, soft-deleted
`promotion_products`, and each order line's list price and promotion.
Revision ID: d4a8f2c61b09, revises c8e2f4a6b1d3."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "d4a8f2c61b09"
down_revision: str | None = "c8e2f4a6b1d3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_CURRENCY = (
    "(discount_type = 'fixed' AND currency IS NOT DISTINCT FROM 'USD') "
    "OR (discount_type = 'percentage' AND currency IS NULL)"
)


def _promotions_up() -> None:
    op.add_column("promotions", sa.Column("currency", sa.CHAR(3), nullable=True))
    op.execute("UPDATE promotions SET currency = 'USD' WHERE discount_type = 'fixed'")
    # Development data only: an over-90 % promotion is capped and switched off for review.
    op.execute(
        "UPDATE promotions SET discount_value = 90, is_active = false"
        " WHERE discount_type = 'percentage' AND discount_value > 90"
    )
    op.drop_constraint("ck_promotions_percentage_range", "promotions", type_="check")
    op.create_check_constraint(
        "ck_promotions_percentage_range",
        "promotions",
        "discount_type <> 'percentage' OR discount_value <= 90",
    )
    op.create_check_constraint(
        "ck_promotions_fixed_range",
        "promotions",
        "discount_type <> 'fixed' OR discount_value <= 100000000",
    )
    op.create_check_constraint("ck_promotions_currency", "promotions", _CURRENCY)


def _promotion_products_up() -> None:
    op.add_column(
        "promotion_products",
        sa.Column("id", sa.UUID(), server_default=sa.text("gen_random_uuid()"), nullable=False),
    )
    op.add_column(
        "promotion_products",
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
    )
    op.add_column(
        "promotion_products", sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.drop_constraint("promotion_products_pkey", "promotion_products", type_="primary")
    op.create_primary_key("promotion_products_pkey", "promotion_products", ["id"])
    op.create_index(
        "uq_promotion_products_live",
        "promotion_products",
        ["promotion_id", "product_id"],
        unique=True,
        postgresql_where=sa.text("deleted_at IS NULL"),
    )
    op.drop_constraint(
        "promotion_products_promotion_id_fkey", "promotion_products", type_="foreignkey"
    )
    op.create_foreign_key(
        "promotion_products_promotion_id_fkey",
        "promotion_products",
        "promotions",
        ["promotion_id"],
        ["id"],
        ondelete="RESTRICT",
    )


def _order_items_up() -> None:
    op.add_column(
        "order_items", sa.Column("list_price_cents_snapshot", sa.BigInteger(), nullable=True)
    )
    # Lines placed before promotions existed: the price charged is the best record left.
    op.execute("UPDATE order_items SET list_price_cents_snapshot = unit_price_cents")
    op.alter_column("order_items", "list_price_cents_snapshot", nullable=False)
    op.add_column("order_items", sa.Column("promotion_id", sa.UUID(), nullable=True))
    op.create_foreign_key(
        "order_items_promotion_id_fkey",
        "order_items",
        "promotions",
        ["promotion_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_check_constraint(
        "ck_order_items_list_price", "order_items", "list_price_cents_snapshot >= unit_price_cents"
    )
    op.create_check_constraint(
        "ck_order_items_promotion_discounts",
        "order_items",
        "promotion_id IS NULL OR unit_price_cents < list_price_cents_snapshot",
    )
    op.create_index(
        "ix_order_items_promotion",
        "order_items",
        ["promotion_id"],
        postgresql_where=sa.text("promotion_id IS NOT NULL"),
    )


def upgrade() -> None:
    _promotions_up()
    _promotion_products_up()
    _order_items_up()


def downgrade() -> None:
    op.drop_index("ix_order_items_promotion", table_name="order_items")
    op.drop_constraint("ck_order_items_promotion_discounts", "order_items", type_="check")
    op.drop_constraint("ck_order_items_list_price", "order_items", type_="check")
    op.drop_constraint("order_items_promotion_id_fkey", "order_items", type_="foreignkey")
    op.drop_column("order_items", "promotion_id")
    op.drop_column("order_items", "list_price_cents_snapshot")

    op.drop_constraint(
        "promotion_products_promotion_id_fkey", "promotion_products", type_="foreignkey"
    )
    op.create_foreign_key(
        "promotion_products_promotion_id_fkey",
        "promotion_products",
        "promotions",
        ["promotion_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.drop_index("uq_promotion_products_live", table_name="promotion_products")
    # The old key has no room for history: removed products go with the downgrade.
    op.execute("DELETE FROM promotion_products WHERE deleted_at IS NOT NULL")
    op.drop_constraint("promotion_products_pkey", "promotion_products", type_="primary")
    op.create_primary_key(
        "promotion_products_pkey", "promotion_products", ["promotion_id", "product_id"]
    )
    op.drop_column("promotion_products", "deleted_at")
    op.drop_column("promotion_products", "created_at")
    op.drop_column("promotion_products", "id")

    op.drop_constraint("ck_promotions_currency", "promotions", type_="check")
    op.drop_constraint("ck_promotions_fixed_range", "promotions", type_="check")
    op.drop_constraint("ck_promotions_percentage_range", "promotions", type_="check")
    op.create_check_constraint(
        "ck_promotions_percentage_range",
        "promotions",
        "discount_type <> 'percentage' OR discount_value <= 100",
    )
    op.drop_column("promotions", "currency")
