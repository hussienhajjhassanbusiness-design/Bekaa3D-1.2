"""VS-051: Continue with Google is off unless the flag AND both credentials are set."""

import pytest
from pydantic import SecretStr

from app.core.config import Settings

BASE = {
    "database_url": "postgresql://x",
    "redis_url": "redis://x",
    "jwt_signing_key": "k",
    "csrf_secret": "c",
    "ip_hash_salt": "s",
    "phone_hash_salt": "p",
    "mfa_secret_key": "m",
}


def _settings(**extra: object) -> Settings:
    return Settings(_env_file=None, **BASE, **extra)  # type: ignore[arg-type]


def test_it_is_off_by_default_so_production_needs_no_new_variable() -> None:
    settings = _settings()
    assert settings.google_oauth_enabled is False
    assert settings.google_login_available is False
    assert settings.google_login_misconfigured is False


def test_it_is_on_with_the_flag_and_both_credentials() -> None:
    settings = _settings(
        google_oauth_enabled=True, google_client_id="id", google_client_secret=SecretStr("s")
    )
    assert settings.google_login_available is True
    assert settings.google_login_misconfigured is False


@pytest.mark.parametrize(
    ("client_id", "secret"), [("", "s"), ("id", ""), ("", ""), ("  ", "s"), ("id", "  ")]
)
def test_the_flag_without_a_credential_is_off_and_reported(client_id: str, secret: str) -> None:
    settings = _settings(
        google_oauth_enabled=True,
        google_client_id=client_id,
        google_client_secret=SecretStr(secret),
    )
    assert settings.google_login_available is False
    assert settings.google_login_misconfigured is True


def test_credentials_without_the_flag_stay_off() -> None:
    settings = _settings(google_client_id="id", google_client_secret=SecretStr("s"))
    assert settings.google_login_available is False
    assert settings.google_login_misconfigured is False


def test_the_secret_never_appears_in_a_repr() -> None:
    settings = _settings(google_client_secret=SecretStr("super-secret-value"))
    assert "super-secret-value" not in repr(settings)
