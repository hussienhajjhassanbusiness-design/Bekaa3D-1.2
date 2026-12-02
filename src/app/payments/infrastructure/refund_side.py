"""The adapters refunds write through, all on the caller's session: Ordering's locked order
(`ordering.public`) and the customer's "refund issued" email and notification (Q7).
Payloads carry ids and amounts only: no phone, hash, address or provider data."""

from collections.abc import Mapping
from datetime import datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.engagement.public import NotificationType, create_notification
from app.ordering.public import (
    LineState,
    LockedOrder,
    OrderItemStatus,
    OrderStatus,
    ProductAlreadyOwnedError,
    RefundFacts,
    cancel_lines_for_chargeback,
    lock_order_for_change,
    recompute_order_status,
    refund_lines,
    reopen_refunded_lines,
    status_inputs_for,
)
from app.payments.application.services.refunds import RefundDeps
from app.payments.domain.exceptions import RefundRefusedError
from app.payments.domain.refunds import RefundRefusal
from app.payments.infrastructure.alerts import SqlPaymentAlerts
from app.payments.infrastructure.chargebacks import SqlChargebackStore
from app.payments.infrastructure.payments import SqlPaymentStore
from app.payments.infrastructure.refunds import SqlRefundStore
from app.platform.public import SqlAuditWriter, SqlOutboxWriter

REFUND_TEMPLATE = "order_refund_issued"
REFUND_CANCELLED_TEMPLATE = "order_refund_cancelled"
LINE_REFUNDED_REASON = "refund"
LINE_CHARGEBACK_REASON = "chargeback"
LINE_REOPENED_REASON = "refund_voided"


class SqlRefundOrders:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def lock(self, order_id: UUID) -> LockedOrder | None:
        return await lock_order_for_change(self._session, order_id)

    async def refund_lines(
        self, locked: LockedOrder, line_ids: tuple[UUID, ...], *, actor_user_id: UUID, at: datetime
    ) -> None:
        await refund_lines(
            self._session,
            locked,
            line_ids,
            actor_user_id=actor_user_id,
            reason=LINE_REFUNDED_REASON,
            at=at,
        )

    async def reopen_lines(
        self, locked: LockedOrder, line_ids: tuple[UUID, ...], *, actor_user_id: UUID, at: datetime
    ) -> dict[UUID, OrderItemStatus]:
        try:
            return await reopen_refunded_lines(
                self._session,
                locked,
                line_ids,
                actor_user_id=actor_user_id,
                reason=LINE_REOPENED_REASON,
                at=at,
            )
        except ProductAlreadyOwnedError as exc:
            raise RefundRefusedError(RefundRefusal.STL_OWNED_AGAIN.value) from exc

    async def chargeback_lines(
        self,
        locked: LockedOrder,
        *,
        refunded: tuple[UUID, ...],
        cancelled: tuple[UUID, ...],
        actor_user_id: UUID,
        at: datetime,
    ) -> None:
        if refunded:
            await refund_lines(
                self._session,
                locked,
                refunded,
                actor_user_id=actor_user_id,
                reason=LINE_CHARGEBACK_REASON,
                at=at,
            )
        if cancelled:
            await cancel_lines_for_chargeback(
                self._session, locked, cancelled, actor_user_id=actor_user_id, at=at
            )

    async def recompute(
        self,
        locked: LockedOrder,
        *,
        refunded: tuple[UUID, ...],
        refunds: RefundFacts,
        actor_user_id: UUID,
        cancelled: tuple[UUID, ...] = (),
        reopened: Mapping[UUID, OrderItemStatus] | None = None,
    ) -> OrderStatus:
        def state(line_id: UUID, current: OrderItemStatus) -> OrderItemStatus:
            if line_id in refunded:
                return OrderItemStatus.REFUNDED
            if reopened and line_id in reopened:
                return reopened[line_id]
            return OrderItemStatus.CANCELLED if line_id in cancelled else current

        states = tuple(LineState(state(line.id, line.fulfillment_status)) for line in locked.lines)
        return await recompute_order_status(
            self._session,
            locked,
            status_inputs_for(locked, states, reached_paid=True, refunds=refunds),
            actor_user_id=actor_user_id,
        )


class SqlRefundNotices:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def refund_issued(
        self, locked: LockedOrder, *, refund_id: UUID, amount_cents: int, currency: str
    ) -> None:
        await self._notify(
            locked, REFUND_TEMPLATE, "refund.issued", refund_id, amount_cents, currency
        )

    async def refund_cancelled(
        self, locked: LockedOrder, *, refund_id: UUID, amount_cents: int, currency: str
    ) -> None:
        await self._notify(
            locked, REFUND_CANCELLED_TEMPLATE, "refund.cancelled", refund_id, amount_cents, currency
        )

    async def _notify(
        self,
        locked: LockedOrder,
        template: str,
        event: str,
        refund_id: UUID,
        amount_cents: int,
        currency: str,
    ) -> None:
        order = locked.order
        payload = {
            "order_id": str(order.id),
            "order_number": order.order_number,
            "refund_id": str(refund_id),
            "amount_cents": amount_cents,
            "currency": currency,
        }
        await SqlOutboxWriter(self._session).add(
            user_id=order.user_id,
            recipient_email=order.customer_email_snapshot,
            template=template,
            payload=payload,
        )
        await create_notification(
            self._session,
            user_id=order.user_id,
            notification_type=NotificationType.REFUND,
            payload={"event": event} | payload,
        )


def refund_deps(session: AsyncSession) -> RefundDeps:
    return RefundDeps(
        orders=SqlRefundOrders(session),
        payments=SqlPaymentStore(session),
        refunds=SqlRefundStore(session),
        audit=SqlAuditWriter(session),
        notices=SqlRefundNotices(session),
        chargebacks=SqlChargebackStore(session),
        alerts=SqlPaymentAlerts(session),
    )
