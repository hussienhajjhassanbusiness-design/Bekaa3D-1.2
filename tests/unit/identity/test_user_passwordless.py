"""VS-051: an account may have no password, and the entity says so honestly."""

import uuid
from datetime import UTC, datetime

from app.identity.domain.entities import User
from app.identity.domain.enums import UserRole

NOW = datetime(2026, 12, 14, 9, 0, tzinfo=UTC)


def _user(password_hash: str | None) -> User:
    return User(
        id=uuid.uuid4(),
        email="person@example.com",
        password_hash=password_hash,
        role=UserRole.CUSTOMER,
        email_verified_at=None,
        is_active=True,
        anonymized_at=None,
        deleted_at=None,
        created_at=NOW,
        updated_at=NOW,
    )


def test_has_password_follows_the_hash() -> None:
    assert _user("$argon2id$x").has_password is True
    assert _user(None).has_password is False


def test_remove_password_clears_only_the_secret() -> None:
    user = _user("$argon2id$x")
    later = datetime(2026, 12, 15, tzinfo=UTC)
    user.remove_password(at=later)
    assert user.password_hash is None
    assert user.has_password is False
    assert user.updated_at == later
    assert user.is_active and user.role is UserRole.CUSTOMER


def test_a_password_can_be_set_again_on_a_passwordless_account() -> None:
    user = _user(None)
    user.change_password(new_password_hash="$argon2id$new", at=NOW)
    assert user.has_password is True
