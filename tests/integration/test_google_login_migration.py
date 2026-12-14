"""VS-051: the Google login migration upgrades, and its downgrade is safe for Google-only users.

A walk back over `c3f2a9d17e54` must not fail on, or silently log in, an account that has no
password: the column is NOT NULL again afterwards, so such an account gets an unusable hash and
"forgot password" is how it gets back in."""

import asyncio
import os
import uuid
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine
from testcontainers.postgres import PostgresContainer

from app.core.config import get_settings
from app.identity.application.security.password_hasher import verify_password

GOOGLE_REVISION = "c3f2a9d17e54"
KEPT_HASH = "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHQ$aGFzaGhhc2hoYXNo"


async def _run(url: str, sql: str, **params: Any) -> list[Any]:
    engine = create_async_engine(url)
    try:
        async with engine.begin() as conn:
            result = await conn.execute(text(sql), params)
            return list(result.fetchall()) if result.returns_rows else []
    finally:
        await engine.dispose()


def _rows(url: str, sql: str, **params: Any) -> list[Any]:
    return asyncio.run(_run(url, sql, **params))


@pytest.mark.integration
def test_the_google_login_migration_round_trips_and_protects_google_only_accounts() -> None:
    with PostgresContainer("postgres:16", driver="asyncpg") as postgres:
        url = postgres.get_connection_url()
        os.environ["DATABASE_URL"] = url
        get_settings.cache_clear()
        config = Config("alembic.ini")

        command.upgrade(config, "head")
        nullable = "SELECT is_nullable FROM information_schema.columns WHERE "
        nullable += "table_name = 'users' AND column_name = 'password_hash'"
        assert _rows(url, nullable) == [("YES",)]
        constraints = {
            row[0]
            for row in _rows(
                url,
                "SELECT conname FROM pg_constraint WHERE conrelid = 'oauth_identities'::regclass",
            )
        }
        assert {
            "uq_oauth_identities_provider_subject",
            "uq_oauth_identities_user_provider",
            "ck_oauth_identities_provider",
            "ck_oauth_identities_subject_length",
        } <= constraints

        google_only, normal = uuid.uuid4(), uuid.uuid4()
        insert = (
            "INSERT INTO users (id, email, password_hash, email_verified_at) "
            "VALUES (:id, :email, :hash, now())"
        )
        _rows(url, insert, id=google_only, email="google-only@example.com", hash=None)
        _rows(url, insert, id=normal, email="normal@example.com", hash=KEPT_HASH)
        _rows(
            url,
            "INSERT INTO oauth_identities (user_id, provider, subject, email_at_link) "
            "VALUES (:u, 'google', 'sub-1', 'google-only@example.com')",
            u=google_only,
        )
        # One Google account per user, one user per Google account, and only Google for now.
        insert_identity = (
            "INSERT INTO oauth_identities (user_id, provider, subject, email_at_link) "
            "VALUES (:u, :p, :s, 'x@example.com')"
        )
        for user_id, provider, subject in (
            (google_only, "google", "sub-2"),
            (normal, "google", "sub-1"),
            (normal, "facebook", "sub-3"),
        ):
            with pytest.raises(Exception, match="oauth_identities"):
                _rows(url, insert_identity, u=user_id, p=provider, s=subject)

        command.downgrade(config, f"{GOOGLE_REVISION}-1")

        tables = {row[0] for row in _rows(url, "SELECT tablename FROM pg_tables")}
        assert "oauth_identities" not in tables
        assert _rows(url, nullable) == [("NO",)]
        hashes = dict(_rows(url, "SELECT email, password_hash FROM users"))
        assert hashes["normal@example.com"] == KEPT_HASH
        locked_out = hashes["google-only@example.com"]
        assert locked_out.startswith("$argon2id$")
        # Nobody can guess their way into the account the downgrade had to give a hash.
        assert verify_password(password="", password_hash=locked_out) is False
        assert verify_password(password="google-only", password_hash=locked_out) is False

        command.upgrade(config, "head")
        assert _rows(url, nullable) == [("YES",)]
        assert "oauth_identities" in {
            row[0] for row in _rows(url, "SELECT tablename FROM pg_tables")
        }

    os.environ.pop("DATABASE_URL", None)
    get_settings.cache_clear()
