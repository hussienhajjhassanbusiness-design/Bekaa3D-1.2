# ADR-038: Physical checkout and cash eligibility - a hash-only cash block table that can only reference a cash order, canonical phone spellings in the database, and a never-rotated phone-hash key (VS-028)

**Status:** Accepted in full. Decisions 1-7 (schema) are built in VS-028 PR A (migration `fcd589e89e59`); decisions 8-18 (checkout, plan D3-D13) in PR B (#31); decisions 19-22 by the review follow-up of 2026-10-22; decision 23 by VS-031 (migration `595b7e6e2792`, 2026-10-24); decision 24, phones from any country, on 2026-12-13 (migration `48cd79f0ba48`).
**Date:** 2026-10-20
**Source basis:** Owner decisions of 2026-10-20 on the [VS-028 plan](../plans/VS-028-physical-checkout-plan.md) (Q1-Q17, Revisions 1-3); SRS §7.3, §7.4, §9.8; BR-141, BR-144, BR-145; database-design.md §8.3, §8.6, §14; [ADR-024](ADR-024-cash-on-delivery-and-courier-priced-shipping.md); [ADR-027](ADR-027-address-book-decisions.md); [ADR-028](ADR-028-keyed-monthly-rotated-ip-hashes.md); [ADR-032](ADR-032-checkout-idempotency-and-payment-verification.md)
**Applies first to:** `cash_payment_blocks`; `orders.contact_phone_snapshot` and `orders.contact_phone_hash`; the `cash_*` settings; `PHONE_HASH_SALT`; `GET /api/v1/settings/public`; `POST /api/v1/checkout`; `amount_due` on the order reads.
**Amends:** [ADR-032](ADR-032-checkout-idempotency-and-payment-verification.md) d12 (decision 8); SRS §22.3's cash rows (decision 19); SRS §9.8.1 and the cash checkout rules in database-design.md and entities-and-business-rules.md, which put every cash check under the phone lock (decision 20).

## Context

ADR-024 lets a physical-only order be paid in cash, limited per customer **or** per contact phone, and blocked after a whole-order refusal. Both the limit and the block match on a keyed hash of the normalised phone, so the hash must be computed one way, from one spelling, with one key that never changes. VS-023 created the order columns; VS-028 PR A adds the block table, the settings and the key, before any checkout code reads them.

## Decision

1. **`cash_payment_blocks` holds only the phone's hash**, `^[0-9a-f]{64}$` (`ck_cash_payment_blocks_hash_format`), never the number. A block is `refused` or `no_show` only (`ck_cash_payment_blocks_reason`), one per order (`uq_cash_payment_blocks_order`), and cleared with both `cleared_at` and `cleared_by` (`ck_cash_payment_blocks_cleared_pair`); it is never deleted.
2. **A block can only reference a cash order** (plan Q4). The table carries `order_payment_method`, defaulting to and CHECKed as `'cash'` (`ck_cash_payment_blocks_cash_only`), under a composite foreign key to `orders(id, payment_method)` (`fk_cash_payment_blocks_order_payment_method`), the INV-21 pattern payments already use. Either guard alone refuses a block on an online order.
3. **Both foreign keys to `users` are `RESTRICT`**, as database-design §14 lists them:
   - `cash_payment_blocks.user_id` (`database-design.md:1953`, `fk_cash_payment_blocks_user`);
   - `cash_payment_blocks.cleared_by` (`database-design.md:1955`, `fk_cash_payment_blocks_cleared_by`).

   They join the allowlist in `tests/integration/test_deep_db_constraints_and_migrations.py` (`RESTRICT_TO_USERS_ALLOWED`), as ADR-032's Consequences require for any new `RESTRICT` key to `users`. The daily purge of never-verified accounts cannot reach either:
   - a block needs a cash order, and a cash order needs a verified customer (already held by `orders.user_id`, `RESTRICT`);
   - `cleared_by` is always an administrator.
4. **The order's contact phone is stored in one spelling** (plan Q6): `ck_orders_contact_phone_e164` (`^\+961[0-9]{7,8}$`, the form `app.core.phone` produces; any country's E.164 since decision 24) and `ck_orders_phone_hash_format`. Two spellings of one number in the database would let a second account escape the limit.
5. **The open-cash-order count by phone has its index now** (plan Q3): `ix_orders_open_cash_phone (contact_phone_hash) WHERE payment_method = 'cash' AND status = 'in_progress'`. `EXPLAIN` on an empty table cannot show the need, and creating it later would mean a migration on a live table. The count by user is served by `ix_orders_user_placed`.
6. **`PHONE_HASH_SALT` is a required secret, never rotated** (ADR-024 d6, plan Q5). `hash_phone` is `HMAC-SHA256(key = PHONE_HASH_SALT, msg = E.164)`, lowercase hex, and refuses any input that is not already E.164. Outside development and test, `main.py` and `worker.py` refuse to start with a value shorter than 32 characters or still starting with `generate_with__`; the error names the setting, never its value. Logs redact it by key, and redact the phone, its hash and E.164 numbers inside text.
7. **Settings** (BR-145): `cash_payment_enabled` (public, `true`), `cash_max_open_orders` (private, `1`, 1-10) and `cash_max_order_total` (public, 10 000 cents, 1-1 000 000, never null). `free_shipping_threshold` is deleted from the table, the registry and the public allowlist; a downgrade restores it as JSON null.

## Checkout decisions (VS-028 PR B; plan D3-D13)

8. **`ONLINE_PAYMENT_UNAVAILABLE` (503) is for online checkouts only** (D3). A cash checkout needs no provider and works with `PAYMENT_PROVIDER=none`. This amends ADR-032 d12; webhooks are still 404.
9. **A cash checkout is one transaction** (D4): claim the key, place the order, complete the claim, COMMIT. No payment row, no provider call, no Tx2. A failure anywhere before the COMMIT leaves no order, no claim and the cart as it was.
10. **Lock order** (D5): `idempotency_records → carts → addresses FOR SHARE (delivery) → the phone advisory lock (cash)`, then reads and INSERTs only. Checkout never locks an existing `orders` row; VS-031's `orders → cart → phone` cancel depends on that ([ADR-024](ADR-024-cash-on-delivery-and-courier-priced-shipping.md) d9).
11. **The phone lock is `pg_advisory_xact_lock(CASH_PHONE_LOCK_NS, hashtext(phone_hash))`** (D6), the two-int form, whose key space is not the one-bigint locks'. VS-031's block insert takes it through the same function, `ordering.public.lock_cash_phone`.
12. **The phone hash is computed in one place** (D7): `app.core.security.hash_phone`, as decision 6 defines it.
13. **Open cash orders are `payment_method = 'cash' AND status = 'in_progress'`** (D8), matched by `user_id` or `contact_phone_hash`. That equals "unpaid and not cancelled" only because an unpaid cash order derives `in_progress` until every line is cancelled, and a cash order that reached `paid` never derives `in_progress`. VS-030 changes the projection and must keep both true (slice plan, VS-030 "Must resolve" item 6).
14. **The SRS 7.4 matrix is one pure function over the kept lines** (D9), after owned STLs are dropped.
15. **Contact phones are normalised in `CheckoutRequest`** (D10), so the idempotency hash covers the E.164 form and two spellings of one number are one body.
16. **Dispatch** (D11): `estimated_dispatch_at = placed_at + max(lead × ceil(qty ÷ batch))` calendar days over the physical lines; none for an STL-only order. Lead time and batch size are snapshotted on each physical line.
17. **The amount due is the line totals not cancelled, computed in three copies** (D12; corrected after the VS-028 audit, A-02). The pure `amount_due_cents(lines)` serves the checkout response, the `order_cash_placed` email, VS-029's handover and the cancel notices. Two identical SQL subqueries, `live_total_cents` in `ordering/infrastructure/order_history.py` and `admin_orders.py`, serve the customer order list and detail, the data export and the admin queue. `tests/integration/ordering/test_amount_due_copies.py` keeps the three equal over cash, cancelled, refunded and mixed orders; a rule change must touch all three. The API shows it as `amount_due` (decision 21).
18. **Snapshots are immutable by construction** (D13): no `UPDATE orders` writes a snapshot column, enforced by a static writer test. No database trigger.

## PR B as built (2026-10-22): deviations from the plan

PR B (branch `vs-028-checkout`) follows the plan's D3-D13 as written; only these differ.

1. **Refusal precedence.** The SRS 7.4 matrix now runs after owned STLs are dropped, so `INVALID_FULFILLMENT` and `cash_requires_physical` come after `CART_EMPTY` (with `dropped_lines`) and before `CART_PRICE_CHANGED`. Before PR B a physical line was refused before the owned-STL drop.
2. **`resolve_fulfillment` takes the kept lines' product types**, not the lines, plus the command's fields; the matrix needs nothing else.
3. **The courier note keeps the existing VS-025 wording**, "The delivery fee is paid to the courier on delivery.", as one constant in `ordering/domain/fulfillment.py` used by every response and email.
4. **`Order` (the internal read of a placed order) gains `estimated_dispatch_at` and the address snapshot**, never the phone or its hash, so the checkout response and emails need no second read. `OnlinePlacedOrder` keeps the provider call and offer checkout typed with a non-null payment.
5. **`get_live_for_share` is on `SqlAddressRepository` only**, not on the `AddressStore` protocol: only `identity.public.lock_checkout_address` calls it.
6. **The release query keeps its `payment_method = 'online'` filter as defence in depth.** It is redundant today, because an unpaid cash order derives `in_progress`, never `pending_payment`, but no CHECK enforces that. The reconcile query's `order_payment_method = 'online'` filter is redundant for the same kind of reason: a cash order has no payment row until VS-029 records one as `paid`.
7. **R1's delivery variant uses one E.164 number on both addresses.** `ck_addresses_phone_e164` stores no other spelling; the pickup variant sends two spellings of one number.
8. **The leak scan searches three more strings than the plan lists**: the two spaced spellings the customer sends and the invalid input. Without them an echoed invalid number went unnoticed (mutation L2).
9. **R5 proves the D5 invariant directly.** A cash checkout completes while a release or a payment retry holds the customer's other order. Taking any `orders` lock before the phone lock makes it wait, and the test fails.

## Review follow-up (2026-10-22, after PR #31)

19. **One refusal for a block and for an open cash order.** Both are `422 CASH_NOT_AVAILABLE` with the detail "Cash on delivery isn't available for this order; please pay online." and no `reason`. The body never says which rule matched, nor whether the account or the phone did. This replaces the plan's Q8 answer (distinct `cash_blocked` and `open_orders` reasons) and amends SRS §22.3. `CASH_PAYMENT_LIMIT_REACHED` now means only `reason: order_total`.
20. **Every cash check that needs no phone runs before the phone lock**, the total cap included: all lines physical, `cash_payment_enabled`, a total above zero, then `cash_max_order_total`. Checked after the phone, an over-cap cart would read `order_total` for a clean phone and `CASH_NOT_AVAILABLE` for a blocked one: a probe that creates nothing. The cap is still read on the recomputed total under the cart lock; only the block and the open-order count need the phone lock.
21. **`amount_due` is a `PriceRead`** (`{amount_cents, currency}`, or null) on the checkout response, the order list and the order detail, like every other amount in the API. It replaces the plan's Q12 answer (a bare `amount_due_cents`). The `order_cash_placed` email payload keeps `amount_due_cents` with `currency`, as `order_payment_confirmed` keeps `total_cents`.
22. **The remaining probe is accepted.** A verified customer with a physical cart can still learn that a phone is blocked or has an open cash order: try cash with it and get `CASH_NOT_AVAILABLE` instead of an order. It is bounded by the 30-per-hour checkout limit, and the first probe that does not match places a real cash order on the prober's own account. From then on every cash checkout from that account is refused whatever the phone, until that order is handed over or cancelled (with the default `cash_max_open_orders = 1`). The answer never names the rule or the account.
    - **The bound holds only until VS-031.** Once a customer can cancel their own unpaid cash order (an `other` cancel, which writes no block and frees the slot), a prober can cancel each miss and probe again: about 30 phones per hour per verified account. VS-031 must resolve this (slice plan, VS-031 "Must resolve" item 1).
    - **A miss is not free for the phone's owner.** The prober's order carries that phone's hash, so the owner is refused cash until it is resolved, and an administrator who cancels it as `refused` or `no_show` blocks the phone. This is the risk ADR-024 d6 already accepts ("a customer can enter someone else's phone"): the administrator calls before printing and can clear a block.

## VS-031 follow-up (2026-10-24, owner decision)

23. **A cash order the customer cancelled themselves counts toward `cash_max_open_orders` for 24 hours**, for that customer and for that phone hash (amends d22, SRS §9 step 9 and BR-145, which counted only "unpaid, uncancelled" cash orders). This closes the probe d22 left open until VS-031: place a cash order on a phone, cancel it, probe again. Each self-cancelled miss now holds the prober's own account, and the phone, off cash for a day, as an open order would.
    - **What counts.** `orders.customer_cancelled_at`, set only by `POST /api/v1/me/orders/{id}/cancel` (never by an administrator's cancel, the hold release or a chargeback), with `customer_cancelled_at > now - 24h`. An order counts once, open or self-cancelled. `SqlCashChecks.open_order_count` reads it under the phone lock, as before, through the partial indexes `ix_orders_cash_self_cancel_user` and `ix_orders_cash_self_cancel_phone`.
    - **The window is a constant, not a setting** (`SELF_CANCEL_WINDOW` in `ordering/domain/cash.py`): no requirement asks to tune it, and a setting an administrator lowers to zero would reopen the probe.
    - **The boundary.** At exactly 24 hours the order no longer counts (`tests/integration/ordering/test_cash_self_cancel_window.py` tests -1 s, 0 and +1 s).
    - **What it costs.** A genuine customer who cancels a cash order and wants to re-order with cash waits a day or pays online; an administrator's `other` cancel (for a customer who phones in) does not count. The refusal stays the one `CASH_NOT_AVAILABLE` of d19.
    - **Rejected:** rate-limiting cash self-cancels (it bounds the probe rate but not each miss's cost, and needs its own counter) and accepting the wider bound (about 30 phones per hour per account).

## Phones from any country (2026-12-13, owner decision)

24. **Every phone may be any country's, and is stored in E.164**, validated and normalised by the `phonenumbers` library (libphonenumber's metadata) in `app.core.phone`. This amends decision 4 and BR-078's Lebanese-only rule; the delivery address itself stays Lebanese (BR-071).
    - **Where.** The checkout and offer-checkout contact phone, the address phone, the contact form, the custom request, the admin cash-block search and the `whatsapp_number` setting. The contact form and the custom request, free-form before, are now stored E.164 too; rows already stored keep their old spelling. The `whatsapp_number` setting now takes any spelling and stores the canonical form, where it used to refuse separators.
    - **Input.** The website sends `+<country code> <national number>` from a country picker (every region libphonenumber knows, searchable, Lebanon `+961` by default). A spelling with no `+` or `00` is read as Lebanese, so every request an older client sends means what it meant before.
    - **Validity.** A number must be valid for its country in libphonenumber's metadata, or be in a Lebanese range the old parser accepted (`[13-9]` + 6 digits, or `7x`/`8x` + 6 digits, after `+961`). libphonenumber calls some of those invalid (for example `+961 78 …`, `+961 7 …`); refusing them would lock out numbers customers already saved and new customers in the same ranges. A number with an extension or letters is refused.
    - **Hashes do not move.** Every spelling the old parser accepted gives the same E.164 string now (a frozen copy of it is the oracle in `tests/unit/core/test_phone.py`, by table and by property test), so every `contact_phone_hash` in `orders` and `cash_payment_blocks` keeps matching: no data migration and no rehash. `hash_phone` now refuses any string that is not its own canonical form, so a non-canonical E.164 (`+96103…`) cannot hash apart either.
    - **A stored number is not validated again.** Checkout re-spells the saved address phone with `canonical_phone`, which parses but does not judge validity, so a later metadata update in `phonenumbers` never locks a saved address out of checkout or changes its hash.
    - **Schema.** `ck_addresses_phone_e164` and `ck_orders_contact_phone_e164` become `^\+[1-9][0-9]{6,14}$` (migration `48cd79f0ba48`). The downgrade restores the Lebanese pattern and fails while a foreign number is stored, rather than rewrite personal data.
    - **Logs.** Redaction now covers any `+`-prefixed E.164 number inside text, as well as the bare `961…` form.
    - **One spelling out.** `normalise_phone` refuses any result that `canonical_phone` would re-spell (extra leading zeros, `+961 00 3…`), so `hash_phone` accepts everything it returns: a 422, never a 500.
    - **Library.** `phonenumbers` is pinned like every other dependency. A stored E.164 string is never re-spelled, but how a foreign number's national prefix is stripped comes from its metadata, so a version bump is a review point for the cash phone hash (money review, 2026-12-13).

## Consequences

- The plaintext phone exists only in `orders.contact_phone_snapshot`. Leaking `PHONE_HASH_SALT` lets the about 10^8 Lebanese numbers, and any one country's numbers, be brute-forced from block hashes; losing it makes every block stop matching by phone (they still match by `user_id`), and order hashes would have to be recomputed from the snapshots.
- A user who has a block row, or who cleared one, cannot be hard-deleted. VS-045's anonymisation must keep the row (it holds no readable personal data) rather than delete the user.
- The public settings response changed shape (2026-10-20): the frontend handoff records the removal.
- The checkout and order responses changed shape (2026-10-22): `amount_due_cents` became `amount_due`, and `cash_blocked` / `open_orders` became `CASH_NOT_AVAILABLE`. The frontend handoff records both; the frontend shows one message for `CASH_NOT_AVAILABLE`.

## Alternatives rejected

- **A `users` column for the block** - it cannot match a phone used by a second account (ADR-024 Consequences).
- **`ON DELETE SET NULL` on `cleared_by`** - contradicts database-design §14 and would erase who cleared a block; the purge cannot reach an administrator anyway.
- **Rotating the phone key like the IP salt (ADR-028)** - every existing block and open-order match would silently stop matching.
