"""The Resend adapter, with the HTTP layer replaced by httpx.MockTransport: no network."""

import json
from typing import Any

import httpx
import pytest

from app.integrations.email.errors import (
    EmailRateLimitedError,
    EmailSendError,
    PermanentEmailError,
)
from app.integrations.email.resend import API_URL, ResendEmailProvider

API_KEY = "re_test_key_do_not_leak"
TOKEN = "tok-SECRET-verification-token"
PAYLOAD: dict[str, Any] = {"token": TOKEN, "expires_at": "2026-12-08T10:00:00+00:00"}


def provider(handler: Any) -> ResendEmailProvider:
    return ResendEmailProvider(
        api_key=API_KEY,
        from_address="orders@bekaa3d.com",
        from_name="Bekaa3D",
        reply_to="bekaa3d.store@gmail.com",
        frontend_base_url="https://bekaa3d.com",
        timeout_seconds=10,
        transport=httpx.MockTransport(handler),
    )


async def send(p: ResendEmailProvider, **kw: Any) -> None:
    await p.send(to="buyer@example.com", template="verification_email", payload=PAYLOAD, **kw)


async def test_a_send_posts_the_rendered_message_with_the_idempotency_key() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"id": "msg_123"})

    await send(provider(handler), idempotency_key="outbox-row-id")

    (request,) = seen
    assert str(request.url) == API_URL
    assert request.headers["Authorization"] == f"Bearer {API_KEY}"
    assert request.headers["Idempotency-Key"] == "outbox-row-id"
    body = json.loads(request.content)
    assert body["from"] == "Bekaa3D <orders@bekaa3d.com>"
    assert body["to"] == ["buyer@example.com"]
    assert body["reply_to"] == ["bekaa3d.store@gmail.com"]
    assert body["subject"] == "Verify your email address for Bekaa3D"
    link = f"https://bekaa3d.com/verify-email#token={TOKEN}"
    assert link in body["text"]
    assert link in body["html"]


async def test_no_reply_to_or_idempotency_key_is_sent_when_not_configured() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"id": "x"})

    p = ResendEmailProvider(
        api_key=API_KEY,
        from_address="orders@bekaa3d.com",
        from_name="",
        reply_to=None,
        frontend_base_url="https://bekaa3d.com",
        timeout_seconds=10,
        transport=httpx.MockTransport(handler),
    )
    await send(p)

    assert "Idempotency-Key" not in seen[0].headers
    body = json.loads(seen[0].content)
    assert "reply_to" not in body
    assert body["from"] == "orders@bekaa3d.com"


@pytest.mark.parametrize("status", [429, 500, 502, 503, 401, 403, 409])
async def test_transient_and_fixable_failures_are_retryable(status: int) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"name": "rate_limit_exceeded", "message": TOKEN})

    with pytest.raises(EmailSendError) as caught:
        await send(provider(handler))

    assert not isinstance(caught.value, PermanentEmailError)
    assert str(status) in str(caught.value)


@pytest.mark.parametrize(
    ("name", "headers", "quota", "retry_after"),
    [
        ("daily_quota_exceeded", {}, "daily", 60),
        ("monthly_quota_exceeded", {}, "monthly", 60),
        ("rate_limit_exceeded", {"Retry-After": "7"}, None, 7),
        ("rate_limit_exceeded", {"Retry-After": "0"}, None, 1),
        ("rate_limit_exceeded", {"Retry-After": "86400"}, None, 3600),
        ("rate_limit_exceeded", {"Retry-After": "Wed, 21 Oct 2026 07:28:00 GMT"}, None, 60),
    ],
)
async def test_a_429_is_a_rate_limit_the_outbox_defers(
    name: str, headers: dict[str, str], quota: str | None, retry_after: int
) -> None:
    """ADR-058 d8: which allowance ran out, and a bounded wait, never the body's text."""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"name": name, "message": TOKEN}, headers=headers)

    with pytest.raises(EmailRateLimitedError) as caught:
        await send(provider(handler))

    assert (caught.value.quota, caught.value.retry_after_seconds) == (quota, retry_after)
    assert TOKEN not in str(caught.value)


@pytest.mark.parametrize("status", [400, 404, 422])
async def test_a_rejected_message_is_permanent(status: int) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"name": "validation_error", "message": "bad"})

    with pytest.raises(PermanentEmailError, match="validation_error"):
        await send(provider(handler))


@pytest.mark.parametrize(
    "error",
    [httpx.ConnectTimeout("t"), httpx.ReadTimeout("t"), httpx.ConnectError("c")],
)
async def test_timeouts_and_connection_errors_are_retryable(error: httpx.HTTPError) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise error

    with pytest.raises(EmailSendError) as caught:
        await send(provider(handler))

    assert not isinstance(caught.value, PermanentEmailError)
    assert type(error).__name__ in str(caught.value)


async def test_errors_never_carry_the_key_the_token_or_the_response_body() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        # A hostile or buggy body that echoes the request: the error must not repeat it.
        echoed = {"name": f"X{TOKEN}", "message": f"{TOKEN} {API_KEY}"}
        return httpx.Response(422, json=echoed)

    with pytest.raises(PermanentEmailError) as caught:
        await send(provider(handler))

    text = str(caught.value)
    assert TOKEN not in text
    assert API_KEY not in text
    assert "unknown" in text


async def test_a_non_json_error_body_is_survived() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(502, text="<html>bad gateway</html>")

    with pytest.raises(EmailSendError, match="502"):
        await send(provider(handler))


async def test_a_token_email_without_a_token_fails_permanently_without_a_request() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise AssertionError("nothing should be sent")

    with pytest.raises(PermanentEmailError):
        await provider(handler).send(
            to="buyer@example.com", template="verification_email", payload={}
        )


async def test_an_unwritten_template_is_still_sent_as_the_generic_email() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"id": "x"})

    await provider(handler).send(
        to="buyer@example.com", template="offer_accepted", payload={"offer_id": "not-a-uuid"}
    )

    body = json.loads(seen[0].content)
    assert body["subject"] == "An update on your Bekaa3D account"
    assert "https://bekaa3d.com/account/offers" in body["text"]
