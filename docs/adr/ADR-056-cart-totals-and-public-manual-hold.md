# ADR-056: The cart shows its live-price subtotal and total, and the manual payment hold period is public

**Status:** Accepted (2026-12-09).
**Date:** 2026-12-09
**Source basis:** Owner's live customer walkthrough of 2026-12-09 (items 5, 8, 9, 12, 13 and 18).
**Amends:** VS-022 plan §3.6 ("no total is exposed"); the public settings allowlist of VS-028.

## Context

Customers could not see what they would pay before placing an order. `CartRead` had no total, and the frontend is barred from summing prices itself, so the cart and checkout said only "calculated when you place your order". Separately, checkout's transfer option must tell the customer how long their unpaid order is held, and that duration lives in `manual_payment_hold_period`, which was private.

## Decision

1. **`CartRead` gains `subtotal` and `total`** (`PriceRead | null`). Both come from `checkout_rules.cart_totals`: the live price times quantity of every line, with no tax and no shipping, through the same `_totals_of` that checkout's own `totals` uses, so the two cannot drift apart.
2. **They are null** when the cart is empty or checkout would refuse a line: no live USD price (no longer listed), a purchase refusal (unavailable, WhatsApp only) or a quantity over the line cap. No honest figure exists for a cart checkout would refuse.
3. **Checkout still recomputes the total under its locks** and charges that. The cart figure is a preview: a price change is still refused until the customer accepts it, and an already-owned digital file is still dropped at checkout, in which case the order total is lower than the preview.
4. **`manual_payment_hold_period` becomes the seventh public setting**, served in seconds by `GET /api/v1/settings/public`. It is an operating fact the customer is told anyway, not an abuse limit, so publishing it reveals nothing exploitable. The registry flag and `PublicSettingsRead` change together, as `settings-registry.md` requires.
5. **STL delivery time promise (SRS §30.2) is decided by the owner:** "Emailed to you within 24 hours after payment", shown on the STL product page and at checkout (§10.2). For a transfer order, payment means the administrator's confirmation.
6. **The cancel dialog states the ADR-038 d23 rule exactly only when it is certain.** `OrderDetailRead.cancel_blocks_next_cash` is true for a cancellable cash order while `cash_max_open_orders` is 1; the dialog then says "If you cancel, cash payment won't be available for your next order for 24 hours." Otherwise it says "Cancelling may affect cash payment on your next order for 24 hours." The limit itself stays private: only this one derived flag, on the customer's own order, is served.
7. **The ready date is labelled as an estimate** (BR-037): "Estimated ready for pickup from …" for pickup orders, "Estimated dispatch" for delivery, for the customer and the administrator alike.

## Consequences

+ The cart shows a subtotal and checkout shows the total above "Place order", both from the server.
+ The transfer copy states the real hold period, and an administrator's change to it reaches the page.
- The hold sentence assumes the transfer goes through the manual provider (ADR-049), the only one configured in V1. If an online gateway is ever configured alone, its order is held only for `checkout_hold_period`, and the copy must change with it.
- The cart read now has a money field. It is display-only, and nothing reads it back.
