# ADR-055: "Digital file" is the display name of the `stl` product type - any 3D design file format, same manual email delivery, internal names unchanged

**Status:** Accepted (2026-12-08).
**Date:** 2026-12-08
**Source basis:** Owner decision of 2026-12-08: the company now sells digital 3D design files in any format, not only STL.
**Amends:** [ADR-019](ADR-019-manual-stl-delivery.md) (the name customers and administrators see; its delivery rules are unchanged).

## Context

Every visible text called the digital product "STL" or "STL file": the product type badge, the shop, the cart and checkout, the final-sale consent, the account's file list, the admin product form, the delivery queue, analytics, notifications, the delivery email's button and the API's problem titles. The owner now sells 3D design files in other formats too (OBJ, 3MF, STEP and so on), so "STL" no longer describes what a customer buys.

## Decision

1. **The display name is "Digital file"**, or "digital design file" where a sentence needs the longer form (page title, hero and about copy, terms). The line under a digital item reads "Digital file — sent to your email after payment".
2. **Every visible text uses it:** customer pages, admin pages, the email action label, in-app notification titles and bodies, frontend error messages, and the API's user-facing problem titles and details.
3. **Internal names do not change.** The `product_type` / `ProductType` value stays `stl`, as do API fields and enums, database columns, constraints and migrations, code identifiers, the notification template `order_stl_delivered`, the event `stl.delivered`, audit action names, and route paths (`/account/stl-files`, `/admin/stl-deliveries`, `/api/v1/admin/stl-deliveries`), so existing links, stored rows and audit history keep working.
4. **ADR-019's delivery rules apply to any format.** The administrator emails the file from their own drive, the line waits in `awaiting_delivery`, ownership is a paid unrefunded line, and the platform stores no design file.
5. **The digital final-sale consent gets a new version.** Its wording now covers any digital design file ("digital design files are sold as final sale"), so `DIGITAL_TERMS_VERSION` moves from `2026-10-17` to `2026-12-08` (owner decision of 2026-12-08). Orders placed before keep `2026-10-17`, the version their customer accepted.

## Consequences

+ The storefront describes what is actually sold, and no schema, API contract or stored data changes.
+ Developer-facing text (OpenAPI summaries, code comments, docs, the SRS) still says STL. Read it as the internal name of the same product type.
- The internal name and the display name now differ. The glossary records both, so new code keeps `stl` and new UI text says "Digital file".
