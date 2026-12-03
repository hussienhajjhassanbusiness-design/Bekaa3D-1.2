# Backend Bug Register

Date 2026-11-26, updated 2026-12-03 (BUG-01, NV-01 and NV-02 resolved; see the table at the end).
Classifications and IDs follow [API-CONTRACT-AUDIT.md](API-CONTRACT-AUDIT.md).

Only confirmed defects and open behaviour questions are listed here. Missing optional features are
**not** bugs and live in [BACKEND-FEATURE-REQUESTS.md](BACKEND-FEATURE-REQUESTS.md).

## Open

### NV-04

| Field | Value |
|---|---|
| Title | 13 failed jobs on the previous worker container, cause unknown |
| Classification | NEEDS VERIFICATION |
| Priority | P3 |
| Evidence | Heartbeat before recreation: `j_complete=4578 j_failed=13`. No error lines in that container's last 24 h of logs. The container was recreated on 2026-11-26, so its older logs are gone |
| Proposed | Watch `docker compose logs worker` for `failed`/`Traceback` during the final verification; no action if none recur |
| Observed 2026-12-02 | The current worker container (healthy, recreated that day) logged no `failed` or `Traceback` line. Close if the final verification run shows none either |
| Responsible | Backend |

## Resolved during this handoff

| ID | Title | Root cause | Fix | Commit |
|---|---|---|---|---|
| RES-01 | Homepage hero image never appeared locally after a save | The frontend dev `/media` rewrite targets `http://localhost:8001`, which only a hand-started static server answered. Every `/media` URL returned 500 and the hero fell back to its default visual (product images were broken the same way) | Compose `media` service (api image, `python -m http.server`, read-only mount, `127.0.0.1:8001`); regression test `tests/unit/test_local_media_server.py` | `778a0bd` |
| RES-02 | Worker container always `unhealthy` while working | The probe `arq app.worker.WorkerSettings --check` imports the whole app. With `PYTHONDONTWRITEBYTECODE=1` and `./src` bind-mounted from Windows, that takes 16–31 s against a 10 s timeout | `app.worker_health` (arq `async_check_health`, same `REDIS_URL`, about 2 s); regression test `tests/unit/test_worker_health.py` | `76f43f6` |
| RES-03 | Two integration tests out of date after promotions | `test_cart_product_reader` pinned 1 query (now 1 product + 1 promotion query); `test_storefront_products` pinned the public field set (now `+ list_price, promotion`) | Tests updated with the contract | `ab34ff4` |
| RES-05 (BUG-01) | A promotion could set a product's effective price to $0, which checkout refuses (`zero_total`) | `percentage` allowed 100 and the effective price clamped to 0 | Option A ([ADR-051](../adr/ADR-051-seasonal-promotions.md) d3–d4, migration `d4a8f2c61b09`): `percentage` 1–90 (DB CHECK); a promotion that would bring a product to 0 or below never applies to it. Frontend form maximum 90 | `d4a8f2c61b09` (PR #71) |
| RES-06 (NV-02) | The worker heartbeat refreshed hourly, so a frozen worker stayed healthy for up to 1 h | `WorkerSettings` set no `health_check_interval` (arq default 3600 s) | `health_check_interval = 60` ([ADR-053](../adr/ADR-053-local-media-service-and-worker-healthcheck.md) d3); the compose probe (30 s × 3) now flags a frozen worker within about 2.5 min. `tests/unit/test_worker_health.py` keeps the compose interval at or below the heartbeat | this PR |
| RES-07 (NV-01) | A pending reissued refund could not be voided once its line was `refunded` (`409 line_already_refunded`, real run 2026-11-11, order `B3D-WQMG40BW`) | VS-030 U16 refused any void on a `refunded` line, and a line is `refunded` as soon as pending plus settled refunds cover it, so a refund recorded by mistake could only be paid | Owner decision 2026-12-03 ([ADR-042](../adr/ADR-042-refunds-voids-and-chargebacks.md) d25): a **pending** refund's void reopens each `refunded` line it names to the state it was refunded from (stored on the line, `order_items.status_before_refund`, migration `e3b7d1a9c5f2`), restoring its balance; order and payment are recomputed in the same transaction. An owed refund is reissued first, then its twin voided. A void that would make the customer own the same STL twice answers `409 stl_owned_again`. Tests: `tests/integration/payments/test_refund_void_reopen.py`, races R15 and R16 | NV-01 PR |
| RES-04 | 19 integration failures in the first full run (2026-11-24) | Test environment: `.env.example`'s placeholder `PHONE_HASH_SALT` overrode the test salt (production/staging startup checks), plus load timeouts (503) | Rerun with the test salt: all 21 previously failing tests pass. No code change | n/a |
