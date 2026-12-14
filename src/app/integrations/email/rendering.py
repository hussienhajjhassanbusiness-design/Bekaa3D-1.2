"""Turns an outbox row (template name + payload) into a subject, a plain-text body and a
simple HTML body.

Rules that hold for every template:
- Every link is built here from FRONTEND_BASE_URL, never read out of the payload (the
  verification and reset links are rebuilt from the token). Only the two token emails carry
  a token, in the URL fragment (docs/notification-contract.md "Links in emails").
- Every payload value that reaches the HTML is escaped; ids that go into a link must parse
  as UUIDs first.
- A template nobody has written yet still gets a clean, generic email (`fallback=True`)
  rather than a failure: the customer is told something happened and where to look.
"""

import html
import re
import uuid
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import quote, urlparse
from zoneinfo import ZoneInfo

from app.integrations.email.errors import PermanentEmailError

BRAND = "Bekaa3D"
STORE_TIMEZONE = ZoneInfo("Asia/Beirut")
_CONTROL = re.compile(r"[\x00-\x1f\x7f]+")


@dataclass(frozen=True)
class RenderedEmail:
    subject: str
    text: str
    html: str
    fallback: bool = False


@dataclass(frozen=True)
class Action:
    label: str
    url: str


@dataclass(frozen=True)
class Content:
    subject: str
    heading: str
    paragraphs: Sequence[str]
    facts: Sequence[tuple[str, str]] = ()
    action: Action | None = None
    notes: Sequence[str] = ()


@dataclass(frozen=True)
class _Site:
    base: str  # no trailing slash

    @property
    def host(self) -> str:
        return urlparse(self.base).netloc or self.base

    def url(self, path: str) -> str:
        return f"{self.base}{path}"


# ---- value helpers -------------------------------------------------------------------------


def _one_line(value: str) -> str:
    return _CONTROL.sub(" ", value).strip()


def _text(value: Any) -> str | None:
    if value is None or isinstance(value, dict | list):
        return None
    cleaned = _one_line(str(value))
    return cleaned or None


def _uuid(value: Any) -> str | None:
    try:
        return str(uuid.UUID(str(value)))
    except (ValueError, AttributeError, TypeError):
        return None


def _money(cents: Any, currency: Any) -> str | None:
    if isinstance(cents, bool) or not isinstance(cents, int):
        return None
    try:
        amount = (Decimal(cents) / 100).quantize(Decimal("0.01"))
    except InvalidOperation:
        return None
    unit = _text(currency)
    return f"{amount:,.2f} {unit}" if unit else f"{amount:,.2f}"


def _when(value: Any, *, with_time: bool) -> str | None:
    raw = _text(value)
    if raw is None:
        return None
    try:
        moment = datetime.fromisoformat(raw)
    except ValueError:
        return raw
    if moment.tzinfo is not None:
        moment = moment.astimezone(STORE_TIMEZONE)
    if with_time:
        return f"{moment:%d %b %Y, %H:%M} (Beirut time)"
    return f"{moment:%d %b %Y}"


def _facts(*pairs: tuple[str, str | None]) -> list[tuple[str, str]]:
    return [(label, value) for label, value in pairs if value]


_FULFILMENT = {"delivery": "Delivery", "pickup": "Pickup"}


def _fulfilment(payload: dict[str, Any]) -> str | None:
    return _FULFILMENT.get(str(payload.get("fulfillment_method")))


def _order_url(site: _Site, payload: dict[str, Any]) -> str:
    order_id = _uuid(payload.get("order_id"))
    return site.url(f"/account/orders/{order_id}") if order_id else site.url("/account/orders")


def _order_number(payload: dict[str, Any]) -> str:
    return _text(payload.get("order_number")) or "your order"


def _view_order(site: _Site, payload: dict[str, Any]) -> Action:
    return Action("View your order", _order_url(site, payload))


# ---- templates -----------------------------------------------------------------------------


def _verification_email(payload: dict[str, Any], site: _Site) -> Content:
    token = _text(payload.get("token"))
    if token is None:
        raise PermanentEmailError("verification_email has no token")
    url = site.url(f"/verify-email#token={quote(token, safe='')}")
    expires = _when(payload.get("expires_at"), with_time=True)
    return Content(
        subject=f"Verify your email address for {BRAND}",
        heading="Verify your email address",
        paragraphs=[
            f"Welcome to {BRAND}. Please confirm this email address so you can place orders.",
        ],
        action=Action("Verify email address", url),
        notes=[
            f"This link expires on {expires}." if expires else "This link expires in 24 hours.",
            "If you did not create an account, you can ignore this email.",
        ],
    )


def _password_reset_email(payload: dict[str, Any], site: _Site) -> Content:
    token = _text(payload.get("token"))
    if token is None:
        raise PermanentEmailError("password_reset_email has no token")
    url = site.url(f"/reset-password#token={quote(token, safe='')}")
    expires = _when(payload.get("expires_at"), with_time=True)
    return Content(
        subject=f"Reset your {BRAND} password",
        heading="Reset your password",
        paragraphs=["We received a request to reset the password of your account."],
        action=Action("Choose a new password", url),
        notes=[
            f"This link expires on {expires}." if expires else "This link expires in 1 hour.",
            "If you did not ask for this, ignore this email: your password will not change.",
        ],
    )


def _google_account_linked(payload: dict[str, Any], site: _Site) -> Content:
    when = _when(payload.get("linked_at"), with_time=True)
    return Content(
        subject=f"A Google account was connected to your {BRAND} account",
        heading="A Google account was connected",
        paragraphs=[
            f"Someone just used Continue with Google to sign in to your {BRAND} account, "
            "so that Google account can now be used to sign in to it.",
        ],
        facts=_facts(("When", when)),
        action=Action("Reset your password", site.url("/forgot-password")),
        notes=[
            "If this was you, there is nothing to do.",
            "If it was not you, reset your password now and contact us.",
        ],
    )


def _order_payment_confirmed(payload: dict[str, Any], site: _Site) -> Content:
    number = _order_number(payload)
    paragraphs = ["We have received your payment. Thank you for your order."]
    if note := _text(payload.get("delivery_fee_note")):
        paragraphs.append(note)
    return Content(
        subject=f"Payment received for order {number}",
        heading="Payment received",
        paragraphs=paragraphs,
        facts=_facts(
            ("Order", number),
            ("Total", _money(payload.get("total_cents"), payload.get("currency"))),
            ("Fulfilment", _fulfilment(payload)),
            ("Estimated dispatch", _when(payload.get("estimated_dispatch_at"), with_time=False)),
        ),
        action=_view_order(site, payload),
    )


def _order_checkout_expired(payload: dict[str, Any], site: _Site) -> Content:
    number = _order_number(payload)
    return Content(
        subject=f"Your checkout for order {number} has expired",
        heading="Checkout expired",
        paragraphs=[
            "The time to pay for this order ran out, so we released the items.",
            "If you paid after it expired, the payment will be refunded to you.",
            "You are welcome to place a new order whenever you like.",
        ],
        facts=_facts(("Order", number)),
        action=_view_order(site, payload),
    )


def _order_cash_placed(payload: dict[str, Any], site: _Site) -> Content:
    number = _order_number(payload)
    paragraphs = ["We have received your order. You will pay in cash."]
    if payload.get("pickup") is True:
        paragraphs.append("Pay when you collect your order.")
    if note := _text(payload.get("delivery_fee_note")):
        paragraphs.append(note)
    return Content(
        subject=f"We received your order {number}",
        heading="Order received",
        paragraphs=paragraphs,
        facts=_facts(
            ("Order", number),
            ("Amount due", _money(payload.get("amount_due_cents"), payload.get("currency"))),
            ("Fulfilment", _fulfilment(payload)),
            ("Estimated dispatch", _when(payload.get("estimated_dispatch_at"), with_time=False)),
        ),
        action=_view_order(site, payload),
    )


def _order_awaiting_payment(payload: dict[str, Any], site: _Site) -> Content:
    number = _order_number(payload)
    return Content(
        subject=f"We received your order {number}",
        heading="Order received",
        paragraphs=[
            "Thank you for your order. We will contact you shortly to arrange payment.",
        ],
        facts=_facts(
            ("Order", number),
            ("Total", _money(payload.get("total_cents"), payload.get("currency"))),
        ),
        action=_view_order(site, payload),
    )


def _order_refund_issued(payload: dict[str, Any], site: _Site) -> Content:
    number = _order_number(payload)
    return Content(
        subject=f"A refund was issued for order {number}",
        heading="Refund issued",
        paragraphs=[
            "We have issued a refund for your order.",
            "How long it takes to show up depends on how you paid.",
        ],
        facts=_facts(
            ("Order", number),
            ("Refund", _money(payload.get("amount_cents"), payload.get("currency"))),
        ),
        action=_view_order(site, payload),
    )


def _order_refund_cancelled(payload: dict[str, Any], site: _Site) -> Content:
    number = _order_number(payload)
    return Content(
        subject=f"A refund for order {number} was cancelled",
        heading="Refund cancelled",
        paragraphs=[
            "A refund we had issued for your order was cancelled.",
            "If you have questions, reply to this email and we will help.",
        ],
        facts=_facts(
            ("Order", number),
            ("Refund", _money(payload.get("amount_cents"), payload.get("currency"))),
        ),
        action=_view_order(site, payload),
    )


def _order_cancelled(payload: dict[str, Any], site: _Site) -> Content:
    """The administrator's message is shown as typed, on one line (ADR-043 R1)."""
    number = _order_number(payload)
    whole = payload.get("order_cancelled") is True
    paragraphs = [
        "We have cancelled your order." if whole else "We have cancelled part of your order."
    ]
    if message := _text(payload.get("message")):
        paragraphs.append(f"Reason: {message}")
    items = payload.get("items")
    rows = items if isinstance(items, list) else []
    names = [_text(row.get("product_name")) for row in rows if isinstance(row, dict)]
    return Content(
        subject=f"Order {number} was cancelled"
        if whole
        else f"Part of order {number} was cancelled",
        heading="Order cancelled" if whole else "Items cancelled",
        paragraphs=paragraphs,
        facts=_facts(
            ("Order", number),
            ("Cancelled", ", ".join(n for n in names if n) or None),
            ("Refund", _money(payload.get("refund_cents"), payload.get("currency"))),
            ("Amount due", _money(payload.get("amount_due_cents"), payload.get("currency"))),
        ),
        action=_view_order(site, payload),
    )


_ALERT_KINDS = {
    "manual_payment_due": "a payment to arrange",
    "manual_confirmation_due": "a payment to confirm",
    "late_capture": "a late payment",
    "stuck": "a stuck payment",
    "chargeback": "a chargeback",
    "chargeback_excess": "a chargeback over the balance",
    "refund_integrity": "a refund integrity problem",
    "provider_unavailable": "a payment provider problem",
    "provider_unreachable": "a payment provider problem",
    "provider_not_configured": "a payment provider problem",
}


def _admin_payment_alert(payload: dict[str, Any], site: _Site) -> Content:
    kind = _text(payload.get("kind")) or "alert"
    label = _ALERT_KINDS.get(kind, kind.replace("_", " "))
    return Content(
        subject=f"[{BRAND}] Payment alert: {label}",
        heading="Payment alert",
        paragraphs=[f"The payment system raised an alert: {label}. Open the payments view."],
        facts=_facts(
            ("Alert", kind),
            ("Order", _text(payload.get("order_number"))),
            ("Provider", _text(payload.get("provider"))),
            ("Reason", _text(payload.get("reason"))),
            ("Attempt status", _text(payload.get("attempt_status"))),
            (
                "Captured",
                _money(payload.get("captured_amount_cents"), payload.get("captured_currency")),
            ),
            (
                "Expected",
                _money(payload.get("expected_amount_cents"), payload.get("captured_currency")),
            ),
        ),
        action=Action("Open payments", site.url("/admin/payments")),
    )


def _admin_email_digest(payload: dict[str, Any], site: _Site) -> Content:
    """ADR-058 d4: the daily summary that replaced most alert emails; counts only."""
    waiting, alerts = (
        _count(payload.get("transfer_orders_waiting")),
        _count(payload.get("open_alerts")),
    )
    usage = (
        f"Emails this month: {_count(payload.get('emails_sent_this_month'))} / "
        f"{_count(payload.get('email_monthly_limit'))} · today: "
        f"{_count(payload.get('emails_sent_today'))} / {_count(payload.get('email_daily_limit'))}"
    )
    return Content(
        subject=f"[{BRAND}] Daily summary",
        heading="Daily summary",
        paragraphs=["What is waiting for you in the admin area today."],
        facts=_facts(
            ("Transfer orders waiting", str(waiting)),
            ("Open alerts", str(alerts)),
            ("Emails", usage),
        ),
        action=Action("Open the admin area", site.url("/admin")),
    )


def _count(value: Any) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else 0


def _generic(template: str, payload: dict[str, Any], site: _Site) -> Content:
    """Every template without its own wording yet (the follow-up in the VS-021 plan)."""
    if template == "order_stl_delivered":
        action = Action("View your digital files", site.url("/account/stl-files"))
    elif template.startswith("offer_"):
        offer_id = _uuid(payload.get("offer_id"))
        path = f"/account/offers/{offer_id}" if offer_id else "/account/offers"
        action = Action("View your offer", site.url(path))
    elif template.startswith("order_"):
        action = _view_order(site, payload)
    else:
        action = Action("Open your account", site.url("/account"))
    return Content(
        subject=f"An update on your {BRAND} account",
        heading="There is an update on your account",
        paragraphs=["Something changed on your account. Open it to see the details."],
        facts=_facts(("Order", _text(payload.get("order_number")))),
        action=action,
    )


_TEMPLATES: dict[str, Callable[[dict[str, Any], _Site], Content]] = {
    "verification_email": _verification_email,
    "password_reset_email": _password_reset_email,
    "google_account_linked": _google_account_linked,
    "order_payment_confirmed": _order_payment_confirmed,
    "order_checkout_expired": _order_checkout_expired,
    "order_cash_placed": _order_cash_placed,
    "order_awaiting_payment": _order_awaiting_payment,
    "order_refund_issued": _order_refund_issued,
    "order_refund_cancelled": _order_refund_cancelled,
    "order_cancelled": _order_cancelled,
    "admin_payment_alert": _admin_payment_alert,
    "admin_email_digest": _admin_email_digest,
}

DEDICATED_TEMPLATES = frozenset(_TEMPLATES)


# ---- layout --------------------------------------------------------------------------------


def _footer(site: _Site) -> list[str]:
    return [
        f"You are receiving this email because of activity on your account at {site.host}.",
        f"Privacy: {site.url('/privacy')}",
    ]


def _to_text(content: Content, site: _Site) -> str:
    lines = [content.heading, ""]
    for paragraph in content.paragraphs:
        lines += [paragraph, ""]
    if content.facts:
        lines += [f"{label}: {value}" for label, value in content.facts] + [""]
    if content.action:
        lines += [f"{content.action.label}:", content.action.url, ""]
    for note in content.notes:
        lines += [note, ""]
    lines += ["--", BRAND, *_footer(site)]
    return "\n".join(lines) + "\n"


def _to_html(content: Content, site: _Site) -> str:
    e = html.escape
    font = "font-family:Arial,Helvetica,sans-serif;"
    parts = [
        f'<h1 style="{font}font-size:22px;margin:0 0 16px;color:#111;">{e(content.heading)}</h1>'
    ]
    parts += [
        f'<p style="{font}font-size:15px;line-height:1.5;margin:0 0 14px;color:#222;">{e(p)}</p>'
        for p in content.paragraphs
    ]
    if content.facts:
        rows = "".join(
            f'<tr><td style="{font}font-size:14px;color:#555;padding:4px 16px 4px 0;">'
            f"{e(label)}</td>"
            f'<td style="{font}font-size:14px;color:#111;padding:4px 0;">{e(value)}</td></tr>'
            for label, value in content.facts
        )
        parts.append(f'<table role="presentation" style="margin:0 0 18px;">{rows}</table>')
    if content.action:
        url = e(content.action.url, quote=True)
        parts.append(
            f'<p style="margin:0 0 14px;"><a href="{url}" style="{font}font-size:15px;'
            "background:#111;color:#fff;text-decoration:none;padding:10px 18px;"
            f'border-radius:4px;display:inline-block;">{e(content.action.label)}</a></p>'
            f'<p style="{font}font-size:12px;color:#555;margin:0 0 18px;word-break:break-all;">'
            f'Or copy this link into your browser:<br><a href="{url}" style="color:#555;">'
            f"{e(content.action.url)}</a></p>"
        )
    parts += [
        f'<p style="{font}font-size:13px;line-height:1.5;margin:0 0 10px;color:#444;">{e(n)}</p>'
        for n in content.notes
    ]
    privacy = e(site.url("/privacy"), quote=True)
    footer = (
        f'<p style="{font}font-size:12px;color:#777;margin:24px 0 0;">'
        f"{e(BRAND)} &middot; You are receiving this email because of activity on your account "
        f'at {e(site.host)}. <a href="{privacy}" style="color:#777;">Privacy</a></p>'
    )
    body = "".join(parts)
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{e(content.subject)}</title></head>"
        '<body style="margin:0;padding:24px;background:#f4f4f4;">'
        '<div style="max-width:600px;margin:0 auto;background:#fff;padding:28px;'
        f'border-radius:6px;">{body}{footer}</div></body></html>'
    )


def render_email(
    template: str, payload: dict[str, Any], *, frontend_base_url: str
) -> RenderedEmail:
    """Raises PermanentEmailError only when a token email has no token (a producer bug)."""
    site = _Site(frontend_base_url.rstrip("/"))
    builder = _TEMPLATES.get(template)
    content = builder(payload, site) if builder else _generic(template, payload, site)
    return RenderedEmail(
        subject=_one_line(content.subject),
        text=_to_text(content, site),
        html=_to_html(content, site),
        fallback=builder is None,
    )
