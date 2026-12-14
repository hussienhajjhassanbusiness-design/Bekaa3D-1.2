"""Manual confirm's refusals, as a pure table (VS-024 plan 2.3 steps 1-3, D6, D7). Nothing
is written for any refusal; a differing amount is never recorded as a late capture. Only
the `manual` provider may omit the reference (ADR-049 d5)."""

from enum import StrEnum

from app.payments.domain.enums import PaymentProvider
from app.payments.domain.limits import REASON_MIN
from app.payments.domain.release import Capability


class ConfirmRefusal(StrEnum):
    CASH_PAYMENT = "cash_payment"  # 409 INVALID_STATE_TRANSITION
    STATUS_QUERY_AVAILABLE = "status_query_available"  # 409 MANUAL_CONFIRMATION_NOT_ALLOWED
    REFERENCE_REQUIRED = "reference_required"  # 422 PAYMENT_REFERENCE_REQUIRED
    REASON_REQUIRED = "reason_required"  # 422 CONFIRM_REASON_REQUIRED
    RECEIVED_VIA_REQUIRED = "received_via_required"  # 422 RECEIVED_VIA_REQUIRED
    RECEIVED_VIA_NOT_ALLOWED = "received_via_not_allowed"  # 422 RECEIVED_VIA_NOT_ALLOWED
    AMOUNT_MISMATCH = "amount_mismatch"  # 422 PAYMENT_AMOUNT_MISMATCH


def confirm_refusal(
    *,
    provider: PaymentProvider,
    capability: Capability,
    payment_amount_cents: int,
    typed_amount_cents: int,
    typed_currency: str,
    reference_given: bool,
    received_via_given: bool,
    reason_length: int = REASON_MIN,
) -> ConfirmRefusal | None:
    """First match wins; None means apply through `apply_result`. Only `manual` says how the
    money arrived, and must, and only it may leave out the reason (ADR-049 d15)."""
    if provider is PaymentProvider.CASH:
        return ConfirmRefusal.CASH_PAYMENT
    if capability is Capability.STATUS_QUERY:
        return ConfirmRefusal.STATUS_QUERY_AVAILABLE
    if not reference_given and provider is not PaymentProvider.MANUAL:
        return ConfirmRefusal.REFERENCE_REQUIRED
    if reason_length < REASON_MIN and provider is not PaymentProvider.MANUAL:
        return ConfirmRefusal.REASON_REQUIRED
    if received_via_given != (provider is PaymentProvider.MANUAL):
        if received_via_given:
            return ConfirmRefusal.RECEIVED_VIA_NOT_ALLOWED
        return ConfirmRefusal.RECEIVED_VIA_REQUIRED
    if typed_amount_cents != payment_amount_cents or typed_currency != "USD":
        return ConfirmRefusal.AMOUNT_MISMATCH
    return None


def second_transfer(
    *, provider: PaymentProvider, captured: bool, stored: str | None, typed: str | None
) -> bool:
    """A-01: a `manual` attempt holding money keeps its reference. Elsewhere a missing one is
    the checkout Tx2 crash, which confirm records (VS-024 Revision 5 item 1)."""
    if provider is not PaymentProvider.MANUAL:
        return False
    return captured and typed is not None and typed != stored


class CaptureRefusal(StrEnum):
    """Record-capture's refusals (VS-030 plan 3.6, Q5); nothing is written for any."""

    CASH_PAYMENT = "cash_payment"  # 409 INVALID_STATE_TRANSITION
    STATUS_QUERY_AVAILABLE = "status_query_available"  # 409 MANUAL_CONFIRMATION_NOT_ALLOWED
    REFERENCE_REQUIRED = "reference_required"  # 422 PAYMENT_REFERENCE_REQUIRED
    RECEIVED_VIA_REQUIRED = "received_via_required"  # 422 RECEIVED_VIA_REQUIRED
    RECEIVED_VIA_NOT_ALLOWED = "received_via_not_allowed"  # 422 RECEIVED_VIA_NOT_ALLOWED
    ALREADY_PAID = "already_paid"  # 409 INVALID_STATE_TRANSITION
    ALREADY_LATE_CAPTURED = "already_late_captured"  # 409 INVALID_STATE_TRANSITION
    USE_CONFIRM = "use_confirm"  # 409 INVALID_STATE_TRANSITION: a matching amount pays


def capture_refusal(
    *,
    provider: PaymentProvider,
    capability: Capability,
    reached_paid: bool,
    late_captured: bool,
    payment_amount_cents: int,
    typed_amount_cents: int,
    typed_currency: str,
    reference_given: bool,
    received_via_given: bool,
) -> CaptureRefusal | None:
    """First match wins; None means record the mismatch as a late capture. As at confirm,
    only `manual` says how the money arrived, and must (ADR-049 d15)."""
    if provider is PaymentProvider.CASH:
        return CaptureRefusal.CASH_PAYMENT
    if capability is Capability.STATUS_QUERY:
        return CaptureRefusal.STATUS_QUERY_AVAILABLE
    if not reference_given and provider is not PaymentProvider.MANUAL:
        return CaptureRefusal.REFERENCE_REQUIRED
    if received_via_given != (provider is PaymentProvider.MANUAL):
        if received_via_given:
            return CaptureRefusal.RECEIVED_VIA_NOT_ALLOWED
        return CaptureRefusal.RECEIVED_VIA_REQUIRED
    if reached_paid:
        return CaptureRefusal.ALREADY_PAID
    if late_captured:
        return CaptureRefusal.ALREADY_LATE_CAPTURED
    if typed_amount_cents == payment_amount_cents and typed_currency == "USD":
        return CaptureRefusal.USE_CONFIRM
    return None
