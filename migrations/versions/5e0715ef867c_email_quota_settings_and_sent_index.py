"""Seed the email quota settings and index sent outbox rows by `sent_at` (ADR-058).

Revision ID: 5e0715ef867c, revises a57c2e9d4b18."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "5e0715ef867c"
down_revision: str | None = "a57c2e9d4b18"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Declared locally, not imported from models: a migration is frozen history.
_settings = sa.table(
    "settings",
    sa.column("key", sa.Text),
    sa.column(
        "type",
        postgresql.ENUM(
            "boolean",
            "integer",
            "string",
            "money",
            "duration",
            "json",
            name="setting_type",
            create_type=False,
        ),
    ),
    sa.column("value", postgresql.JSONB(none_as_null=False)),
    sa.column("description", sa.Text),
)
_SEED = (
    (
        "email_monthly_limit",
        1000,
        "Emails the outbox may send per UTC month; the last 5 percent is kept for "
        "verification, password reset and urgent payment alerts (ADR-058).",
    ),
    ("email_daily_limit", 100, "Emails the outbox may send per UTC day (ADR-058)."),
    (
        "email_warn_percent",
        80,
        "Share of the monthly email limit at which administrators are warned in-app; "
        "a second warning follows at 95 percent (ADR-058).",
    ),
)
_INDEX = "ix_email_outbox_sent_at"


def upgrade() -> None:
    for key, value, description in _SEED:
        op.execute(
            postgresql.insert(_settings)
            .values(key=key, type="integer", value=value, description=description)
            .on_conflict_do_nothing(index_elements=["key"])
        )
    op.create_index(
        _INDEX, "email_outbox", ["sent_at"], postgresql_where=sa.text("status = 'sent'")
    )


def downgrade() -> None:
    op.drop_index(_INDEX, table_name="email_outbox")
    op.execute(sa.delete(_settings).where(_settings.c.key.in_([key for key, _, _ in _SEED])))
