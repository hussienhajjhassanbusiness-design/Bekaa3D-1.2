"""Address and order contact phones may be any country's E.164 number (ADR-038 d24).

Revision ID: 48cd79f0ba48, revises 9cdd6fef7060."""

from collections.abc import Sequence

from alembic import op

revision: str = "48cd79f0ba48"
down_revision: str | None = "9cdd6fef7060"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Frozen copies of `app.core.phone.E164_PATTERN`, before and after this revision.
_ANY = r"^\+[1-9][0-9]{6,14}$"
_LEBANESE = r"^\+961[0-9]{7,8}$"

_CHECKS = (
    ("ck_addresses_phone_e164", "addresses", "phone ~ '{}'"),
    (
        "ck_orders_contact_phone_e164",
        "orders",
        "contact_phone_snapshot IS NULL OR contact_phone_snapshot ~ '{}'",
    ),
)


def _replace(pattern: str) -> None:
    for name, table, condition in _CHECKS:
        op.drop_constraint(name, table, type_="check")
        op.create_check_constraint(name, table, condition.format(pattern))


def upgrade() -> None:
    _replace(_ANY)


def downgrade() -> None:
    """Fails while a foreign number is stored: narrowing must not rewrite personal data."""
    _replace(_LEBANESE)
