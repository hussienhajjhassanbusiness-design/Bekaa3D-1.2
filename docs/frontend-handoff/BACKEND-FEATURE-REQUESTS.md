# Backend Feature Requests and Integration Gaps

Date 2026-11-26, updated 2026-12-02. IDs follow [API-CONTRACT-AUDIT.md](API-CONTRACT-AUDIT.md).

**Everything requested here is built**, on both sides. The two contract changes (CC-01, CC-02),
the proposed restore endpoint (NEW-01) and every frontend integration (FE-01 to FE-08) are done;
the table below says where. Only the optional ideas remain, and none is planned.

## Done

| ID | What | Backend | Frontend |
|---|---|---|---|
| CC-01 | Price filter and price sort use the promotional price | Computed in SQL from the active promotions the page prices with (`effective_price`, `catalog/infrastructure/storefront_query.py`); paging stays keyset on `(price, id)`; with no active promotion the query is unchanged. Tests: filter, rounding, sort and paging with active promotions (`tests/integration/catalog/test_promotions_api.py`). Docs: `docs/storefront-catalogue.md`, `docs/promotions.md` | No change needed: `/shop` already sends the same parameters |
| CC-02 | Wishlist shows the promotional price | `WishlistItemRead`: `price_cents` is now the effective price, plus `list_price_cents` and `promotion` (`ProductPromotionRead`) | Account → Wishlist shows the price with the list price struck through, like product cards |
| NEW-01 | Restore an archived category, material or colour | `POST /api/v1/admin/{categories,materials,colours}/{id}/restore` ([ADR-054](../adr/ADR-054-restore-archived-reference-values.md), `docs/reference-data.md`): restores to **disabled**; optional `slug` (categories) or `name` (materials, colours) when the old one was reused (`409 SLUG_CONFLICT` otherwise); `409 INVALID_STATE_TRANSITION` if not archived; audited `<type>.restored`; no migration | A Restore action on archived rows (Categories → Archived tab; Materials and Colours lists), with a confirmation that takes a new slug or name when needed |
| FE-01 | Manual provider: correct outcome after checkout | none needed | `next_step: await_admin_contact` handled (PR #73) |
| FE-02 | Reviews and the Verified Purchase badge | VS-036 | Product reviews, write and edit, Account → Reviews (PR #73) |
| FE-03 | Review moderation | VS-037 | Admin → Reviews (PR #74) |
| FE-04 | Account deletion | VS-045 | Account → privacy section (PR #73) |
| FE-05 | Customer data export | VS-044 | Account → privacy section (PR #73) |
| FE-06 | Business analytics | VS-043 | Admin → Analytics (PR #74) |
| FE-07 | My STL files | `GET /me/stl-ownership?product_id=` (one product per call; there is no list route) | Account → My STL files: candidates from the customer's paid STL order lines, each confirmed by `GET /me/stl-ownership`. Ownership only, no downloads (ADR-019). The route answers `owned: false` for a product that is hidden now, so a paid file whose product was hidden drops off the list (the order page still shows the line) |
| FE-08 | Audit log viewer | VS-012 | Admin → Audit log (PR #74) |

## Optional features

| ID | Priority | Idea | Notes | Migration |
|---|---|---|---|---|
| OPT-01 | P3 | Promotions list pagination and search | `GET /admin/promotions` returns the newest 200; a handful of campaigns a year makes this a future concern | no |
| OPT-02 | P3 | Category-scoped promotions | New scope `category` plus `category_ids`; same no-stacking rule | yes (`promotion_scope` enum value, link table) |
| OPT-03 | P3 | Record the applied promotion on order lines | **Done in PR #71**: `order_items.promotion_id` and `list_price_cents_snapshot` (migration `d4a8f2c61b09`, `docs/promotions.md`) | done |
| OPT-04 | P3 | Admin-initiated offers | Offers are customer-submitted by design (`docs/offers.md`); the admin can already counter. Needs a product decision before any design | yes |
| OPT-05 | P3 | Customer payment-status route and return-URL contract | Only relevant to a redirecting live provider (VS-032, deferred by ADR-049); customers read status from `GET /me/orders/{id}` | no |
