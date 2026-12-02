"""Refund use cases (VS-030 plan 3.3, 3.5): create, the late-capture obligation, settle,
fail, reissue and void, each in the caller's one transaction. Lock order (plan 8.1): orders,
its lines by id, the order's payments by id, then the refund."""

from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from uuid import UUID

import structlog

from app.ordering.public import LockedOrder, OrderItemStatus, OrderStatus, RefundFacts
from app.payments.application.ports import (
    ChargebackStore,
    PaymentAlerts,
    PaymentStore,
    RefundNotices,
    RefundOrders,
    RefundStore,
)
from app.payments.domain.enums import RefundKind, RefundStatus
from app.payments.domain.exceptions import (
    OrderNotPaidError,
    RefundNotFoundError,
    RefundRefusedError,
)
from app.payments.domain.payments import Payment
from app.payments.domain.refunds import (
    ItemFact,
    Ledger,
    LineFact,
    NewRefund,
    PaymentFact,
    Refund,
    RefundAction,
    cancellation_items,
    check_order_totals,
    check_request,
    late_capture_amount,
    line_balances,
    lines_becoming_refunded,
    lines_reopened_by_void,
    paid_payment,
    payment_balance,
    payment_status,
    refund_facts,
    refund_step,
)
from app.platform.application.ports import AuditWriter

logger = structlog.get_logger()

# Q7: the "refund issued" notice goes out at creation for these kinds only.
NOTICE_KINDS = frozenset({RefundKind.ADMIN, RefundKind.CANCELLATION})


@dataclass(frozen=True)
class RefundDeps:
    orders: RefundOrders
    payments: PaymentStore
    refunds: RefundStore
    audit: AuditWriter
    notices: RefundNotices
    chargebacks: ChargebackStore
    alerts: PaymentAlerts


@dataclass(frozen=True)
class AuditContext:
    actor_user_id: UUID
    request_id: str | None = None
    ip_hash: str | None = None


@dataclass(frozen=True)
class RefundOutcome:
    refund_id: UUID
    changed: bool  # False: an idempotent repeat, nothing written
    order_status: OrderStatus | None = None


@dataclass(frozen=True)
class _Locked:
    """Ranks 1-3 held; the refund rows were read after them."""

    order: LockedOrder
    paid: Payment
    ledger: Ledger


async def _lock(deps: RefundDeps, order_id: UUID, *, check_totals: bool = True) -> _Locked:
    """`check_totals` False only for settle: it records a payout already made, moves no money."""
    locked = await deps.orders.lock(order_id)  # ranks 1 and 2
    if locked is None:
        raise RefundNotFoundError(f"order {order_id} does not exist")
    return await _hold(deps, locked, check_totals=check_totals)


async def _hold(deps: RefundDeps, locked: LockedOrder, *, check_totals: bool = True) -> _Locked:
    """Rank 3 and the ledger, for an order whose ranks 1 and 2 the caller holds."""
    order_id = locked.order.id
    attempts = await deps.payments.lock_for_order(order_id)  # rank 3, by id
    facts = {
        p.id: PaymentFact(p.id, p.provider, p.status, p.amount_cents, p.currency) for p in attempts
    }
    paid_fact = paid_payment(facts.values())
    if paid_fact is None:
        raise OrderNotPaidError(f"order {order_id} has no payment that reached paid")
    paid = next(p for p in attempts if p.id == paid_fact.id)
    rows = await deps.refunds.for_order(order_id)  # after rank 1: every writer holds it
    ledger = Ledger(
        order_total_cents=locked.order.total_cents,
        lines=tuple(
            LineFact(line.id, line.product_type, line.fulfillment_status, line.line_total_cents)
            for line in locked.lines
        ),
        payment=paid_fact,
        refunds=tuple(row.fact() for row in rows),
        chargebacks=tuple(await deps.chargebacks.for_order(order_id)),
    )
    if check_totals:  # Q-2: nothing is written past a mismatch
        check_order_totals(ledger, order_currency=locked.order.currency)
    return _Locked(locked, paid, ledger)


async def _mark_payment(deps: RefundDeps, held: _Locked, facts: RefundFacts, at: datetime) -> None:
    target = payment_status(facts)
    if target is not held.paid.status:
        await deps.payments.mark_status(held.paid.id, target, at=at)


async def _recompute(
    deps: RefundDeps,
    held: _Locked,
    ledger: Ledger,
    *,
    refunded: tuple[UUID, ...],
    actor_user_id: UUID,
    at: datetime,
    reopened: dict[UUID, OrderItemStatus] | None = None,
) -> OrderStatus:
    """Both projections from the rows as they now stand (never on settle)."""
    facts = refund_facts(ledger)
    await _mark_payment(deps, held, facts, at)
    return await deps.orders.recompute(
        held.order,
        refunded=refunded,
        refunds=facts,
        actor_user_id=actor_user_id,
        reopened=reopened,
    )


def _with_lines(ledger: Ledger, refunded: tuple[UUID, ...]) -> Ledger:
    lines = tuple(
        replace(line, status=OrderItemStatus.REFUNDED) if line.id in refunded else line
        for line in ledger.lines
    )
    return replace(ledger, lines=lines)


async def create_refund(
    deps: RefundDeps,
    *,
    order_id: UUID,
    kind: RefundKind,
    items: Sequence[ItemFact],
    reason: str,
    ctx: AuditContext,
    at: datetime,
    cancelling: frozenset[UUID] = frozenset(),
) -> RefundOutcome:
    """L0-L8 under the locks, then the refund, the covered lines, both statuses, audit and
    (admin, cancellation) the customer's notice. `cancelling`: VS-031's lines."""
    held = await _lock(deps, order_id)
    written = await _write_refund(
        deps,
        held,
        kind=kind,
        items=items,
        reason=reason,
        ctx=ctx,
        at=at,
        cancelling=cancelling,
        approved_by=ctx.actor_user_id,
    )
    status = await deps.orders.recompute(
        held.order, refunded=written.covered, refunds=written.facts, actor_user_id=ctx.actor_user_id
    )
    return RefundOutcome(written.refund_id, True, status)


@dataclass(frozen=True)
class CancellationRefund:
    refund_id: UUID
    amount_cents: int


async def refund_balances(deps: RefundDeps, locked: LockedOrder) -> tuple[dict[UUID, int], int]:
    """L2 per line and L3 for the paid payment, locking it (rank 3); the caller holds ranks
    1-2 (VS-031). Raises OrderNotPaidError, or OrderTotalMismatchError on Q-2."""
    held = await _hold(deps, locked)
    return line_balances(held.ledger), payment_balance(held.ledger)


async def create_cancellation_refund(
    deps: RefundDeps,
    locked: LockedOrder,
    *,
    cancelling: frozenset[UUID],
    reason: str,
    ctx: AuditContext,
    at: datetime,
    approved_by: UUID | None,
) -> CancellationRefund | None:
    """VS-031 under the caller's ranks 1-2: one pending `cancellation` refund for the whole
    remaining balance of every line being cancelled (none when that is 0). It updates the
    payment status but not the order's: the caller cancels the lines, then recomputes."""
    held = await _hold(deps, locked)
    balances = line_balances(held.ledger)
    items = cancellation_items(held.ledger, cancelling, balances)
    if not items:
        return None
    written = await _write_refund(
        deps,
        held,
        kind=RefundKind.CANCELLATION,
        items=items,
        reason=reason,
        ctx=ctx,
        at=at,
        cancelling=cancelling,
        approved_by=approved_by,
    )
    return CancellationRefund(written.refund_id, written.amount_cents)


@dataclass(frozen=True)
class _Written:
    refund_id: UUID
    amount_cents: int
    covered: tuple[UUID, ...]
    facts: RefundFacts


async def _write_refund(
    deps: RefundDeps,
    held: _Locked,
    *,
    kind: RefundKind,
    items: Sequence[ItemFact],
    reason: str,
    ctx: AuditContext,
    at: datetime,
    cancelling: frozenset[UUID],
    approved_by: UUID | None,
) -> _Written:
    """L4-L6 and the write: the refund, its covered lines, the payment status, audit and
    the notice. The order status is the caller's, last."""
    order_id = held.order.order.id
    known = {line.id for line in held.order.lines}
    if any(item.order_item_id not in known for item in items):
        raise RefundNotFoundError(f"a line is not on order {order_id}")
    check_request(held.ledger, items, cancelling=cancelling)
    covered = tuple(i for i in lines_becoming_refunded(held.ledger, items) if i not in cancelling)
    new = NewRefund(
        order_id=order_id,
        payment_id=held.paid.id,
        provider=held.paid.provider,
        kind=kind,
        items=tuple(sorted(items, key=lambda item: str(item.order_item_id))),
        currency=held.order.order.currency,
        reason=reason,
        requested_by=ctx.actor_user_id,
        approved_by=approved_by,
        initiated_at=at,
    )
    refund_id = await deps.refunds.insert(new)
    if covered:
        await deps.orders.refund_lines(held.order, covered, actor_user_id=ctx.actor_user_id, at=at)
    pending = Refund(
        refund_id,
        order_id,
        new.payment_id,
        new.provider,
        kind,
        RefundStatus.PENDING,
        new.amount_cents,
        new.currency,
        None,
        new.items,
    )
    after = replace(
        _with_lines(held.ledger, covered), refunds=(*held.ledger.refunds, pending.fact())
    )
    facts = refund_facts(after)
    await _mark_payment(deps, held, facts, at)
    await _audit(
        deps,
        ctx,
        "refund.created",
        refund_id,
        before=None,
        after={
            "status": RefundStatus.PENDING.value,
            "kind": kind.value,
            "order_id": str(order_id),
            "order_number": held.order.order.order_number,
            "payment_id": str(new.payment_id),
            "amount_cents": new.amount_cents,
            "items": [
                {"order_item_id": str(i.order_item_id), "amount_cents": i.amount_cents}
                for i in new.items
            ],
            "lines_refunded": [str(i) for i in covered],
            "reason": reason,
        },
    )
    if kind in NOTICE_KINDS:
        await deps.notices.refund_issued(
            held.order, refund_id=refund_id, amount_cents=new.amount_cents, currency=new.currency
        )
    await logger.ainfo("refund_created", refund_id=str(refund_id), order_id=str(order_id))
    return _Written(refund_id, new.amount_cents, covered, facts)


@dataclass(frozen=True)
class _HeldRefund:
    order: LockedOrder
    row: Refund
    held: _Locked | None  # None for `late_capture`: its attempt never paid the order


async def _locked_refund(
    deps: RefundDeps, refund_id: UUID, *, check_totals: bool = True
) -> _HeldRefund:
    seen = await deps.refunds.get(refund_id)  # unlocked: the order id and the (fixed) kind
    if seen is None:
        raise RefundNotFoundError(f"refund {refund_id} does not exist")
    if seen.kind is RefundKind.LATE_CAPTURE:
        held, order = None, await _lock_late(deps, seen.order_id)
    else:
        held = await _lock(deps, seen.order_id, check_totals=check_totals)
        order = held.order
    row = await deps.refunds.lock(refund_id)  # rank 4
    if row is None or row.order_id != seen.order_id:
        raise RefundNotFoundError(f"refund {refund_id} vanished")
    return _HeldRefund(order, row, held)


async def _lock_late(deps: RefundDeps, order_id: UUID) -> LockedOrder:
    """Ranks 1-3 for a late-capture refund: no balance is derived, so no paid payment or Q-2."""
    locked = await deps.orders.lock(order_id)
    if locked is None:
        raise RefundNotFoundError(f"order {order_id} does not exist")
    await deps.payments.lock_for_order(order_id)
    return locked


def _decide(
    row: Refund,
    action: RefundAction,
    *,
    line_refunded: bool = False,
    line_cancelled: bool = False,
) -> bool:
    """True to write; False for an idempotent repeat; refusals raise."""
    step = refund_step(
        row.status,
        action,
        reissued=row.reissued_at is not None,
        line_refunded=line_refunded,
        line_cancelled=line_cancelled,
    )
    if step.refusal is not None:
        raise RefundRefusedError(step.refusal.value)
    return step.target is not None


async def settle_refund(
    deps: RefundDeps,
    *,
    refund_id: UUID,
    reference: str | None,
    note: str | None,
    ctx: AuditContext,
    at: datetime,
) -> RefundOutcome:
    """`pending -> settled`; no order or payment status changes (ADR-024 d12). A late-capture
    refund's "refund issued" notice goes out here, once paid back (Q7)."""
    h = await _locked_refund(deps, refund_id, check_totals=False)
    row = h.row
    if not _decide(row, RefundAction.SETTLE):
        return RefundOutcome(refund_id, False)
    if not await deps.refunds.settle(
        refund_id, by=ctx.actor_user_id, at=at, reference=reference, note=note
    ):
        raise RefundRefusedError("not_pending")
    await _audit(
        deps,
        ctx,
        "refund.settled",
        refund_id,
        before={"status": row.status.value},
        after={
            "status": RefundStatus.SETTLED.value,
            "order_id": str(row.order_id),
            "amount_cents": row.amount_cents,
        },
    )
    if row.kind is RefundKind.LATE_CAPTURE:
        await deps.notices.refund_issued(
            h.order, refund_id=refund_id, amount_cents=row.amount_cents, currency=row.currency
        )
    return RefundOutcome(refund_id, True)


async def fail_refund(
    deps: RefundDeps, *, refund_id: UUID, reason: str, ctx: AuditContext, at: datetime
) -> RefundOutcome:
    """`pending -> failed`: still owed, so the order reads `partially_refunded` (a late
    capture's never counts, so it changes no status)."""
    h = await _locked_refund(deps, refund_id)
    row = h.row
    if not _decide(row, RefundAction.FAIL):
        return RefundOutcome(refund_id, False)
    if not await deps.refunds.fail(refund_id, by=ctx.actor_user_id, at=at, reason=reason):
        raise RefundRefusedError("not_pending")
    status = None
    if h.held is not None:
        status = await _recompute(
            deps,
            h.held,
            _replace_refund(h.held.ledger, replace(row, status=RefundStatus.FAILED)),
            refunded=(),
            actor_user_id=ctx.actor_user_id,
            at=at,
        )
    await _audit(
        deps,
        ctx,
        "refund.failed",
        refund_id,
        before={"status": row.status.value},
        after={
            "status": RefundStatus.FAILED.value,
            "order_id": str(row.order_id),
            "amount_cents": row.amount_cents,
            "reason": reason,
        },
    )
    return RefundOutcome(refund_id, True, status)


async def void_refund(
    deps: RefundDeps, *, refund_id: UUID, reason: str, ctx: AuditContext, at: datetime
) -> RefundOutcome:
    """`pending`, or `failed` not reissued, -> `voided`; never after settlement or on a
    `cancelled` line. A pending one reopens the `refunded` lines it closed (NV-01, d25)."""
    h = await _locked_refund(deps, refund_id)
    row = h.row
    states = {line.id: line.fulfillment_status for line in h.order.lines}
    touched = {states.get(i.order_item_id) for i in row.items}
    if not _decide(
        row,
        RefundAction.VOID,
        line_refunded=OrderItemStatus.REFUNDED in touched,
        line_cancelled=OrderItemStatus.CANCELLED in touched,
    ):
        return RefundOutcome(refund_id, False)
    reopen = lines_reopened_by_void(h.held.ledger, row.fact()) if h.held else ()
    reopened = (
        await deps.orders.reopen_lines(h.order, reopen, actor_user_id=ctx.actor_user_id, at=at)
        if reopen
        else {}
    )
    if not await deps.refunds.void(refund_id, by=ctx.actor_user_id, at=at, reason=reason):
        raise RefundRefusedError("already_settled")
    status = None
    if h.held is not None:
        ledger = _replace_refund(h.held.ledger, replace(row, status=RefundStatus.VOIDED))
        status = await _recompute(
            deps,
            h.held,
            _reopen(ledger, reopened),
            refunded=(),
            actor_user_id=ctx.actor_user_id,
            at=at,
            reopened=reopened,
        )
    await _audit(
        deps,
        ctx,
        "refund.voided",
        refund_id,
        before={"status": row.status.value},
        after={
            "status": RefundStatus.VOIDED.value,
            "reason": reason,
            "order_id": str(row.order_id),
            "amount_cents": row.amount_cents,
            "lines_reopened": [str(line_id) for line_id in reopen],
        },
    )
    # Every kind: even an unannounced late capture shows as `processing` on the order page.
    await deps.notices.refund_cancelled(
        h.order, refund_id=refund_id, amount_cents=row.amount_cents, currency=row.currency
    )
    return RefundOutcome(refund_id, True, status)


async def reissue_refund(
    deps: RefundDeps, *, refund_id: UUID, ctx: AuditContext, at: datetime
) -> RefundOutcome:
    """A failed, not reissued refund gets a new `pending` twin (same kind, items, amount);
    its items were reserved, so no balance re-check. No customer notice (Q7)."""
    h = await _locked_refund(deps, refund_id)
    row = h.row
    _decide(row, RefundAction.REISSUE)  # a reissue is never a silent repeat
    new = NewRefund(
        order_id=row.order_id,
        payment_id=row.payment_id,
        provider=row.provider,
        kind=row.kind,
        items=row.items,
        currency=row.currency,
        reason=f"reissue of {row.id}",
        requested_by=ctx.actor_user_id,
        approved_by=ctx.actor_user_id,
        initiated_at=at,
        reissue_of_refund_id=row.id,
        late_amount_cents=None if row.items else row.amount_cents,
    )
    new_id = await deps.refunds.insert(new)
    if not await deps.refunds.mark_reissued(refund_id, at=at):
        raise RefundRefusedError("already_reissued")
    twin = Refund(
        new_id,
        row.order_id,
        row.payment_id,
        row.provider,
        row.kind,
        RefundStatus.PENDING,
        row.amount_cents,
        row.currency,
        None,
        row.items,
    )
    status = None
    if h.held is not None:
        ledger = _replace_refund(h.held.ledger, replace(row, reissued_at=at))
        status = await _recompute(
            deps,
            h.held,
            replace(ledger, refunds=(*ledger.refunds, twin.fact())),
            refunded=(),
            actor_user_id=ctx.actor_user_id,
            at=at,
        )
    await _audit(
        deps,
        ctx,
        "refund.reissued",
        refund_id,
        before={"status": row.status.value},
        after={
            "reissued_by_refund_id": str(new_id),
            "order_id": str(row.order_id),
            "amount_cents": row.amount_cents,
        },
    )
    return RefundOutcome(new_id, True, status)


async def create_late_capture_refund(
    refunds: RefundStore,
    audit: AuditWriter,
    locked: LockedOrder,
    payment: Payment,
    *,
    captured_amount_cents: int | None,
    captured_currency: str | None,
    reason: str,
    at: datetime,
) -> UUID | None:
    """D10, in VS-024's Tx B (ranks 1-3 held): one live `late_capture` obligation per payment,
    for what was captured (an overpayment exceeds the attempt). No status changes (L1)."""
    resolved = late_capture_amount(
        captured_amount_cents=captured_amount_cents,
        captured_currency=captured_currency,
        payment_amount_cents=payment.amount_cents,
        payment_currency=payment.currency,
    )
    if resolved.amount_cents <= 0:
        await logger.awarning("late_capture_refund_skipped", payment_id=str(payment.id))
        return None
    new = NewRefund(
        order_id=locked.order.id,
        payment_id=payment.id,
        provider=payment.provider,
        kind=RefundKind.LATE_CAPTURE,
        items=(),
        currency=resolved.currency,
        reason="; ".join((f"late capture: {reason}", *resolved.notes)),
        requested_by=None,
        approved_by=None,
        initiated_at=at,
        late_amount_cents=resolved.amount_cents,
    )
    refund_id = await refunds.insert_late_capture(new)
    if refund_id is None:
        return None  # a live one exists: a second provider event, or the backfill
    await audit.record(
        actor_user_id=None,
        action="refund.created",
        entity_type="refund",
        entity_id=refund_id,
        before_data=None,
        after_data={
            "status": RefundStatus.PENDING.value,
            "kind": RefundKind.LATE_CAPTURE.value,
            "order_id": str(locked.order.id),
            "payment_id": str(payment.id),
            "amount_cents": resolved.amount_cents,
            "currency": resolved.currency,
            "reason": new.reason,
        },
    )
    await logger.ainfo("refund_created", refund_id=str(refund_id), kind="late_capture")
    return refund_id


def _reopen(ledger: Ledger, states: dict[UUID, OrderItemStatus]) -> Ledger:
    lines = tuple(replace(ln, status=states.get(ln.id, ln.status)) for ln in ledger.lines)
    return replace(ledger, lines=lines)


def _replace_refund(ledger: Ledger, row: Refund) -> Ledger:
    return replace(
        ledger, refunds=tuple(row.fact() if r.id == row.id else r for r in ledger.refunds)
    )


async def _audit(
    deps: RefundDeps,
    ctx: AuditContext,
    action: str,
    refund_id: UUID,
    *,
    before: dict[str, object] | None,
    after: dict[str, object],
) -> None:
    """Ids, amounts, states and the admin's reason only: no phone, hash or provider data."""
    await deps.audit.record(
        actor_user_id=ctx.actor_user_id,
        action=action,
        entity_type="refund",
        entity_id=refund_id,
        before_data=before,
        after_data=after,
        request_id=ctx.request_id,
        ip_hash=ctx.ip_hash,
    )
