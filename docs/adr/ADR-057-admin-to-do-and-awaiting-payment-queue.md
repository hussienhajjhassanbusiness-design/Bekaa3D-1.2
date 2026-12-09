# ADR-057: The admin order list shows awaiting-payment orders, the admin home is a "To do" page, payments list newest first, and history names the admin who acted

**Status:** Accepted (2026-12-09).
**Date:** 2026-12-09
**Source basis:** Owner's live admin walkthrough of 2026-12-09 (items A1, A2, A4 and A5).
**Amends:** SRS BR-148's last sentence and §15.2 (the queue); [ADR-040](ADR-040-admin-order-queue-fulfillment-and-cash-handover.md) d8; [ADR-049](ADR-049-manual-payment.md) d11 (the work list's order).

## Context

Production takes manual transfers only (ADR-049), so a new online order sits in `pending_payment` until the administrator arranges and confirms the transfer. The Orders page hid every such order (BR-148, ADR-040 d8), so during the walkthrough the administrator could not find a customer's new order. `/admin` opened the settings, so nothing showed what was waiting. The payments list was oldest first, while every other admin list leads with what is new. History rows said only "Staff".

## Decision

1. **The order queue lists awaiting-payment orders.** `ADMIN_QUEUE_PREDICATE` is now `(payment_method = 'cash' OR cancelled_at IS NULL)`: every order but an online one already released or cancelled. `status=pending_payment` is a filter ("Awaiting payment") instead of a 422. Migration `a57c2e9d4b18` rebuilds `ix_orders_admin_queue` on the new predicate. BR-148's other rule stands: no physical transition before payment, so such an order lists no line actions.
2. **`to_start=true`** narrows the queue to `in_progress` orders with a printed line still `pending`: paid or cash orders nobody has started. `false` is its complement.
3. **`GET /api/v1/admin/to-do`** returns five counts, each matching the list it links to: `payments_to_confirm` (`awaiting_confirmation=true`), `digital_files_to_email` (the STL delivery queue), `orders_to_start` (`to_start=true`), `new_contact_messages` and `new_custom_requests` (`status=new`). It carries no personal data, so unlike those lists it writes no audit row. It lives in the `app.api` composition root and reads each context through its `public` module.
4. **`GET /api/v1/admin/payments` is newest first**, the `awaiting_confirmation` work list included. The cursor walks `(initiated_at, id)` downwards; the partial indexes still serve it with a backward scan.
5. **History rows carry `actor_email`** on `AdminOrderDetail.status_history` and `AdminPaymentDetail.history`, read through `identity.public.user_emails`. Users have no name, so the email is the name. Null for the system.
6. **Admin wording is the frontend's.** Settings labels and descriptions shown to the administrator come from a frontend table, not from the registry's developer descriptions, and durations are shown and edited in minutes, hours or days but stored in seconds as before.

## Consequences

+ A transfer order is visible from the moment it is placed, and the "To do" page leads to it through "Payments to confirm".
+ The awaiting-payment rows can be told apart by their "Awaiting payment" status; they offer no line actions until the payment is confirmed.
- The default Orders view is no longer only fulfilment work. "Orders to start" and the status filter give the narrower views.
- The to-do counts are plain `count(*)` reads, one per request to `/admin`. Fine at V1 volumes; revisit if those tables grow large.
