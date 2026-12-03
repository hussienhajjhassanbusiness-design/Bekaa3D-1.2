# Final Acceptance Checklist

> **DRAFT.** Tick items only with evidence (command output, test report or real-browser run).
> Date of draft: 2026-11-26.

## A. Merge and build (backend)

- [ ] Merge `feat/homepage-hero-image` (includes `feat/promotions`) into `main`, without the stray `.gitignore` change
- [ ] `docker compose config --quiet` passes
- [ ] `docker compose up -d`: every service running; api, postgres, redis, clamav and worker `healthy`
- [ ] `docker compose exec api alembic upgrade head`, then `alembic current` = `e3b7d1a9c5f2 (head)` (after the NV-01 PR; `d4a8f2c61b09` before it)
- [ ] `scripts/export_openapi.py` produces no diff against `docs/frontend-handoff/openapi.json`

## B. Backend quality gate (NV-03)

- [ ] `ruff check`, `ruff format --check`, `mypy` (strict): clean
- [ ] Unit suite: all pass
- [ ] **Full** integration suite, run once with the test environment: `.env.example` plus
      `PHONE_HASH_SALT=test-only-phone-hash-salt-0123456789abcdef`, so the placeholder salt does
      not trip the production/staging startup tests. Last full run, 2026-11-24 (before the hero
      and worker changes): 6,986 passed, 21 failed, all 21 explained and passing on rerun
      (BACKEND-BUG-REGISTER RES-03, RES-04)
- [x] Targeted since then: promotions API and pricing, settings, hero image (268), media
      service and worker probe (22). All pass
- [x] **NV-03 closed 2026-12-03:** #76 green in CI, then a full local run on main plus the NV-01 PR: 7,150 passed, 4 failed, all 4 explained (two writer-guard lists and one test pinning the old void rule, all fixed in this PR; `test_concurrent_workers_deliver_every_message_exactly_once[2]` flaky under load, passes on rerun).

## C. Frontend quality gate

- [ ] `npm run lint`, typecheck (`tsc --noEmit`): clean
- [ ] `npm test` (Vitest): all pass. Last full run: 2,481 tests
- [ ] `npm run build`: passes
- [ ] Full Playwright smoke suite: all pass. Last full run: 250; focused hero spec 5/5 on 2026-11-26

## D. Real-backend acceptance (no mocking, localhost:3000 → :8000, media :8001)

- [x] Seasonal promotions: 18/18 (2026-11-24, `bekaa3D/docs/backend-handoff/REAL-BACKEND-ACCEPTANCE.md`)
- [x] Hero image upload, refusal and restore: 22/22 (2026-11-26)
- [x] Hero image shows after save: same browser, already-open tab after a refresh, separate session: 12/12 (2026-11-26)
- [x] Runtime: `/health/live` and `/health/ready` 200; 11/11 public product cover images served; hero image 200 `image/png`; active promotion listed
- [ ] Rerun after the merge (sections A and B)

## E. Open items to decide or close before submission

| ID | Item | Owner | Blocks submission? |
|---|---|---|---|
| NV-03 | Full backend suite after the merge | Backend | Closed 2026-12-03 (section B) |
| FE-01 | Manual provider `next_step` copy | Frontend | Done (PR #73) |
| BUG-01 | $0 promotional price vs `zero_total` refusal | Backend + product owner | Fixed (PR #71, ADR-051 d3–d4) |
| FE-02, FE-03, FE-04 | Reviews, moderation, account deletion UI | Frontend | Done (PRs #73, #74) |
| CFG-01 – CFG-06 | Production configuration | Ops | Only for a production launch, not a local demo |
| NV-01 | Refund void after reissue | Backend + product owner | Fixed (NV-01 PR, ADR-042 d25) |
| CC-01, CC-02 | Promotion-aware price filter, sort and wishlist | Backend + frontend | Done (handoff follow-ups PR) |

## F. Sign-off

- [ ] Reports in `docs/frontend-handoff/` changed from DRAFT to FINAL
- [ ] Backend and frontend commit hashes recorded here
- [ ] Nothing secret committed (`.env` ignored and untracked in the backend)
