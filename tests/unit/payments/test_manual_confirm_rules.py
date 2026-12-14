"""Manual confirm's refusals (VS-024 plan 2.3 steps 1-3, 6.1): cash, a status-capable
provider, a missing reference off `manual` (ADR-049 d5), and any differing amount or
currency, which is never a late capture."""

import pytest

from app.payments.domain.enums import PaymentProvider
from app.payments.domain.manual import (
    CaptureRefusal,
    ConfirmRefusal,
    capture_refusal,
    confirm_refusal,
    second_transfer,
)
from app.payments.domain.release import Capability


def refuse(
    *,
    provider: PaymentProvider = PaymentProvider.MOCK,
    capability: Capability = Capability.NO_STATUS_QUERY,
    amount: int = 1000,
    currency: str = "USD",
    reference_given: bool = True,
    received_via_given: bool | None = None,
    reason_length: int = 10,
) -> ConfirmRefusal | None:
    via = provider is PaymentProvider.MANUAL if received_via_given is None else received_via_given
    return confirm_refusal(
        provider=provider,
        capability=capability,
        payment_amount_cents=1000,
        typed_amount_cents=amount,
        typed_currency=currency,
        reference_given=reference_given,
        received_via_given=via,
        reason_length=reason_length,
    )


@pytest.mark.parametrize("capability", list(Capability))
def test_a_cash_payment_is_refused_first(capability: Capability) -> None:
    refusal = refuse(provider=PaymentProvider.CASH, capability=capability, amount=1)
    assert refusal is ConfirmRefusal.CASH_PAYMENT


def test_a_status_capable_provider_is_reconciled_instead() -> None:
    refusal = refuse(capability=Capability.STATUS_QUERY, amount=1)
    assert refusal is ConfirmRefusal.STATUS_QUERY_AVAILABLE


@pytest.mark.parametrize(
    ("amount", "currency"), [(999, "USD"), (1001, "USD"), (0, "USD"), (1000, "EUR")]
)
@pytest.mark.parametrize("capability", [Capability.NO_STATUS_QUERY, Capability.NOT_CONFIGURED])
def test_a_differing_amount_or_currency_is_refused(
    amount: int, currency: str, capability: Capability
) -> None:
    refusal = refuse(capability=capability, amount=amount, currency=currency)
    assert refusal is ConfirmRefusal.AMOUNT_MISMATCH


@pytest.mark.parametrize("capability", [Capability.NO_STATUS_QUERY, Capability.NOT_CONFIGURED])
def test_the_exact_amount_in_usd_is_applied(capability: Capability) -> None:
    assert refuse(capability=capability) is None


@pytest.mark.parametrize("given", [True, False])
def test_only_manual_may_omit_the_reference(given: bool) -> None:
    manual = refuse(
        provider=PaymentProvider.MANUAL, capability=Capability.MANUAL, reference_given=given
    )
    assert manual is None
    other = refuse(reference_given=given)
    assert other is (None if given else ConfirmRefusal.REFERENCE_REQUIRED)


def test_a_missing_reference_is_refused_before_the_amount() -> None:
    assert refuse(amount=1, reference_given=False) is ConfirmRefusal.REFERENCE_REQUIRED
    manual = refuse(
        provider=PaymentProvider.MANUAL,
        capability=Capability.MANUAL,
        amount=1,
        reference_given=False,
    )
    assert manual is ConfirmRefusal.AMOUNT_MISMATCH


def test_manual_must_say_how_the_money_arrived_before_the_amount_is_checked() -> None:
    """ADR-049 d15: a `manual` confirm names Whish, OMT, a bank transfer or other."""
    manual = refuse(
        provider=PaymentProvider.MANUAL,
        capability=Capability.MANUAL,
        amount=1,
        received_via_given=False,
    )
    assert manual is ConfirmRefusal.RECEIVED_VIA_REQUIRED


@pytest.mark.parametrize("length", [0, 9])
def test_only_manual_may_leave_out_the_reason(length: int) -> None:
    """ADR-049 d15: another provider's confirm stays documented by a 10+ character reason."""
    assert refuse(reason_length=length) is ConfirmRefusal.REASON_REQUIRED
    assert refuse(reason_length=10) is None
    manual = refuse(provider=PaymentProvider.MANUAL, capability=Capability.MANUAL, reason_length=0)
    assert manual is None


def test_only_manual_records_how_the_money_arrived() -> None:
    assert refuse(amount=1, received_via_given=True) is ConfirmRefusal.RECEIVED_VIA_NOT_ALLOWED
    cash = refuse(provider=PaymentProvider.CASH, received_via_given=True)
    assert cash is ConfirmRefusal.CASH_PAYMENT


# --- Record-capture (VS-030 plan 3.6, Q5): a mismatch only, on an attempt never paid -------

R = CaptureRefusal


def capture(
    *,
    provider: PaymentProvider = PaymentProvider.MOCK,
    capability: Capability = Capability.NO_STATUS_QUERY,
    reached_paid: bool = False,
    late_captured: bool = False,
    amount: int = 1200,
    currency: str = "USD",
    reference_given: bool = True,
    received_via_given: bool | None = None,
) -> CaptureRefusal | None:
    via = provider is PaymentProvider.MANUAL if received_via_given is None else received_via_given
    return capture_refusal(
        provider=provider,
        capability=capability,
        reached_paid=reached_paid,
        late_captured=late_captured,
        payment_amount_cents=1000,
        typed_amount_cents=amount,
        typed_currency=currency,
        reference_given=reference_given,
        received_via_given=via,
    )


def test_record_capture_on_manual_must_say_how_the_money_arrived() -> None:
    """ADR-049 d15: the same rule as confirm, checked before the payment's state."""
    manual = capture(
        provider=PaymentProvider.MANUAL,
        capability=Capability.MANUAL,
        reached_paid=True,
        received_via_given=False,
    )
    assert manual is R.RECEIVED_VIA_REQUIRED
    assert capture(reached_paid=True, received_via_given=True) is R.RECEIVED_VIA_NOT_ALLOWED
    cash = capture(provider=PaymentProvider.CASH, received_via_given=True)
    assert cash is R.CASH_PAYMENT


def test_record_capture_refusals_in_order() -> None:
    assert capture() is None
    assert capture(amount=1000, currency="LBP") is None  # the currency differs
    assert capture(provider=PaymentProvider.CASH, capability=Capability.STATUS_QUERY) is (
        R.CASH_PAYMENT
    )
    assert capture(capability=Capability.STATUS_QUERY) is R.STATUS_QUERY_AVAILABLE
    assert capture(reached_paid=True, reference_given=False) is R.REFERENCE_REQUIRED
    manual = capture(
        provider=PaymentProvider.MANUAL, capability=Capability.MANUAL, reference_given=False
    )
    assert manual is None
    assert capture(reached_paid=True, late_captured=True) is R.ALREADY_PAID
    assert capture(late_captured=True) is R.ALREADY_LATE_CAPTURED
    assert capture(amount=1000) is R.USE_CONFIRM


@pytest.mark.parametrize(
    ("captured", "stored", "typed", "refused"),
    [
        (True, None, None, False),
        (True, "WH-1", None, False),
        (True, "WH-1", "WH-1", False),
        (True, "WH-1", "WH-2", True),
        (True, None, "WH-2", True),  # paid without one: a new reference is another transfer
        (False, None, "WH-2", False),
        (False, "WH-1", "WH-2", False),  # not captured: the reference check decides (409)
    ],
)
def test_a_manual_attempt_holding_money_keeps_its_reference(
    captured: bool, stored: str | None, typed: str | None, refused: bool
) -> None:
    """VS-050 audit A-01: same or no reference is a no-op; another is a second transfer."""
    found = second_transfer(
        provider=PaymentProvider.MANUAL, captured=captured, stored=stored, typed=typed
    )
    assert found is refused


def test_another_provider_may_record_its_missing_reference_once_paid() -> None:
    """The checkout Tx2 crash: a paid attempt without its provider reference gets it here."""
    found = second_transfer(provider=PaymentProvider.MOCK, captured=True, stored=None, typed="r")
    assert found is False
