# Frontend handoff pack

> **OpenAPI.** This folder no longer keeps its own `openapi.json`. The one source is the backend's [`docs/frontend-handoff/openapi.json`](../../../docs/frontend-handoff/openapi.json) in this repository: `scripts/export_openapi.py` regenerates it and the backend's `tests/unit/test_openapi_snapshot.py` fails when it drifts from the code. Every `openapi.json` mentioned in the frontend means that file.

> **Authority notice (updated 2026-12-02).** The status table below is current. [`BACKEND-RESPONSE.md`](BACKEND-RESPONSE.md) in this folder is a **historical** snapshot from backend commit `d1c1cf1` (2026-10-12): its "not built yet" answers are stale. The authority, in order, is: (1) the running backend `/openapi.json`; (2) the backend's [`docs/frontend-handoff/openapi.json`](../../../docs/frontend-handoff/openapi.json), pinned by the backend's snapshot test; (3) backend implementation and runtime evidence. See [`CURRENT-BACKEND-DRIFT-AUDIT.md`](CURRENT-BACKEND-DRIFT-AUDIT.md) and the backend's [`docs/frontend-handoff/API-CONTRACT-AUDIT.md`](../../../docs/frontend-handoff/API-CONTRACT-AUDIT.md).

The backend's answer to the three frontend request files in [`../frontend-requests/`](../frontend-requests/).

| File | What it is |
|---|---|
| [`BACKEND-RESPONSE.md`](BACKEND-RESPONSE.md) | Every item of `docs/frontend-requests/BACKEND-UNLOCK-HANDOFF.md` answered by its ID, in the format of `docs/frontend-requests/BACKEND-RESPONSE-TEMPLATE.md` |
| [`openapi.json`](../../../docs/frontend-handoff/openapi.json) | The OpenAPI 3.1 document for everything that is built, generated from the code |
| [`../../scripts/dev_seed.py`](../../scripts/dev_seed.py) | The development seed: an administrator with MFA, a verified customer, a small catalogue |
| [`../../scripts/export_openapi.py`](../../scripts/export_openapi.py) | Regenerates `openapi.json` |

## Read this first

1. **Field lists are in `openapi.json`, not in the prose.** A response block names a schema; look it up under `components.schemas`.
2. **Two decisions removed parts of what you asked about.** ADR-019: the platform stores and serves no STL files, so there are no entitlements, library, downloads or asset uploads. ADR-024: the platform charges no shipping, so there are no shipping zones or free-shipping threshold. See [section 3 of the response](BACKEND-RESPONSE.md#3-removed-by-adr-019-and-adr-024).
3. **Everything in the table below is built** (updated 2026-12-02). Cart, checkout, payments, orders, refunds, addresses, contact and Bring Your Idea were marked *provisional* when this pack was written; they now exist, and `openapi.json` is their contract. The remaining gaps are server work (VS-020, VS-021, VS-047, VS-048) and the open items in the backend's [`docs/frontend-handoff/BACKEND-BUG-REGISTER.md`](../../../docs/frontend-handoff/BACKEND-BUG-REGISTER.md).
4. **Some items the request calls "confirmed" are not.** The list is in [section 6](BACKEND-RESPONSE.md#6-corrections-to-confirmed-items-in-the-request).

## Start the backend

From the repository root:

```sh
cp .env.example .env            # then replace every placeholder secret with one you generate
docker compose up -d --build
docker compose exec api alembic upgrade head
docker compose run --rm -T -e PYTHONPATH=src api python - < scripts/dev_seed.py
```

The last command prints the seed accounts' credentials **once**. Keep them in a password manager or your own git-ignored file. Details, the email workaround and the image-serving gap are in [A2](BACKEND-RESPONSE.md#domain--item-a2--local-backend-startup), [A3](BACKEND-RESPONSE.md#domain--item-a3--test-account-and-fixture-provisioning) and [B4](BACKEND-RESPONSE.md#domain--item-b4--imageasset-url-format).

## Status of every item

**Built**: exists in the backend (contract in `openapi.json`). **Removed**: will never exist. Updated 2026-12-02; the slice is where it was built.

| ID | Item | Status | Backend slice |
|---|---|---|---|
| A1 | OpenAPI / schema source | Built | VS-005 |
| A2 | Local backend startup | Built | VS-001 |
| A3 | Test accounts and fixtures | Built (seed); production email adapter not built (VS-021) | — |
| B1 | Public settings | Built | VS-007 |
| B2 | Catalogue public list | Built | VS-015, VS-016 |
| B3 | Product detail | Built | VS-015 |
| B4 | Image URL format | Built; served locally by the compose `media` service (ADR-053), by nginx in production (VS-020) | VS-014 |
| B5 | Search suggestions | Built | VS-016 |
| C1 | Validation-error shape | Built | VS-001 |
| C2 | Cursor pagination | Built | VS-008 onward |
| C3 | Address book | Built | VS-026 |
| C4 | Shipping zones | **Removed (ADR-024)** | — |
| C5 | Cart | Built | VS-022 |
| C6 | Checkout | Built | VS-023, VS-028 |
| C7 | Payment verification | Built: manual provider confirmed by the administrator (ADR-049); a live gateway is deferred (VS-032) | VS-023 to VS-025, VS-050 |
| C8 | Order status and actions | Built | VS-023, VS-025, VS-029 |
| C9 | Entitlements / library | **Removed (ADR-019)** | — |
| C10 | STL download | **Removed (ADR-019)** | — |
| C11 | Ownership check | Built: `GET /me/stl-ownership`; Account → My STL files (FE-07) | VS-015; VS-023 |
| C12 | Idempotency-Key | Built | VS-023 |
| P1-1 | Admin authorization source | Built | VS-005, VS-006 |
| P1-2 | Admin MFA | Built | VS-005 |
| P1-3 | Admin settings | Built | VS-007 |
| P1-4 | Admin customers | Built | VS-009 |
| P1-5 | Admin reference data | Built | VS-010 |
| P1-6 | Admin product CRUD | Built | VS-013 |
| P1-7 | Admin image upload | Built | VS-014 |
| P1-8 | Admin STL asset upload | **Removed (ADR-019)** | — |
| P1-9 | Admin entitlement grant | **Removed (ADR-019)** | — |
| P1-10 | Admin payments | Built | VS-024, VS-050 |
| P1-11 | Admin order fulfillment | Built | VS-023b, VS-029 |
| P1-12 | Cancellation and returns | Built | VS-031 |
| P1-13 | Refunds | Built | VS-030 |
| P2-1 | Captcha provider | Built: Cloudflare Turnstile (ADR-026) | VS-033 |
| P2-2 | Bring Your Idea | Built | VS-034, VS-035 |
| P2-3 | Contact form | Built | VS-033 |
| P2-4 | Admin contact queue | Built | VS-033 |
| P2-5 | Notifications | Built | VS-008 |
| P2-6 | Password reset | Built | VS-004 |
| P2-7 | Turnstile on register | Built (register, resend, reset request) | VS-033 |
| P2-8 | Rate-limit shape | Built | VS-002 |

Totals: 36 built, 5 removed, 0 not built.

## Keeping this pack true

- `openapi.json` cannot go stale on `main`: `tests/unit/test_openapi_snapshot.py` fails until it is regenerated with `python scripts/export_openapi.py`.
- When something new is built or changes, update the table above; `openapi.json` carries the fields.
- The slice status table is at the top of [`../plans/backend/vertical-slice-plan.md`](../plans/backend/vertical-slice-plan.md).
