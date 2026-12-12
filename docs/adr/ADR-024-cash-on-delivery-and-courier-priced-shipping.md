# ADR-024: The courier prices and collects shipping; physical-only orders may be paid in cash on delivery

**Status:** Accepted
**Date:** 2026-10-10
**Source basis:** Business decision by the owner, 2026-10-08, and follow-up answers of 2026-10-10; SRS §1, §3, §5, §7, §8, §9, §15, §16, §19, §20, §22, §23, §27, §29, §30
**Supersedes:** nothing in full. Amends [ADR-012](ADR-012-payment-provider-abstraction.md) in two places: its provider choice ("Whish is V1's provider") is reopened, and its rule "verify before granting/producing anything" applies to online orders only — a cash order is produced before it is paid; and the port has no refund operation in V1, because every refund is manual (decision 16). ADR-012's abstraction and verification decisions otherwise stand.
**Amended by:** [ADR-048](ADR-048-accepted-payment-methods-per-product.md): cash also needs every line's product to accept cash, and online every line's product to accept online (decision 2, VS-049).

## Context

The SRS (v1.1) had the platform charge shipping: admin-managed flat-rate zones, a shipping line in every delivery order total, an optional free-shipping threshold, and shipping refunds. Every order had to be paid online through Whish before anything was made, and cash on delivery was out of scope.

The business works differently. The courier sets the delivery fee and collects it from the customer at the door. Many Lebanese customers prefer to pay cash when the goods arrive, and the owner wants to offer that for physical goods. The online provider is also no longer fixed: Whish, a card gateway, or both are being considered.

An emailed STL file cannot be taken back, so STL purchases must still be paid and verified online first.

## Decision

1. **The platform never charges shipping.** No shipping line in the order total, no shipping zones, no free-shipping threshold, no shipping refunds. Checkout and emails say "delivery fee paid to the courier on delivery". `total = subtotal + tax` (tax is 0 in V1).
2. **Payment method is chosen at checkout: `online` or `cash`.** It is snapshotted on the order (`orders.payment_method`) and never changes. Cash is allowed only when every line is physical; an order with any STL line is paid online. Pickup orders follow the same rule ("cash at pickup"). The database enforces it: `payment_method` is copied onto `order_items` and `payments` under a composite foreign key to `orders(id, payment_method)`, with CHECKs that a cash order has no STL line and that `provider = 'cash'` exactly when the order is cash.
3. **A cash order is placed unpaid and has no `payments` row while unpaid.** It has no checkout hold, so stale-checkout release, reconciliation and payment retry never touch it. Its physical lines are eligible for production as soon as it is placed.
4. **No physical work on an unpaid online order.** Every physical line transition requires the order to be a cash order or to have an online payment that **reached `paid`** (status `paid`, `partially_refunded` or `refunded`); otherwise 409 `INVALID_STATE_TRANSITION`. The one exception is the system hold release, `release_stale_checkouts`, which moves an unpaid online order's `pending` lines to `cancelled`. `pending_payment` orders never appear in the fulfillment queue.
5. **Cash is recorded once per order, at handover.** Cash is refused at checkout for an order whose recomputed total is 0. One admin action, the cash handover, requires at least one live line and every live line `shipped` (delivery) or `ready_for_pickup` (pickup). In one transaction it marks them `delivered` / `picked_up` and creates one `payments` row (`provider = 'cash'`, `status = 'paid'`, amount = sum of live line totals and above zero, recorded by the admin). The cash entered must equal that amount exactly. A unique index allows one cash payment per order. This is the documented manual admin confirmation, so a callback is still never proof: no external input can create a cash payment. If the courier later remits less than it collected, that is settled with the courier outside the platform; the handover records what the customer paid. If a refusal leaves only $0 lines, the administrator cancels them (reason `other`) instead of a handover.
6. **Refusal costs nothing but the work.** A refused or unreachable delivery goes `shipped → returned → cancelled`; a refusal before shipping is cancelled from `ready_to_ship`; a pickup refusal or no-show is cancelled from `ready_for_pickup`. Admin cancels from these three states carry a reason: `refused` (from any of them), `no_show` (from `ready_for_pickup` only) or `other`. An unpaid cash line creates no refund obligation. When a cancel leaves a cash order with no live line, a **cash payment block** is inserted for the customer and the order's phone if every line cancelled from those three states carries `refused` or `no_show` and at least one does — so the result does not depend on the order in which lines were cancelled. A refusal of only some lines (the rest handed over) and any `other` cancel never block. The block stores only a keyed hash of the normalised phone (`HMAC-SHA256` with a secret `PHONE_HASH_SALT`, like `IP_HASH_SALT` but never rotated, because matching depends on it), so nothing readable survives account anonymisation. The inserting cancel takes the same phone advisory lock as checkout. An administrator clears a block. Accepted risk: a customer can enter someone else's phone; the administrator calls before printing, the other person can still pay online, and the administrator can clear the block.
7. **COD abuse limits** are admin-editable settings: `cash_payment_enabled` (default `true`), `cash_max_open_orders` (default 1), `cash_max_order_total` (default 10 000 cents, USD). Eligibility is checked **after** totals are recomputed, against the recomputed total. The recomputed total must be above 0 (and `cash_max_order_total` is at least 1). The open-order count and the block both match on the customer **or** the keyed hash of the normalised contact phone, so a second account with the same phone is limited too. Every physical order snapshots a contact phone (the address's phone for delivery, a phone entered at checkout for pickup), normalised to E.164, with its hash (`orders.contact_phone_hash`), so the administrator can call before printing.
8. **Physical line states.** Delivery: `pending → in_production → ready_to_ship → shipped → delivered`. Pickup: `pending → in_production → ready_for_pickup → picked_up`. `in_production` ("start printing") is internal: no email or notification, customers see it as "Received", and it is hidden from the customer's status history; the order exposes a derived `can_cancel` instead: true only when the order has at least one physical line, is a cash order or has a payment that reached `paid`, has status `in_progress` or `partially_refunded`, and every physical line is `pending`. Customers are emailed and notified at `ready_to_ship` ("your order is finished"), `shipped`, `ready_for_pickup` and `delivered` / `picked_up`. Self-cancel is allowed only while every physical line is `pending`.
9. **Lock order: `orders` before `order_items`, everywhere.** Every write that changes an order's lines, payment or refunds locks the `orders` row first (`FOR UPDATE`), then the lines it reads or changes in `id` order, then the payment row, and recomputes the order status under those locks:

   | Operation | Order |
   |---|---|
   | Line transition (STL or physical) | `orders` → that line → recompute |
   | Customer self-cancel, admin cancel | `orders` → all physical lines by `id` → `payments` → INSERT refund rows → (if a block may be inserted) the customer's cart → phone advisory lock → recompute |
   | Cash handover | `orders` → all lines by `id` → INSERT cash payment → recompute |
   | Payment apply (webhook, reconciliation, manual confirm), including a late capture | `orders` → lines by `id` → `payments` → INSERT any `late_capture` refund → recompute |
   | Refund create, settle, fail or reissue; chargeback recording | `orders` → affected lines by `id` → `payments` → `refunds` → recompute |
   | `release_stale_checkouts` | `orders` → lines by `id` → `payments` → recompute |
   | Payment retry | `orders` → re-check `pending_payment` and `cancelled_at` → INSERT payment |
   | Reconciliation marking an attempt `failed` / `expired` | `orders` → `payments` → recompute |
   | Receipt confirmation, problem report | `orders` → lines by `id` |
   | Cart checkout, online or cash (VS-028, [ADR-038](ADR-038-physical-checkout-and-cash-eligibility.md) d10) | idempotency key → cart → (delivery) the address `FOR SHARE` → (cash) phone advisory lock → INSERT order (no existing `orders` row is locked) |
   | Address edit or delete (VS-026) | the owner's `users` row (`NO KEY UPDATE`) → the address row, which waits for a checkout holding it `FOR SHARE`; checkout takes no `users` lock, so there is no cycle |

   **Never lock `payments` before `orders`, including in batch selection:** a job selects candidate ids without locking, then locks each order and re-reads. Locking a line first and the order second, as a line-only lock would, closes a cycle against the handover and PostgreSQL reports `DeadlockDetectedError` — the same class of bug ADR-018 fixed with "`users` before `sessions`". Locking the order also stops two parallel line changes from each deriving the order status from a stale view of the other line.
10. **Receipt confirmation is optional.** The delivered / picked-up email links to the order page, where a signed-in customer can press "I got it" (sets `receipt_confirmed_at`) or "Report a problem" (creates a contact message linked to the order and sets `problem_reported_at`). The order completes without either.
11. **A paid line** is a line of an order whose payment reached `paid`, unless it was cancelled without a refund obligation. A cancelled line of a cash order was never paid: its refundable amount is 0, and it earns no revenue and no Verified Purchase badge. A cash payment is refunded up to the cash recorded.

    **Partial refunds per line.** A line's refundable balance is its line total minus its items in refunds that are not failed, and minus failed refunds not yet reissued (their amount is reserved for the reissue). A refund of less than that balance leaves the line in its state; the line becomes `refunded` when its refunds cover its whole line total. So a goodwill refund on an STL line still `awaiting_delivery` keeps it in the delivery queue and keeps the ownership. **An unfinished physical line** (`pending`, `in_production`, `ready_to_ship`, `shipped`, `ready_for_pickup`) cannot be refunded down to 0: that request gives 422 `REFUND_REQUIRES_CANCELLATION`, and the administrator cancels the line instead (a `shipped` line is cancelled after it comes back). A cancel's refund is the line's remaining balance, and no refund is created when that is 0.

    **A failed refund stays owed.** A refund is marked `failed` when the money did not reach the customer (a bounced transfer, a rejected dashboard refund). Lines keep their state — there is no revert. The failed refund stays in the obligations queue as owed until the administrator reissues it, which creates a new pending refund for the same items and amount and records `reissued_at` on the failed one. A failed refund never counts toward `refunded` order or payment status, but an owed one keeps the order `partially_refunded`, so an order with money still owed never reads `completed`.
12. **An order whose paid money has all been refunded derives `refunded`**, not `partially_refunded` — for example a mixed order whose physical line was cancelled with a refund and whose STL line was refunded. The exception, checked first, is an order whose every line is cancelled: it derives `cancelled`, and its refund shows separately. Refunds count from creation (for both the order and the payment status), so the status does not change again on settlement; failed refunds never count toward `refunded`, and `late_capture` refunds never count at all. A failed or expired online attempt leaves the order `pending_payment` until the hold release cancels it.
13. **The online provider is an open decision** (SRS §30.4), due before VS-032. The provider port and mock adapter stay. The webhook route is provider-neutral (`/api/v1/webhooks/payments/{provider}`) and routes only the configured online providers: `cash` never, `mock` never in production. Verification always uses the adapter named on the payment row, never the URL; an event whose provider differs from its payment's provider is stored and ignored. If §30.4 chooses both Whish and a card gateway, the customer picks the provider at checkout and it is snapshotted on the payment row.
14. **The address book stays** (recipient, phone, address; the phone may be any country's since [ADR-038](ADR-038-physical-checkout-and-cash-eligibility.md) d24); the phone is the courier's contact.
15. **A capture the order cannot accept is a late capture, never applied.** Verification or manual confirmation that finds money captured for an attempt that is no longer live (`failed` or `expired`), for an order already cancelled, or for an amount that does not match (the attempt is then marked `failed`), records `late_captured_at` on that payment row, which stays not live; creates an automatic refund obligation for the captured amount (`kind = late_capture`, no refund items, no human requester, outside the order projection, at most one non-failed per payment); raises an alert; and never touches the order's lines. A duplicate success for an attempt already `paid` is a no-op, even if the order was cancelled since. Payment retry locks the order and re-checks it before inserting. Manual confirmation of a live attempt applies it; manual confirmation of an attempt the hold release has already expired records a late capture instead of being refused.

    **The hold release never cancels an order it cannot check.** `release_stale_checkouts` skips an order whose provider status query fails or times out, or that has an unprocessed webhook event, and raises an alert; the attempt stays live for reconciliation or manual confirmation. Only an order whose provider confirms the attempt unpaid is released.
16. **Every refund is manual in V1.** The platform never calls a provider refund API. The administrator refunds in the provider dashboard or in cash, then settles the refund here. The `method` column and the `provider` refund method are removed, and the payment provider port has no refund operation in V1. Refunds carry a typed `kind`: `admin`, `cancellation`, `late_capture` or `chargeback`. A `chargeback` is recorded already `settled`, never enters the obligations queue, and is split per line by the administrator; lines it covers in full become `refunded` (an unfinished physical line it covers is then cancelled with no further refund, because its balance is 0); any amount the bank took beyond the remaining balance is recorded as `excess_cents` and alerted, and recovering it is outside the platform.
17. **An unpaid cash line with a total of 0 may go `shipped → cancelled`** (reason `other`), so a $0 line the customer accepted is not recorded as a return that never happened.

## Consequences

+ No zone table, zone admin, threshold or shipping-refund arithmetic: VS-027 leaves the plan, and the mixed-order partial-refund path loses its shipping component.
+ Customers without a card or wallet balance can buy physical goods on the platform instead of only through WhatsApp.
+ Cash orders never enter the online payment recovery machinery, so it needs no special cases.
+ One lock order for every order-changing write, so the documented races resolve to a 409 instead of a deadlock.
- **Goods are made before they are paid for.** A refused COD order wastes material and printer time. Mitigated by the limits in decision 7, the refusal block, the contact phone, and the admin's right to cancel an unpaid line before it ships and after it comes back. Recorded in the risk register.
- **The courier holds the business's cash** between delivery and remittance. A short remittance is settled with the courier outside the platform.
- **"Start printing" is now the only production cutoff and the customer never sees it.** Self-cancel closes when the administrator marks it, so started work is protected only if it is marked promptly.
- **One cash handover per order,** so a cash order's lines are delivered together; a partly refused order is resolved by cancelling the refused line first.
- The order projection gains a branch: an unpaid cash order is `in_progress` (or `cancelled` once every line is), and the API exposes `payment_due` and `can_cancel`.
- A new Ordering table, `cash_payment_blocks`, replaces the earlier idea of a `users` column, because a block must match a phone as well as an account. It holds a keyed phone hash, never the number; `PHONE_HASH_SALT` is a new secret that must never be rotated or every block stops matching.
- A customer who pays an online attempt after it expired is refunded automatically rather than served; they retry or re-order.
- Refunds depend on the administrator acting in the provider dashboard or with cash; the obligations queue (pending and owed refunds) is what keeps them from being forgotten.
- **Code that must change in later slices:** `free_shipping_threshold` is already seeded by VS-007 (migration `de1d8a23512f`); VS-028 deletes the row and its registry entry. The Whish-specific settings in `src/app/core/config.py` (`whish_*`, `whish_webhook_ips`) and `.env.example`, and the single `payment_provider` setting, become provider-neutral (a list of configured online providers) in VS-032. `PHONE_HASH_SALT` joins `.env.example` in VS-028. No order, payment or zone table exists yet.

## Alternatives rejected

- **A `pending` cash payment row from checkout** — would be expired by the checkout hold, queried by reconciliation and retried by the customer, and its amount would be wrong after a line is cancelled.
- **Recording cash per line** — several paid payments per order would break one-live-payment (INV-19) and the exact-amount check.
- **COD for mixed or STL orders** — an emailed file cannot be recovered from a customer who then refuses to pay.
- **Keep zones as an informational fee estimate** — the courier sets the fee; a platform estimate would be wrong and still read as a promise.
- **A shortfall path at handover** — the customer paid the courier in full; recording less would understate revenue and invite disputes the customer is not party to.
- **Block cash on any refused line** — would punish a customer who accepted most of an order.

## Revisit when

Refusal rates make COD unprofitable, a courier offers an API with fee quotes or tracking, or the business wants to charge delivery itself. Charging shipping again would need a new ADR.

## Appendix — open items to resolve in the named slice

The final review of PR #8 (money and SRS reviewers, 2026-10-10) found no Blocker. Its refund and payment-recovery Majors are recorded as "Must resolve before build" in VS-024 and VS-030 of the slice plan. The items below are the remaining Major and the Minors, grouped by the slice that should resolve them. They are open, not decided.

**Major — VS-031**
- The cash-block rule ignores the `shipped → cancelled` edge for an unpaid $0 line (decision 17). It counts only lines cancelled from `ready_to_ship`, `returned` or `ready_for_pickup` (BR-144; SRS §9.8; database-design §3.4b and the `cancel_reason` column rule; glossary). So a delivery cash order whose $10 line is refused (`returned → cancelled`, `refused`) and whose accepted $0 line goes `shipped → cancelled` (`other`) is blocked, although only part of it was refused, and VS-031's $0 test fails. Add `shipped` (the $0 edge) to the counted states, the `cancel_reason` rule, the glossary and the request-schema notes.

**VS-023**
- `webhook_events` has no payment or order link (database-design §9.2), so the hold release cannot ask whether an order has an unprocessed webhook event.
- VS-023's list of cash CHECKs omits three that database-design §9.1 requires: `verified_at IS NOT NULL` for cash, the `late_captured_at` CHECK, and `provider <> 'cash' → recorded_by IS NULL`. Its tests don't cover them either.

**VS-024**
- Store the captured amount of a late capture (for example `payments.captured_amount_cents`). An overpayment's `late_capture` refund exceeds `payments.amount_cents`, and a payment-balance cap would block it.
- SRS §9.4 and §23 still say the release job "provides" a retry; it now cancels the order, and reconciliation is what frees a retry. The test "hold expiring while a payment verifies: the payment wins" cannot hold if the release commits first; that outcome is now a late capture.
- Some VS-024 tests need state from later slices (physical lines from VS-028, a `refunded` payment from VS-030, a self-cancel from VS-031). VS-028 has the same problem with block rows from VS-031. Say they seed rows directly, as VS-029 does.
- SRS §20.1's diagram has no `refunded → partially_refunded` edge for a recomputation after a refund fails, and its late-capture sentence omits the amount-mismatch case that §9.2 includes. The entities digital diagram, its lifecycle table and the glossary lack `pending → cancelled` (the hold release).

**VS-029b / VS-033**
- Is receipt confirmation physical-only? Database-design and the glossary say physical only, but the API row, the plan and FR-21 say "delivered / picked-up lines", which includes delivered STL lines. Also say which lines get `problem_reported_at`.
- `contact_messages.order_id` belongs to neither VS-033 nor VS-029b explicitly; assign it to one.

**VS-030**
- Payment status has no path back after a refund fails: the payment state machines lack `refunded → partially_refunded` and `partially_refunded → paid`. The entities doc says settlement recalculates payment status, but SRS §20.2 and decision 12 say settlement changes nothing.
- Owed refunds are missing from some obligations-queue definitions: api-endpoints maps F-074 to `?status=pending`, and SRS §21.3 indexes "pending refunds" only.
- Order of steps for a manual refund: FR-10 has the administrator pay before the record exists, so a 422 after paying leaves money out with no obligation. The order should be create → pay → settle. The settle endpoint and its schema still mention "provider-confirmed completion".
- FR-10 caps a line at "line total minus non-failed refunds" and omits the amount reserved for failed refunds not yet reissued.
- SRS §10.3–§10.4 and BR-064 still say "a refunded STL line" and "paid, unrefunded" without the partial-refund nuance of §9.6 and §20.3.
- SRS §9.6, decision 11 and the `REFUND_REQUIRES_CANCELLATION` text say a `shipped` line is "cancelled after it comes back". A paid line cannot be cancelled from `returned`; it is refunded (`returned → refunded`). Fix the wording.

**VS-031**
- ~~A customer who adds a $0 item to every cash order escapes the block.~~ **Resolved** by [ADR-043](ADR-043-cancellation-and-returns.md) d12: cash refuses a cart with any physical line priced 0.
- ~~Database-design §17.4 indents `-> refunded # paid only` under the $0 `-> cancelled`.~~ **Fixed** in VS-031.
- ~~The entities delivery diagram lacks `SHIPPED → CANCELLED` for a $0 unpaid cash line; the pickup diagram labels its cancel "(no-show)".~~ **Fixed** in VS-031.

**VS-032**
- No `UNIQUE(provider, provider_payment_id)` on `payments`. If a provider reuses a transaction id across a retry, one capture could be applied to the retry and also late-captured on the old attempt. A genuine second capture on one attempt also collapses into one refund.

**VS-043**
- ~~Revenue ("paid line amounts minus refunds") must exclude `late_capture` refunds. A line cancelled after a chargeback is not a paid line, yet its chargeback would still be subtracted, so it would be counted twice.~~ **Resolved** by [ADR-045](ADR-045-business-analytics.md) d1-d2: `late_capture` refunds never count, and a chargeback-cancelled line stays a paid line that its chargeback nets to 0.

**VS-045**
- ~~BR-126's "refunds unsettled" must mean the obligations queue (pending, or failed and not reissued) plus pending `late_capture` refunds. Read literally, a reissued failed refund stays `failed` forever and blocks deletion permanently, while an owed refund might not block it at all.~~ **Resolved** by [ADR-047](ADR-047-account-deletion-by-anonymisation.md) d8.

**Tests to add** (money paths the final review found untested)
- VS-024: manual confirm racing webhook verification; manual confirm or reconcile with a `cash` payment id gives 409; release for a no-status-API provider with no webhook; release for an order whose only attempt is a mismatched-amount late capture.
- VS-029: a handover whose live lines total 0 is refused; a handover while the kill switch is on succeeds (BR-040).
- VS-030:
  - refund failures: a single-line full refund that then fails (order status); an all-cancelled paid order whose cancellation refund fails;
  - races: concurrent refund creates with one `Idempotency-Key`; two concurrent reissues; settle racing fail;
  - late capture: an overpayment refund above `payments.amount_cents`;
  - mixed orders: both lines fully refunded and one refund then fails; status after a reissue restores coverage; re-buying a refunded STL while its refund is owed; a late capture beside a paid retry with partial refunds.
- VS-031: a pickup mixed order (`ready_for_pickup → cancelled` with refund, plus an STL line).
- VS-032: chargeback beside a pending refund and beside an owed refund; on a fully refunded payment; on a late-captured attempt; duplicate submission and the same key in parallel; a forward transition after a full chargeback; partial STL refund + physical delivered + chargeback of the rest.
- ~~VS-043: `late_capture` refunds excluded from revenue; a chargeback-cancelled line counted once.~~ **Done** in VS-043 (R8, R9, R9b, R10, R16).
- ~~VS-045: deletion blocked by an owed refund and by a pending `late_capture` refund.~~ **Done** in VS-045 (`test_an_unsettled_refund_blocks_and_changes_nothing`, `test_a_reissued_failed_refund_does_not_block`).
