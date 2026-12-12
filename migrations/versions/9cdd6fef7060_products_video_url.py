"""An optional YouTube or Vimeo link per product, stored canonical (ADR-059).

Revision ID: 9cdd6fef7060, revises b6c1d8e4f2a7."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "9cdd6fef7060"
down_revision: str | None = "b6c1d8e4f2a7"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Frozen copy of `product_video.CANONICAL_PATTERN` as of this revision.
VIDEO_URL_FORMAT = (
    "video_url IS NULL OR video_url ~ '"
    r"^https://www\.youtube\.com/watch\?v=[A-Za-z0-9_-]{11}$"
    r"|^https://vimeo\.com/[0-9]{1,12}(/[0-9a-f]{6,20})?$"
    "'"
)


def upgrade() -> None:
    op.add_column("products", sa.Column("video_url", sa.Text(), nullable=True))
    op.create_check_constraint("ck_products_video_url_format", "products", VIDEO_URL_FORMAT)


def downgrade() -> None:
    op.drop_constraint("ck_products_video_url_format", "products", type_="check")
    op.drop_column("products", "video_url")
