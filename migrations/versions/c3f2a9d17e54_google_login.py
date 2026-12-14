"""Sign in with Google (VS-051): `users.password_hash` may be NULL, and `oauth_identities`
links a Google account to a user.

Revision ID: c3f2a9d17e54, revises 48cd79f0ba48."""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "c3f2a9d17e54"
down_revision: str | None = "48cd79f0ba48"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Argon2id hash of a random 32-byte secret that was never stored: no password matches it.
# Frozen here (a migration is history). The downgrade gives a Google-only account this
# value so the column can be NOT NULL again; "forgot password" gets such a user back in.
_UNUSABLE_HASH = "$argon2id$v=19$m=65536,t=3,p=4$iZcAgyY5f3HRQw2/vASYVA$6+LI1ExGXm0p76hYEdrxwLV8rprt4ajDfOYTOXR3hRY"  # noqa: E501


def upgrade() -> None:
    op.alter_column("users", "password_hash", existing_type=sa.Text(), nullable=True)
    op.create_table(
        "oauth_identities",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            server_default=sa.text("gen_random_uuid()"),
            nullable=False,
        ),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("provider", sa.Text(), nullable=False),
        sa.Column("subject", sa.Text(), nullable=False),
        sa.Column("email_at_link", postgresql.CITEXT(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("last_login_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint("provider IN ('google')", name="ck_oauth_identities_provider"),
        sa.CheckConstraint(
            "char_length(subject) BETWEEN 1 AND 255", name="ck_oauth_identities_subject_length"
        ),
        sa.UniqueConstraint("provider", "subject", name="uq_oauth_identities_provider_subject"),
        sa.UniqueConstraint("user_id", "provider", name="uq_oauth_identities_user_provider"),
    )


def downgrade() -> None:
    op.drop_table("oauth_identities")
    op.execute(
        sa.text("UPDATE users SET password_hash = :hash WHERE password_hash IS NULL").bindparams(
            hash=_UNUSABLE_HASH
        )
    )
    op.alter_column("users", "password_hash", existing_type=sa.Text(), nullable=False)
