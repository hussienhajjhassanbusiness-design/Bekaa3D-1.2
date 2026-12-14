# Bekaa3D Architecture Decision Records

**Recorded:** 2026-08-10

Only expensive-to-reverse decisions belong here. Folder names and small refactors do not.

## Index

- [ADR-001: Use PostgreSQL 16 as the primary database](ADR-001-use-postgresql-16.md)
- [ADR-002: Use UUID primary keys, time-ordered where available](ADR-002-uuid-primary-keys.md)
- [ADR-003: Keep V1 single-tenant](ADR-003-single-tenant-v1.md)
- [ADR-004: Use asynchronous I/O for API and persistence](ADR-004-async-io-stack.md)
- [ADR-005: Use Profile C Clean Architecture as a modular monolith](ADR-005-profile-c-modular-monolith.md)
- [ADR-006: Use secure cookie authentication, rotating refresh sessions, and admin MFA](ADR-006-cookie-authentication-and-mfa.md)
- [ADR-007: Version the REST API from day one and isolate admin routes](ADR-007-versioned-rest-api.md)
- [ADR-008: Represent money as integer cents with explicit currency](ADR-008-integer-cents-money.md)
- [ADR-009: Preserve business history with soft deletion and anonymisation](ADR-009-soft-delete-anonymisation-retention.md)
- [ADR-010: Use separate translation tables for bilingual content](ADR-010-translation-tables.md) — superseded by ADR-016
- [ADR-011: Use a transactional outbox and durable scheduled arq jobs](ADR-011-transactional-outbox-and-arq.md)
- [ADR-012: Use a payment-provider abstraction and independently verify payment](ADR-012-payment-provider-abstraction.md) — provider choice reopened by ADR-024
- [ADR-013: Centralize cross-context technical integrations behind shared ports](ADR-013-shared-external-integration-ports.md)
- [ADR-014: Use first-class entitlements and nginx-protected STL delivery](ADR-014-entitlements-and-protected-downloads.md) — superseded by ADR-019
- [ADR-015: Partition downloads and audit logs by month](ADR-015-partition-high-volume-logs.md) — downloads part superseded by ADR-019
- [ADR-016: Launch V1 English-only](ADR-016-english-only-v1.md)
- [ADR-017: Gate admin login on MFA rather than stepping up an existing session](ADR-017-login-gated-admin-mfa.md)
- [ADR-018: Store a per-user authentication epoch in PostgreSQL and check it on every authenticated request](ADR-018-authentication-epoch.md)
- [ADR-019: Deliver purchased STL files manually by email; the platform stores no STL files](ADR-019-manual-stl-delivery.md)
- [ADR-020: Use an optimistic `version` column for administrator edits](ADR-020-optimistic-versioning-for-admin-edits.md)
- [ADR-021: Scan the raw upload, then re-encode; store before the row commits](ADR-021-image-upload-pipeline.md)
- [ADR-022: Derive storefront commerce capabilities from product state only](ADR-022-storefront-commerce-capabilities.md)
- [ADR-023: Rank storefront search by relevance, fall back to trigram below five hits, and pin the mode in the cursor](ADR-023-storefront-search-order-and-fallback.md)
- [ADR-024: The courier prices and collects shipping; physical-only orders may be paid in cash on delivery](ADR-024-cash-on-delivery-and-courier-priced-shipping.md)
- [ADR-025: Admin order lines list their legal next actions; customers can check STL ownership; Turnstile captcha on five public forms](ADR-025-frontend-contract-decisions.md)
- [ADR-026: A refused captcha is `400 CAPTCHA_INVALID`, a Turnstile outage fails closed with `503`, and a coarse attempt limit runs before the captcha](ADR-026-captcha-refusal-and-outage.md)
- [ADR-027: Address book - required landmark notes, E.164 phones in a shared normaliser, a per-user write lock, and a first-address default](ADR-027-address-book-decisions.md)
- [ADR-028: Keyed, monthly-rotated IP hashes - a database salt plus an environment pepper, old salts deleted](ADR-028-keyed-monthly-rotated-ip-hashes.md)
- [ADR-029: Cart - hard-deleted lines, a type snapshot behind a composite FK, a first-add price snapshot, one cart lock and no product locks, a 50-line cap](ADR-029-cart-decisions.md)
- [ADR-030: Bring Your Idea submission - optional images under code-constant caps, a pre-parse attempt limit, private storage, expiry stamped at submission, and an admin notification category](ADR-030-bring-your-idea-submission.md)
- [ADR-031: Bring Your Idea pipeline - an API-streamed admin download until a server exists, a server-derived outcome, a bounded quote, and a cohort funnel](ADR-031-bring-your-idea-pipeline-and-api-streamed-download.md)
- [ADR-032: Checkout, idempotency and payment verification - two transactions around the provider call, verification after the 200, paid only on an exact match (VS-023)](ADR-032-checkout-idempotency-and-payment-verification.md)
- [ADR-033: Customer order read model - fixed schemas, `in_production` masked, flags from Payments, one payment shown (VS-025)](ADR-033-customer-order-read-model.md)
- [ADR-034: Offer submission and expiry - a list-price ceiling, the kill switch on new offers, the cooldown read after the insert, and a lock-then-recheck expiry job (VS-039)](ADR-034-offer-submission-and-expiry.md)
- [ADR-035: Offer negotiation - the agreed price capped at today's list price, a floor on customer counters, a stored reminder time, and one error order (VS-040)](ADR-035-offer-negotiation.md)
- [ADR-036: Payment recovery - release only on an explicit failed or expired, a 24 h manual release, manual confirm refuses a differing amount, alerts de-duplicated under an advisory lock (VS-024)](ADR-036-payment-recovery.md)
- [ADR-037: Accepted-offer checkout - the agreed price, the order inserted before the offer is locked, paid and auto-close inside the payment, and no stretch over a pause (VS-041)](ADR-037-accepted-offer-checkout.md)
- [ADR-038: Physical checkout and cash eligibility - a hash-only cash block table that can only reference a cash order, canonical phone spellings in the database, and a never-rotated phone-hash key (VS-028)](ADR-038-physical-checkout-and-cash-eligibility.md)
- [ADR-039: STL delivery workflow - Fulfillment owns the use case, Ordering keeps every `order_items` write, one transaction writes the delivery and its notices, the queue is keyset-paged by placement time (VS-023b)](ADR-039-stl-delivery-workflow.md)
- [ADR-040: Admin order queue, physical fulfillment and cash handover - forward edges only, one notice per order per visible step, the handover as the only cash writer, a queue that never lists an unpaid online order (VS-029)](ADR-040-admin-order-queue-fulfillment-and-cash-handover.md)
- [ADR-041: Receipt confirmation and problem report - physical lines only, first timestamp kept, a report is a linked contact message that alerts every administrator in the same transaction (VS-029b)](ADR-041-receipt-confirmation-and-problem-report.md)
- [ADR-042: Refunds, voids and chargebacks - an owed refund is checked first, a voided status closes an obligation unpaid, chargebacks are their own record that absorbs open refunds (VS-030)](ADR-042-refunds-voids-and-chargebacks.md)
- [ADR-043: Cancellation and returns - every cancel of a paid line refunds its whole remaining balance, one use case for the customer, the administrator and the transition endpoint (VS-031)](ADR-043-cancellation-and-returns.md)
- [ADR-044: Reviews and the Verified Purchase badge - the badge is a projection of current line facts, recomputed in Ordering's line writers; ratings are exact aggregates under the product lock (VS-036, VS-037) - Accepted](ADR-044-reviews-and-verified-purchase-badge.md)
- [ADR-045: Business analytics - per-line revenue from one read-only snapshot, a chargeback counted once, Beirut days, a reporting context that joins no other context (VS-043) - Accepted](ADR-045-business-analytics.md)
- [ADR-046: Customer data export - six data sets from one read-only snapshot, composed in the reporting context, streamed, 3 a day, audited before the first byte (VS-044) - Accepted](ADR-046-customer-data-export.md)
- [ADR-047: Account deletion by anonymisation - one transaction under a fixed lock order, every personal field stripped, records kept, requests queued behind it refused (VS-045) - Accepted](ADR-047-account-deletion-by-anonymisation.md)
- [ADR-048: Accepted payment methods per product - each physical product accepts online, cash or both, a cart pays only by a method every line accepts, and each order line snapshots what its product accepted (VS-049) - Accepted](ADR-048-accepted-payment-methods-per-product.md)
- [ADR-049: Manual payment - online orders are paid as arranged by the administrator with the customer, and confirmed by hand; no gateway, no crypto (VS-050) - Accepted](ADR-049-manual-payment.md)
- [ADR-050: Failed login audit - one counted row per account, IP and 15 minutes, in a transaction of its own - Accepted](ADR-050-failed-login-audit.md)
- [ADR-051: Seasonal promotions - an administrator-set price for a window, never a free product, never an offer's list price, and snapshotted on every order line (PR #71) - Accepted](ADR-051-seasonal-promotions.md)
- [ADR-052: Homepage hero image - one administrator-uploaded image in an audited setting, through the product-image pipeline (PR #71) - Accepted](ADR-052-homepage-hero-image.md)
- [ADR-053: Local media service and worker healthcheck - public media served read-only on :8001 in development, and an import-light worker probe (PR #71) - Accepted](ADR-053-local-media-service-and-worker-healthcheck.md)
- [ADR-054: Restore archived reference values - an archived category, material or colour comes back disabled, audited, never over a live slug or name (NEW-01) - Accepted](ADR-054-restore-archived-reference-values.md)
- [ADR-055: "Digital file" is the display name of the `stl` product type - any 3D design file format, same manual email delivery, internal names unchanged - Accepted](ADR-055-digital-file-display-name.md)
- [ADR-056: The cart shows its live-price subtotal and total, and the manual payment hold period is public - Accepted](ADR-056-cart-totals-and-public-manual-hold.md)
- [ADR-057: The admin order list shows awaiting-payment orders, the admin home is a "To do" page, payments list newest first, and history names the admin who acted - Accepted](ADR-057-admin-to-do-and-awaiting-payment-queue.md)
- [ADR-058: Fewer emails, a daily admin digest, and a sending quota the outbox respects - Accepted](ADR-058-email-reduction-and-sending-quota.md)
- [ADR-059: A product may carry one YouTube or Vimeo video link, embedded through the privacy players; no video uploads - Accepted](ADR-059-product-video-link.md)
- [ADR-060: Continue with Google: a server-side OAuth 2.0 flow, accounts that may have no password, administrators excluded - Accepted](ADR-060-google-login.md)

## Governance

- Do not rewrite accepted ADR history. A changed decision gets a new ADR that supersedes the old one.
- If a requirement changes, update the requirements/design first when applicable, then record the architecture consequence.
- Do not create ADRs for reversible implementation details.
