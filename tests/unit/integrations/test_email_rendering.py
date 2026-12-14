"""Rendering: every template the application enqueues produces a clean email."""

import re
import uuid
from pathlib import Path
from typing import Any

import pytest

from app.integrations.email.errors import PermanentEmailError
from app.integrations.email.rendering import DEDICATED_TEMPLATES, render_email

BASE = "https://bekaa3d.com"
SRC = Path(__file__).resolve().parents[3] / "src" / "app"
ORDER_ID = str(uuid.uuid4())
OFFER_ID = str(uuid.uuid4())

# Representative payloads, from docs/notification-contract.md and the producers.
PAYLOADS: dict[str, dict[str, Any]] = {
    "verification_email": {"token": "abc-DEF_123", "expires_at": "2026-12-08T10:00:00+00:00"},
    "password_reset_email": {"token": "xyz-789_Q", "expires_at": "2026-12-07T11:00:00+00:00"},
    "google_account_linked": {"linked_at": "2026-12-14T09:30:00+00:00"},
    "order_payment_confirmed": {
        "order_id": ORDER_ID,
        "order_number": "BK-1001",
        "total_cents": 12550,
        "currency": "USD",
        "fulfillment_method": "delivery",
        "estimated_dispatch_at": "2026-12-12T09:00:00+00:00",
        "delivery_fee_note": "The delivery fee is paid to the courier on delivery.",
    },
    "order_checkout_expired": {"order_id": ORDER_ID, "order_number": "BK-1001"},
    "order_cash_placed": {
        "order_id": ORDER_ID,
        "order_number": "BK-1001",
        "amount_due_cents": 4000,
        "currency": "USD",
        "fulfillment_method": "pickup",
        "estimated_dispatch_at": None,
        "delivery_fee_note": None,
        "pickup": True,
    },
    "order_awaiting_payment": {
        "order_id": ORDER_ID,
        "order_number": "BK-1001",
        "total_cents": 999,
        "currency": "USD",
    },
    "order_refund_issued": {
        "order_id": ORDER_ID,
        "order_number": "BK-1001",
        "refund_id": str(uuid.uuid4()),
        "amount_cents": 500,
        "currency": "USD",
    },
    "order_refund_cancelled": {
        "order_id": ORDER_ID,
        "order_number": "BK-1001",
        "refund_id": str(uuid.uuid4()),
        "amount_cents": 500,
        "currency": "USD",
    },
    "admin_payment_alert": {
        "kind": "manual_payment_due",
        "payment_id": str(uuid.uuid4()),
        "order_id": ORDER_ID,
        "order_number": "BK-1001",
        "provider": "manual",
    },
    "admin_email_digest": {
        "day": "2026-12-12",
        "transfer_orders_waiting": 2,
        "open_alerts": 1,
        "emails_sent_this_month": 812,
        "email_monthly_limit": 1000,
        "emails_sent_today": 31,
        "email_daily_limit": 100,
    },
    "order_stl_delivered": {"order_id": ORDER_ID, "order_number": "BK-1001", "item_id": "i"},
    "order_cancelled": {
        "order_id": ORDER_ID,
        "order_number": "BK-1001",
        "items": [{"item_id": str(uuid.uuid4()), "product_name": "Vase"}],
        "order_cancelled": True,
        "amount_due_cents": None,
        "refund_cents": 2500,
        "currency": "USD",
        "message": "The filament colour you chose is discontinued.",
    },
    "offer_countered": {"offer_id": OFFER_ID, "product_name": "Vase"},
    "offer_accepted": {"offer_id": OFFER_ID},
    "offer_rejected": {"offer_id": OFFER_ID},
    "offer_expiring_soon": {"offer_id": OFFER_ID},
}


def _templates_in_the_code() -> set[str]:
    """Every outbox template name the application can enqueue, found by reading the source:
    a new `*_TEMPLATE = "..."` constant or `template="..."` argument that nobody added a
    payload for here fails this suite instead of failing in production."""
    names: set[str] = set()
    constant = re.compile(r'^[A-Z_]*TEMPLATE\s*=\s*"([a-z_]+)"', re.MULTILINE)
    literal = re.compile(r'template="([a-z_]+)"')
    for path in SRC.rglob("*.py"):
        if "integrations" in path.parts:
            continue
        source = path.read_text(encoding="utf-8")
        names.update(constant.findall(source))
        names.update(literal.findall(source))
    return names


def test_every_template_in_the_code_renders_without_error() -> None:
    found = _templates_in_the_code()
    assert {"verification_email", "password_reset_email", "order_payment_confirmed"} <= found
    assert found <= set(PAYLOADS), f"add a payload for: {sorted(found - set(PAYLOADS))}"
    for name in found:
        rendered = render_email(name, PAYLOADS[name], frontend_base_url=BASE)
        assert rendered.subject.strip(), name
        assert "\n" not in rendered.subject, name
        assert rendered.text.strip(), name
        assert rendered.html.startswith("<!doctype html>"), name


def test_the_dedicated_templates_are_the_two_token_emails_and_the_order_and_payment_ones() -> None:
    assert {
        "verification_email",
        "password_reset_email",
        "google_account_linked",
        "order_payment_confirmed",
        "order_checkout_expired",
        "order_cash_placed",
        "order_awaiting_payment",
        "order_refund_issued",
        "order_refund_cancelled",
        "order_cancelled",
        "admin_payment_alert",
        "admin_email_digest",
    } == DEDICATED_TEMPLATES
    for name in DEDICATED_TEMPLATES:
        assert not render_email(name, PAYLOADS[name], frontend_base_url=BASE).fallback, name
    assert render_email(
        "offer_accepted", PAYLOADS["offer_accepted"], frontend_base_url=BASE
    ).fallback


def test_every_link_starts_with_the_frontend_base_url_and_only_token_emails_have_a_token() -> None:
    for name, payload in PAYLOADS.items():
        rendered = render_email(name, payload, frontend_base_url="https://shop.example/")
        links = re.findall(r"https?://[^\s\"<]+", rendered.text)
        assert links, name
        assert all(link.startswith("https://shop.example/") for link in links), (name, links)
        has_token = "#token=" in rendered.text
        assert has_token == (name in {"verification_email", "password_reset_email"}), name


def test_verification_and_reset_links_use_the_fragment_and_the_frontend_routes() -> None:
    verify = render_email(
        "verification_email", PAYLOADS["verification_email"], frontend_base_url=BASE
    )
    reset = render_email(
        "password_reset_email", PAYLOADS["password_reset_email"], frontend_base_url=BASE
    )
    assert f"{BASE}/verify-email#token=abc-DEF_123" in verify.text
    assert f"{BASE}/verify-email#token=abc-DEF_123" in verify.html
    assert f"{BASE}/reset-password#token=xyz-789_Q" in reset.text
    assert "?token=" not in verify.text + reset.text


def test_a_payload_url_is_ignored_the_link_is_rebuilt_from_the_token() -> None:
    payload = {"token": "t0k", "verification_url": "https://evil.example/steal#token=t0k"}
    rendered = render_email("verification_email", payload, frontend_base_url=BASE)
    assert "evil.example" not in rendered.text + rendered.html
    assert f"{BASE}/verify-email#token=t0k" in rendered.text


def test_a_token_email_without_a_token_is_a_permanent_error() -> None:
    for name in ("verification_email", "password_reset_email"):
        with pytest.raises(PermanentEmailError):
            render_email(name, {}, frontend_base_url=BASE)


def test_html_escapes_payload_values_and_links_only_use_valid_ids() -> None:
    payload = {"order_id": '"><script>x</script>', "order_number": "<b>BK</b> & co"}
    rendered = render_email("order_checkout_expired", payload, frontend_base_url=BASE)
    assert "<script>" not in rendered.html
    assert "<b>BK</b>" not in rendered.html
    assert "&lt;b&gt;BK&lt;/b&gt; &amp; co" in rendered.html
    # An id that is not a UUID never reaches a URL: it falls back to the orders list.
    assert f"{BASE}/account/orders\n" in rendered.text
    assert "script" not in rendered.text.split("View your order:")[1]


def test_a_newline_in_a_value_cannot_reach_the_subject() -> None:
    rendered = render_email(
        "order_payment_confirmed",
        {"order_number": "BK-1\r\nBcc: attacker@example.com"},
        frontend_base_url=BASE,
    )
    assert "\n" not in rendered.subject
    assert "\r" not in rendered.subject


def test_order_emails_link_to_the_order_page_and_show_formatted_amounts() -> None:
    rendered = render_email(
        "order_payment_confirmed", PAYLOADS["order_payment_confirmed"], frontend_base_url=BASE
    )
    assert f"{BASE}/account/orders/{ORDER_ID}" in rendered.text
    assert "Total: 125.50 USD" in rendered.text
    assert "Fulfilment: Delivery" in rendered.text
    assert "Estimated dispatch: 12 Dec 2026" in rendered.text
    assert rendered.subject == "Payment received for order BK-1001"


def test_the_cancel_email_shows_the_administrators_message_on_one_line() -> None:
    """ADR-043 R1: the reason the administrator typed reaches the customer as typed."""
    payload = PAYLOADS["order_cancelled"] | {"message": "Out of <stock>\r\nBcc: x@example.com"}
    rendered = render_email("order_cancelled", payload, frontend_base_url=BASE)
    assert rendered.subject == "Order BK-1001 was cancelled"
    assert "Reason: Out of <stock> Bcc: x@example.com" in rendered.text
    assert "Out of &lt;stock&gt;" in rendered.html
    assert "Cancelled: Vase" in rendered.text
    assert "Refund: 25.00 USD" in rendered.text
    partial = render_email(
        "order_cancelled",
        PAYLOADS["order_cancelled"] | {"order_cancelled": False, "message": None},
        frontend_base_url=BASE,
    )
    assert partial.subject == "Part of order BK-1001 was cancelled"
    assert "Reason" not in partial.text


def test_missing_payload_fields_degrade_gracefully() -> None:
    rendered = render_email("order_payment_confirmed", {}, frontend_base_url=BASE)
    assert rendered.subject == "Payment received for order your order"
    assert f"{BASE}/account/orders" in rendered.text
    assert "None" not in rendered.text


def test_the_admin_alert_links_to_the_payments_view_without_customer_data() -> None:
    rendered = render_email(
        "admin_payment_alert", PAYLOADS["admin_payment_alert"], frontend_base_url=BASE
    )
    assert f"{BASE}/admin/payments" in rendered.text
    assert rendered.subject == "[Bekaa3D] Payment alert: a payment to arrange"


def test_the_digest_states_the_counts_and_the_usage_line_and_links_to_the_admin() -> None:
    rendered = render_email(
        "admin_email_digest", PAYLOADS["admin_email_digest"], frontend_base_url=BASE
    )
    assert rendered.subject == "[Bekaa3D] Daily summary"
    assert "Transfer orders waiting" in rendered.text and "Open alerts" in rendered.text
    assert "Emails this month: 812 / 1000 · today: 31 / 100" in rendered.text
    assert f"{BASE}/admin" in rendered.text


def test_every_email_has_both_parts_and_the_brand() -> None:
    for name, payload in PAYLOADS.items():
        rendered = render_email(name, payload, frontend_base_url=BASE)
        assert "Bekaa3D" in rendered.text, name
        assert "Bekaa3D" in rendered.html, name
        assert f"{BASE}/privacy" in rendered.text, name
