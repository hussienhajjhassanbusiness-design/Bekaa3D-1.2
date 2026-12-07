"""`python -m app.cli send-test-email`: the real provider is replaced, nothing is sent."""

from typing import Any

import pytest

from app import cli
from app.core.config import Settings
from app.integrations.email.errors import EmailSendError
from app.integrations.email.ports import EmailProviderPort


def _settings(**overrides: Any) -> Settings:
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


class _Recording(EmailProviderPort):
    def __init__(self, error: Exception | None = None) -> None:
        self.sent: list[dict[str, Any]] = []
        self._error = error

    async def send(
        self,
        *,
        to: str,
        template: str,
        payload: dict[str, Any],
        idempotency_key: str | None = None,
    ) -> None:
        if self._error:
            raise self._error
        self.sent.append({"to": to, "template": template, "payload": payload})


async def test_it_sends_the_verification_email_with_a_dummy_token(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    provider = _Recording()
    monkeypatch.setattr(cli, "get_settings", lambda: _settings(email_provider="resend"))
    monkeypatch.setattr(cli, "get_email_provider", lambda settings: provider)

    assert await cli.send_test_email("me@example.com") == cli.EXIT_OK

    (sent,) = provider.sent
    assert sent["to"] == "me@example.com"
    assert sent["template"] == "verification_email"
    assert sent["payload"]["token"] == "TEST-ONLY-NOT-A-REAL-TOKEN"
    assert "accepted" in capsys.readouterr().out


async def test_a_failed_send_is_reported_without_a_traceback(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(cli, "get_settings", lambda: _settings(email_provider="resend"))
    monkeypatch.setattr(
        cli, "get_email_provider", lambda s: _Recording(EmailSendError("resend http 403 (x)"))
    )

    assert await cli.send_test_email("me@example.com") == cli.EXIT_REFUSED
    assert "resend http 403" in capsys.readouterr().err


async def test_a_bad_email_configuration_is_refused_with_the_reason(
    capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    broken = _settings(environment="production", email_provider="console")
    monkeypatch.setattr(cli, "get_settings", lambda: broken)

    assert await cli.send_test_email("me@example.com") == cli.EXIT_REFUSED
    assert "EMAIL_PROVIDER=console" in capsys.readouterr().err
