# ADR-053: Local media service and worker healthcheck - public media served read-only on :8001 in development, and an import-light worker probe

**Status:** Accepted (2026-12-02).
**Date:** 2026-12-02
**Source basis:** Owner decision of 2026-12-02 approving PR #71's development-stack changes. SRS §18 and §24 (nginx serves static assets in production; VS-020); [ADR-031](ADR-031-bring-your-idea-pipeline-and-api-streamed-download.md) (private uploads are never public).
**Applies first to:** PR #71. `docker-compose.yml` services `media` and `worker`; `app.worker_health`.

## Context

The API does not serve `/media/*`. In production nginx will (VS-020). Locally, the frontend's dev rewrite sends `/media/*` to `http://localhost:8001`, and nothing listened there, so every product and hero image broke in development.

The worker's healthcheck ran `arq app.worker.WorkerSettings --check`. That imports the whole application, which over a Windows bind mount took 16-30 s against a 10 s timeout, so a healthy worker was always reported unhealthy.

## Decision

1. **A `media` service, development only.**
   - `python -m http.server` serves `./storage/media_public`, mounted **read-only**, on `127.0.0.1:8001` only.
   - It mounts nothing else. `uploads_private` (Bring Your Idea attachments) and `stl_private` are not reachable.
   - The API image's healthcheck is disabled for it, because it probes :8000.
   - It uses `build: .`, like `api` and `worker`, so it works under any Compose project name. PR #71 first pinned `image: bekaa3d-backend-api` with `pull_policy: never`, which exists only when the checkout folder is named `bekaa3d-backend`.
   - Directory listing is on. That is accepted for a loopback-only view of public files.
   - Production serves `/media` from nginx (VS-020), never from this service.
2. **An import-light worker probe.** `python -m app.worker_health` runs arq's own heartbeat check (`async_check_health`) against `REDIS_URL` and the default queue, the same ones `WorkerSettings` uses. It imports only `arq` and the standard library and answers in about a second. Unit tests pin both the import list and the Redis parity.
3. **The heartbeat refreshes every 60 s** (amendment 2026-12-02, NV-02). arq's default `health_check_interval` is 3600 s, so a frozen worker stayed "healthy" for up to an hour. `WorkerSettings.health_check_interval = 60`; the key expires 61 s after the last refresh, and the compose probe (every 30 s, 3 retries) then marks the worker unhealthy within about 2.5 minutes. A unit test keeps the compose `interval` at or below the heartbeat interval.

## Consequences

+ Images work in local development, and the worker's health shows its real state.
- One more container in the dev stack.
- If `WorkerSettings` ever gets a custom queue or health-check key, `worker_health` must follow. The parity test catches a Redis change, not a queue rename.
