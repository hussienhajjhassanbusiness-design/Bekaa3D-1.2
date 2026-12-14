import re
from typing import Any

import httpx
import structlog

from app.integrations.email.errors import (
    EmailRateLimitedError,
    EmailSendError,
    PermanentEmailError,
)
from app.integrations.email.ports import EmailProviderPort
from app.integrations.email.rendering import render_email

logger = structlog.get_logger()

API_URL = "https://api.resend.com/emails"
_ERROR_NAME = re.compile(r"^[a-z_]{1,64}$")
# Resend's 429 names for a spent allowance, against a per-second rate limit.
_QUOTA_ERRORS = {"daily_quota_exceeded": "daily", "monthly_quota_exceeded": "monthly"}
DEFAULT_RETRY_AFTER_SECONDS = 60
MAX_RETRY_AFTER_SECONDS = 3_600


class ResendEmailProvider(EmailProviderPort):
    """Sends through Resend's HTTPS API (port 443, so a host that blocks port 25 does not
    matter). One request per message, no retries here: the outbox is the only retry
    mechanism, with its own backoff and attempt limit.

    Nothing from the request or the response body is ever put in an exception or a log
    line - only the status code and Resend's error *name* - so the raw verification token,
    the recipient's message and the API key cannot leak through an error."""

    def __init__(
        self,
        *,
        api_key: str,
        from_address: str,
        from_name: str,
        reply_to: str | None,
        frontend_base_url: str,
        timeout_seconds: float,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._api_key = api_key
        self._sender = f"{from_name} <{from_address}>" if from_name else from_address
        self._reply_to = reply_to
        self._frontend_base_url = frontend_base_url
        self._timeout = httpx.Timeout(timeout_seconds, connect=min(timeout_seconds, 5.0))
        self._transport = transport

    async def send(
        self,
        *,
        to: str,
        template: str,
        payload: dict[str, Any],
        idempotency_key: str | None = None,
    ) -> None:
        rendered = render_email(template, payload, frontend_base_url=self._frontend_base_url)
        if rendered.fallback:
            await logger.awarning("email_template_fallback", template=template)

        body: dict[str, Any] = {
            "from": self._sender,
            "to": [to],
            "subject": rendered.subject,
            "text": rendered.text,
            "html": rendered.html,
        }
        if self._reply_to:
            body["reply_to"] = [self._reply_to]
        headers = {"Authorization": f"Bearer {self._api_key}", "User-Agent": "bekaa3d-backend"}
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key

        try:
            async with httpx.AsyncClient(timeout=self._timeout, transport=self._transport) as http:
                response = await http.post(API_URL, json=body, headers=headers)
        except httpx.HTTPError as exc:
            # The class name only: str(exc) can echo the URL or a proxy's reply.
            raise EmailSendError(f"resend request failed: {type(exc).__name__}") from None

        if response.is_success:
            await logger.ainfo(
                "email_sent",
                template=template,
                recipient_domain=to.rpartition("@")[2].lower(),
                provider_id=_message_id(response),
            )
            return

        status = response.status_code
        name = _error_name(response)
        message = f"resend http {status} ({name})"
        if status == 429:
            raise EmailRateLimitedError(
                message, quota=_QUOTA_ERRORS.get(name), retry_after_seconds=_retry_after(response)
            )
        # 4xx other than these will fail identically on every retry (bad recipient, bad
        # payload). 401/403 (a wrong key, a domain not yet verified) and 409 (a concurrent
        # request with the same idempotency key) can heal, and 5xx are transient.
        if 400 <= status < 500 and status not in (401, 403, 409):
            raise PermanentEmailError(message)
        raise EmailSendError(message)


def _error_name(response: httpx.Response) -> str:
    try:
        name = response.json().get("name")
    except (ValueError, AttributeError):
        return "unknown"
    return name if isinstance(name, str) and _ERROR_NAME.match(name) else "unknown"


def _retry_after(response: httpx.Response) -> int:
    """`Retry-After` in seconds, bounded; an HTTP date or garbage gets the default."""
    try:
        seconds = int(response.headers.get("retry-after", ""))
    except ValueError:
        return DEFAULT_RETRY_AFTER_SECONDS
    return min(max(seconds, 1), MAX_RETRY_AFTER_SECONDS)


def _message_id(response: httpx.Response) -> str | None:
    try:
        value = response.json().get("id")
    except (ValueError, AttributeError):
        return None
    return value if isinstance(value, str) and len(value) <= 64 else None
