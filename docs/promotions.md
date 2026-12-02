# Promotions (seasonal price campaigns)

Administrator-created store or product campaigns: Eid, Ramadan, Christmas, Independence Day,
seasonal sales. A promotion is **not** an offer (a negotiation with one customer, [offers.md](offers.md))
and **not** a coupon (nothing is entered or redeemed). While it is active it lowers the price
the shop charges. The server owns the price: no client computes a discount.

Decisions: [ADR-051](adr/ADR-051-seasonal-promotions.md). Rules: SRS §3.13 (BR-151 to BR-157).
Code: `app/catalog/domain/promotions.py` (rules), `app/catalog/application/commands/promotion_admin.py`
(writes), `app/catalog/infrastructure/promotion_repository.py`, `app/catalog/api/promotions.py`.
Migrations `b7c41e2a9d10`, `d4a8f2c61b09`.

## Model

`promotions` columns:

- `id`, `name`, `badge_text?`
- `discount_type` (`percentage` | `fixed`), `discount_value`, `currency?`
- `scope` (`all` | `physical` | `stl` | `selected`)
- `starts_at`, `ends_at` (exclusive)
- `is_active`, `created_at`, `updated_at`

`promotion_products` (`id`, `promotion_id`, `product_id`, `created_at`, `deleted_at`) holds a
`selected` promotion's products:

- A product removed from the promotion is soft-deleted, and adding it back inserts a new row.
- `uq_promotion_products_live` allows one live row per pair.

| Rule | Domain | Database |
|---|---|---|
| `percentage`: a whole percent from 1 to **90** | `validate_promotion` | `ck_promotions_percentage_range` |
| `fixed`: 1 to 100 000 000 cents | `validate_promotion` | `ck_promotions_fixed_range` |
| `fixed` is in `USD`; a percentage has no currency | `normalized` sets it | `ck_promotions_currency` |
| value above 0; `starts_at < ends_at`; non-blank name and badge | `validate_promotion` | `ck_promotions_*` |

`status` is derived, never stored:

- `inactive`: switched off.
- `scheduled`: `now < starts_at`.
- `ended`: `now >= ends_at`.
- `active`: otherwise.

## The price rule

- Only an `active`-status promotion whose scope covers the product applies.
- `percentage`: the discount is `price × value / 100`, rounded half up to a cent.
- `fixed`: the discount is `value` cents. It applies only to a product priced in its currency.
- **Never free.** A promotion that would bring a product to 0 or below does not apply to that
  product. The product keeps its list price, or the next-best promotion's price. A promotion
  that would change nothing (1 % of 10 cents) does not apply either.
- **No stacking.** When several promotions cover a product, only the one giving the lowest
  price applies. Ties go to the one ending first, then the lowest id.

## Where the price is applied

| Read | Effect |
|---|---|
| `GET /api/v1/products`, `/products/{slug}` | `price` is the price charged now, `list_price` the product's own, and `promotion` the one applying, or null |
| Cart (`SqlCartProductReader`) | `current_price` is the promotional price. A promotion starting or ending after add-to-cart is a normal price change: `price_changed`, then `409 CART_PRICE_CHANGED` at checkout until confirmed |
| Checkout (cart) | Each line is priced at the promotional price. The active promotions are share-locked until commit (ADR-051 d9). The cash cap and other cash checks use the discounted total |
| Orders | `order_items` snapshots `unit_price_cents` (charged), `list_price_cents_snapshot` and `promotion_id` (set only if that promotion set the price). Later promotion changes never touch a placed order |
| Offers | **Never** the promotional price (BR-090). The `minimum_offer_percentage` floor, the ceiling, counter bounds and the accept cap all use the list price |
| Offer checkout | Charges `min(agreed price, today's price)`, so a promotion started since acceptance still reaches the customer (ADR-051 d7) |
| Admin products | Unchanged: `price` there is the editable list price |
| Storefront price filter and sort (CC-01, 2026-12-02) | `price_min_cents` / `price_max_cents` and the `price` / `-price` sorts compare the promotional price. It is computed in SQL from the same active promotions the page prices with (`effective_price` in `storefront_query.py`), so a listed item always matches by the `price` it shows. With no active promotion the query is unchanged |
| Wishlist (CC-02, 2026-12-02) | `GET /me/wishlist` items carry `price_cents` (the promotional price), `list_price_cents` and `promotion` (`ProductPromotionRead`), like product reads |

## Concurrency

- Ending or editing a promotion (`PATCH`, which locks the row `FOR UPDATE`) waits for every
  checkout that already read it `FOR SHARE`. So no order commits at a promotional price after
  the promotion's end was written.
- A promotion *starting* is time-based. A checkout already priced at the list price stays at
  the list price.
- Test: `tests/concurrency/test_promotion_checkout_race.py`.

## Endpoints

| Route | Notes |
|---|---|
| `GET /api/v1/admin/promotions` | Newest first, at most 200 |
| `POST /api/v1/admin/promotions` | CSRF; `201`; audited `promotion.created` |
| `GET /api/v1/admin/promotions/{id}` | |
| `PATCH /api/v1/admin/promotions/{id}` | CSRF; partial. The merged promotion is validated as a whole. `{"active": false}` switches it off. Audited `promotion.updated`; a no-op writes no audit row |
| `GET /api/v1/promotions` | Public, rate limited: the promotions active now, soonest ending first, without product lists |
| `GET /api/v1/products?promotion_id=` | The products an active promotion covers (live rows only); an unknown or non-active one lists nothing. A covered product the promotion skips (it would price it at 0 or below) is listed at its list price with `promotion: null` |

- Admin routes sit behind the admin boundary: an administrator with MFA; a customer gets `404`.
- Responses carry `currency` (`USD` for a fixed discount, null for a percentage).
- Refusals: `422 VALIDATION_ERROR` with `errors[].loc = ["body", <field>]`, and `403 CSRF_INVALID`.
- There is no delete: switch a promotion off or let it end. The audit log and the soft-deleted
  product rows keep its history.
