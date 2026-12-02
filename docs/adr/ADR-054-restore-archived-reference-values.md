# ADR-054: Restore archived reference values - an archived category, material or colour comes back disabled, audited, never over a live slug or name

**Status:** Accepted (2026-12-02).
**Date:** 2026-12-02
**Source basis:** Owner decision of 2026-12-02 on NEW-01 (`docs/frontend-handoff/BACKEND-FEATURE-REQUESTS.md`). Amends [`docs/reference-data.md`](../reference-data.md) (VS-010), which made archiving terminal in V1. SRS BR-132 (administrator writes are audited); [ADR-009](ADR-009-soft-delete-anonymisation-retention.md) (nothing is hard-deleted).
**Applies first to:** `POST /api/v1/admin/{categories,materials,colours}/{id}/restore`.

## Context

`DELETE` archives a reference value: it sets `deleted_at`, clears `is_active` and releases the slug (categories) or name (materials, colours). VS-010 shipped no way back, so a value archived by mistake could only be re-created under a new id. Manual testing of the admin's Archived tab asked for a restore.

## Decision

1. **One restore route per resource**, `POST .../{id}/restore`, admin + MFA + CSRF like the other reference-data writes. `200` returns the detail.
2. **Restore lands in disabled**, never live: `deleted_at = NULL`, `is_active = false`. The administrator publishes it with the existing `PATCH {is_active: true}`. `ck_<table>_archived_not_active` already allows that state, so there is no migration.
3. **The live-unique indexes decide conflicts.** If a live category took the slug, restore answers `409 SLUG_CONFLICT`; the optional body `{"slug": "..."}` restores it under a new one (same rules as create). Materials and colours take an optional `{"name": "..."}` and answer the same `409 SLUG_CONFLICT` for a taken name (the code the create route already uses). Nothing is pre-checked by reading.
4. **Only an archived row can be restored.** A live or disabled one answers `409 INVALID_STATE_TRANSITION`. The row is locked (`FOR UPDATE`) before the check, so two racing restores restore once.
5. **Audited** as `category.restored`, `material.restored`, `colour.restored`, with the whole row before and after, in the same transaction.
6. **Products are not touched.** An archived value never had live products (`CATEGORY_IN_USE`), and soft-deleted products keep their reference either way.

## Consequences

+ An archive is no longer a one-way mistake; the audit trail shows both directions.
+ No schema change and no new error code.
- `PATCH` still refuses an archived row, so restore is the only way back; that keeps archive and edit separate.
