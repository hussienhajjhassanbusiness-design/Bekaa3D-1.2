# ADR-051: Seasonal promotions - an administrator-set price for a window, never a free product, never an offer's list price, and snapshotted on every order line

**Status:** Accepted (2026-12-02).
**Date:** 2026-12-02
**Source basis:** Owner decision of 2026-12-02 approving promotions as new V1 scope (PR #71), after the PR #71 review (money and SRS reviews: offer floor stacking, a $0 price, no currency, no snapshot, hard-deleted join rows). SRS BR-090, BR-145, §7.2, §11.3, §11.5; [ADR-008](ADR-008-integer-cents-money.md) (USD only); [ADR-034](ADR-034-offer-submission-and-expiry.md), [ADR-035](ADR-035-offer-negotiation.md), [ADR-037](ADR-037-accepted-offer-checkout.md); [ADR-043](ADR-043-cancellation-and-returns.md) d12.
**Amends:** [ADR-037](ADR-037-accepted-offer-checkout.md) decision 1 ("the price is the offer's `agreed_amount_cents`; the list price is never read"), by decision 7. SRS §11.3 ("even if the list price later changes"), by decision 7. SRS BR-090 and §11.5 are reworded, not changed (decision 6).
**Applies first to:** PR #71. Tables `promotions`, `promotion_products`; `order_items.list_price_cents_snapshot`, `order_items.promotion_id`. Migrations `b7c41e2a9d10`, `d4a8f2c61b09`. Routes in [`docs/promotions.md`](../promotions.md).

## Context

The shop runs campaigns (Eid, Ramadan, Christmas). The SRS has no promotions: §31 defers *coupons* (a code a customer redeems), which this is not. PR #71 added promotions by lowering `CartProduct.price_cents`, the one price cart, checkout, order lines and offers all read. The review found five problems with that:

- The offer floor and the accept cap moved with the promotion, so discounts stacked. A 50 % promotion let a 70 % floor accept 35 % of the list price.
- A 100 % or oversized fixed discount priced a product at $0. Checkout then refused `zero_total`, cash refused the free line, and a $0 STL in a mixed order was given away.
- A fixed discount stored cents without a currency.
- Order lines kept no record of the list price or the promotion, so the discount could not be reported later.
- Removed products were hard-deleted from the promotion.

## Decision

1. **New scope, owner-approved.** A promotion is an administrator-created campaign that lowers the price the shop charges for the products in its scope while it is active. It is not an offer, which is a negotiation with one customer, and not a coupon, because nothing is entered or redeemed. Coupons stay deferred (§31).
2. **One price rule, applied in the catalogue.** `apply_best` in `app.catalog.domain.promotions` is the only code that computes a promotional price. `SqlCartProductReader` applies it for the cart and checkout. The storefront applies the same function, so the price shown is the price charged. Ordering never computes a discount.
3. **Bounds, in the domain and as CHECKs.**
   - `percentage` is a whole percent from 1 to **90**.
   - `fixed` is 1 to 100 000 000 cents (USD 1 000 000) in the shop's currency. `currency` is `USD` on a fixed promotion and NULL on a percentage one (`ck_promotions_currency`).
   - The other CHECKs: `ck_promotions_percentage_range`, `ck_promotions_fixed_range`, `ck_promotions_discount_positive`, `ck_promotions_window_order`.
   - A fixed discount applies only to a product priced in its own currency.
4. **Never a free product (BR-152).**
   - A promotion that would bring a product to 0 or below does not apply to that product. The product keeps its list price, or the next-best promotion's price. This also covers rounding: 90 % of 1 cent.
   - Checkout therefore never sees a promotional $0 line. The `zero_total` and free-line cash refusals (BR-145, ADR-043 d12) stay for a product whose own list price is 0.
5. **No stacking (BR-154).** When several promotions cover a product, only the one giving the lowest price applies. Ties go to the one ending first, then the lowest id.
6. **Offers stay on the list price (BR-090).** The submission floor (`minimum_offer_percentage`), the ceiling, a counter's bounds and the accept cap (ADR-035 d1) all use `CartProduct.list_price_cents`, never the promotional price. A promotion never makes a lower offer acceptable.
7. **Offer checkout charges the lower of the agreed price and today's price.**
   - The order is charged `min(agreed_amount_cents, price_cents)`, where `price_cents` is today's price, promotional while one applies. A customer with an accepted offer never pays more than the shop now asks.
   - The agreed price itself stays frozen (BR-085).
   - If today's price is 0 (the product's list price was set to 0 after acceptance), the checkout is refused `zero_total`.
8. **Every order line snapshots its list price and promotion (BR-155).**
   - `order_items.list_price_cents_snapshot` (NOT NULL) and `order_items.promotion_id` (FK, RESTRICT) are written at checkout.
   - `promotion_id` is set only when that promotion set the price charged.
   - CHECKs: `ck_order_items_list_price` (`list_price_cents_snapshot >= unit_price_cents`) and `ck_order_items_promotion_discounts` (a promotion line is below its list price).
   - Existing lines are backfilled with `list_price_cents_snapshot = unit_price_cents`, the best record left. No production data exists yet.
   - Nothing that happens to a promotion later touches a placed order. Refunds, chargebacks, retries and reports all read the snapshots.
9. **A promotion change waits for the checkouts priced under it.**
   - Cart and offer checkout read the active promotions `FOR SHARE` (`get_many(..., for_checkout=True)`), and hold them until commit. In ADR-036 d14's global order this sits right after `carts`, before any `orders` lock.
   - An administrator's update locks the promotion `FOR UPDATE`, so ending or editing one waits for those checkouts to commit. No order commits at a price whose promotion was already ended.
   - A promotion *starting* is a matter of time, not a row change. A checkout already priced at the list price is not repriced; the cart's price-change confirmation (§7.2) covers the customer.
   - Cart views read without locks.
10. **Nothing is deleted.**
    - There is no delete endpoint: a promotion is switched off (`active: false`) or left to end.
    - A product removed from a `selected` promotion is soft-deleted (`promotion_products.deleted_at`); adding it back inserts a new row. `uq_promotion_products_live` keeps one live row per pair.
    - The join's FK to `promotions` is RESTRICT, not CASCADE.
11. **Writes are application commands.** `CreatePromotion` and `UpdatePromotion` (`app.catalog.application.commands.promotion_admin`) validate, write and audit (`promotion.created` / `promotion.updated`, with before and after) in the request's transaction. A no-op update writes nothing. The router is thin.
12. **Not repriced in V1.** The storefront's price filter and price sort, and wishlist rows, use the list price.

## Consequences

+ A promotion can neither cut through the offer floor nor give a product away. The money rules (cash cap on the recomputed total, BR-145) apply to the discounted total unchanged.
+ "How much did Eid cost us" can be answered later from the line snapshots.
- An offer may agree a price above today's promotional price. The customer then pays the lower one (decision 7), so the offer is worth less than it looked. The owner accepts this.
- Ending a promotion can wait as long as the slowest checkout holding it, at most a few seconds.
- A promotion that would zero a cheap product silently skips it. The admin form should say so (frontend follow-up).
- Downgrading `d4a8f2c61b09` drops the soft-deleted `promotion_products` rows: the old key cannot hold them. This is development only.
