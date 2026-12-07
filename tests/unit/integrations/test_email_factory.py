"""Which email settings work, which refuse, and what /health/ready says about them."""

from types import SimpleNamespace
from typing import Any

import pytest

from app.api.health import readiness
from app.core.config import Settings
from app.integrations.email.config_check import email_config_problem
from app.integrations.email.console import ConsoleEmailProvider
from app.integrations.email.errors import EmailConfigurationError
from app.integrations.email.factory import get_email_provider
from app.integrations.email.resend import ResendEmailProvider


def settings(**overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "database_url": "postgresql+asyncpg://x/x",
        "redis_url": "redis://x",
        "jwt_signing_key": "x",
        "csrf_secret": "x",
        "ip_hash_salt": "x",
        "phone_hash_salt": "x",
        "mfa_secret_key": "x",
        "_env_file": None,
    }
    return Settings(**(values | overrides))


RESEND = {
    "email_provider": "resend",
    "email_provider_key": "re_abc",
    "email_from": "orders@bekaa3d.com",
}


def test_console_is_fine_outside_production() -> None:
    assert isinstance(get_email_provider(settings()), ConsoleEmailProvider)


def test_production_refuses_console_unless_allowed() -> None:
    prod = {"environment": "production", "email_provider": "console"}
    with pytest.raises(EmailConfigurationError, match="drops every email"):
        get_email_provider(settings(**prod))
    allowed = settings(**prod, email_allow_console_in_production=True)
    assert isinstance(get_email_provider(allowed), ConsoleEmailProvider)


def test_resend_builds_a_provider() -> None:
    provider = get_email_provider(settings(environment="production", **RESEND))
    assert isinstance(provider, ResendEmailProvider)


def test_an_unknown_provider_is_not_implemented() -> None:
    with pytest.raises(NotImplementedError):
        get_email_provider(settings(email_provider="smtp"))


@pytest.mark.parametrize(
    ("override", "fragment"),
    [
        ({"email_provider_key": ""}, "EMAIL_PROVIDER_KEY"),
        ({"email_provider_key": "   "}, "EMAIL_PROVIDER_KEY"),
        ({"email_from": "no-reply@example.com"}, "placeholder"),
        ({"email_from": "Bekaa3D <orders@bekaa3d.com>"}, "bare address"),
        ({"email_from": "orders"}, "bare address"),
        ({"email_from_name": 'Bad"\nName'}, "EMAIL_FROM_NAME"),
        ({"email_reply_to": "not-an-address"}, "EMAIL_REPLY_TO"),
        ({"email_timeout_seconds": 0}, "EMAIL_TIMEOUT_SECONDS"),
    ],
)
def test_resend_refuses_incomplete_or_unsafe_settings(
    override: dict[str, Any], fragment: str
) -> None:
    broken = settings(**(RESEND | override))
    with pytest.raises(EmailConfigurationError, match=fragment):
        get_email_provider(broken)


def test_the_problem_text_never_contains_the_key() -> None:
    problem = email_config_problem(settings(**(RESEND | {"email_from": "bad"})))
    assert problem is not None
    assert "re_abc" not in problem


def test_the_key_is_hidden_from_the_settings_repr() -> None:
    assert "re_abc" not in repr(settings(**RESEND))


class _Probe:
    def connect(self) -> "_Probe":
        return self

    async def __aenter__(self) -> "_Probe":
        return self

    async def __aexit__(self, *exc: object) -> None:
        return None

    async def execute(self, *_: object) -> None:
        return None

    async def ping(self) -> bool:
        return True


def _request() -> Any:
    probe = _Probe()
    state = SimpleNamespace(db_engine=SimpleNamespace(connect=probe.connect), redis=probe)
    return SimpleNamespace(app=SimpleNamespace(state=state))


@pytest.mark.parametrize(
    ("overrides", "expected"),
    [
        ({}, "console"),
        ({"environment": "production"}, "misconfigured"),
        ({"environment": "production", **RESEND}, "ok"),
        ({"environment": "production", **(RESEND | {"email_provider_key": ""})}, "misconfigured"),
    ],
)
async def test_readiness_reports_the_email_status_without_failing(
    monkeypatch: pytest.MonkeyPatch, overrides: dict[str, Any], expected: str
) -> None:
    monkeypatch.setattr("app.api.health.get_settings", lambda: settings(**overrides))
    body = await readiness(_request())
    assert body.email == expected
    assert body.status == "ok"
