# DEPLOY — staging on a Windows laptop behind a Cloudflare Quick Tunnel (plan)

Status: **plan only, not implemented.** Target: the developer's Windows laptop (Docker Desktop +
WSL2, x86_64), `ENVIRONMENT=staging`, exposed with
`cloudflared tunnel --url http://localhost:8080` (random `https://*.trycloudflare.com`, new on
every restart). Supersedes the VM plan for now; `DEPLOY-staging-vm-plan.md` is kept unchanged for later.
Local dev (`docker-compose.yml`, `.env.example`) stays untouched.

## 0. Carried over from the VM plan

| From VM plan | Still valid here |
|---|---|
| F2 / C1: Dockerfile creates `/data` owned by `appuser` | yes, the only code change (§11) |
| F3: `FORWARDED_ALLOW_IPS=*` on api | yes (api publishes no port) |
| F4: Caddy rewrites `/api/health/*` → `/health/*` | yes |
| F5: `.gitignore` exception for the env example | yes, now `!.env.staging.example` |
| §3: no `API_PROXY_TARGET`, Caddy routes `/api` | yes |
| F1: `clamav/clamav-debian:stable` | the laptop is x86_64, so `clamav/clamav:stable` would also work. Keep `clamav-debian` so the same compose runs on the ARM VM later |
| §6: first admin = register → SQL promote → MFA in UI | yes, Windows commands in §8 |
| F6: settle mock payments with `scripts/mock_pay.py` in a one-off container | yes |
| Oracle firewall / iptables, Let's Encrypt, DNS, HSTS | **dropped** |

New findings for this target:

| # | Finding | Consequence |
|---|---|---|
| T1 | Turnstile's official test keys (`1x00000000000000000000AA` / `1x0000000000000000000000000000000AA`) work on any hostname. The test secret accepts only the dummy token `XXXX.DUMMY.TOKEN.XXXX`, which the test site key issues. | Backend: `captcha_verifier` accepts any non-empty `TURNSTILE_SECRET` when `CAPTCHA_PROVIDER=turnstile`. Only `fake` is env-gated, and `_judge` never checks `hostname`. Frontend: `resolveTurnstileSiteKey` uses any explicitly set key in a production build (it only refuses the *fallback*). **No code change.** |
| T2 | The frontend uses only relative URLs (`/api`, `/media`), plain `<img>` (no `next/image` optimizer), CSP `'self'`, and no `metadataBase` / `location.origin` / server actions. | **The frontend build does not depend on the tunnel URL.** |
| T3 | Backend URL users: `FRONTEND_BASE_URL` builds verification and reset links (`verification.py:36`, `password_reset.py:49`) and the payment return URL (`checkout.py:459`, `payment_retry.py:332`, mock provider). `BASE_URL` builds the `type` of error responses (`errors.py:47`). Settings are `lru_cache`d. | A new URL means changing env and **recreating api + worker**. Nothing else. |
| T4 | Cookies are set without `Domain`, so they are host-only. | A new tunnel URL means a fresh cookie jar, so testers log in again. Expected. |
| T5 | PowerShell 5.1 `>` re-encodes output as UTF-16, which would corrupt a binary `pg_dump`. | The backup writes the dump **inside the container** to a bind-mounted folder (§9). |
| T6 | Quick Tunnels: no SSE (the app uses none), max 200 in-flight requests, no uptime guarantee. Cloudflare's free-plan 100 MB request limit is above our 50 MB. `--allowed-mail` needs cloudflared ≥ 2026.9.2. | Fine for testing. |
| T7 | `.gitattributes` forces LF for everything except `*.ps1/.bat/.cmd` (CRLF). | `deploy/Caddyfile` and `*.sh` stay LF, and the new `.ps1` helpers get CRLF automatically. |

## 1. Files to add (all config)

- `docker-compose.staging.yml`
- `deploy/Caddyfile.staging`
- `frontend/Dockerfile` + `frontend/.dockerignore` (as in the VM plan)
- `.env.staging.example` + `.gitignore` line `!.env.staging.example`
- `deploy/staging-url.ps1`: sets `PUBLIC_URL` and recreates api + worker (§6)
- `deploy/backup-staging.ps1`: DB dump + retention, with optional uploads archive (§9)

All commands use one PowerShell function (put it in your `$PROFILE` or paste it per session):
```powershell
function dcs { docker compose -p bekaa3d-staging --env-file .env.staging -f docker-compose.staging.yml @args }
```
`-p bekaa3d-staging` (also set as `name:` in the file) keeps containers and volumes separate from the
dev stack (project `bekaa3d-hosting`), so neither stack can touch the other's data.

## 2. docker-compose.staging.yml (shape)

```yaml
name: bekaa3d-staging
services:
  caddy:
    image: caddy:2
    ports: ["127.0.0.1:8080:80"]          # the ONLY published port, loopback only
    volumes:
      - ./deploy/Caddyfile.staging:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - type: volume
        source: appdata
        target: /srv/media
        read_only: true
        volume: { subpath: media_public }  # Caddy cannot see uploads_private
    depends_on: { api: {condition: service_healthy}, frontend: {condition: service_healthy} }
  frontend:
    build:
      context: ./frontend
      args:
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: ${NEXT_PUBLIC_TURNSTILE_SITE_KEY}
        NEXT_PUBLIC_ALLOW_MOCK_PAYMENTS: "true"
    healthcheck: node fetch of http://127.0.0.1:3000 (as VM plan)
  api:
    build: .
    env_file: .env.staging
    environment:
      BASE_URL: ${PUBLIC_URL}
      FRONTEND_BASE_URL: ${PUBLIC_URL}
      FORWARDED_ALLOW_IPS: "*"
    volumes: [appdata:/data]
    # Dockerfile CMD + HEALTHCHECK (/health/live); no --reload, no source mounts
    depends_on: { postgres: healthy, redis: healthy, clamav: healthy }
  worker:
    build: .
    command: ["python", "-m", "app.worker"]
    env_file: .env.staging
    environment: { BASE_URL: ${PUBLIC_URL}, FRONTEND_BASE_URL: ${PUBLIC_URL}, PYTHONPATH: /app/src }
    volumes: [appdata:/data]
    healthcheck: python -m app.worker_health (interval 30s, timeout 10s, retries 3, start_period 15s)
    depends_on: same as api
  postgres:
    image: postgres:16
    env_file: .env.staging
    volumes: [pgdata:/var/lib/postgresql/data, ./backups:/backups]   # §9
    healthcheck: pg_isready
  redis:
    image: redis:7-alpine
    command: redis-server --appendonly yes
    volumes: [redisdata:/data]
  clamav:
    image: clamav/clamav-debian:stable
    volumes: [clamav_db:/var/lib/clamav]
    healthcheck: /usr/local/bin/clamdcheck.sh (fallback: clamdscan --ping 1), start_period 180s
volumes: { appdata, pgdata, redisdata, clamav_db, caddy_data }
```
- Every service has `restart: unless-stopped`. **No** service except caddy has `ports:`.
- `PUBLIC_URL` lives in `.env.staging`. Compose reads it via `--env-file` and injects it, so the URL is
  written **once** and only api/worker see it (frontend and Caddy never do).
- `volume.subpath` works on Docker Desktop (Engine ≥ 26).

## 3. Caddyfile.staging (plain HTTP, real client IP, HTTPS-aware)

```
{
	auto_https off
	admin off
	servers {
		# Who may supply CF-Connecting-IP: only the peer Caddy actually sees, which is the
		# Docker Desktop port-forwarder (a private address), carrying cloudflared's traffic.
		trusted_proxies static private_ranges
		client_ip_headers CF-Connecting-IP
	}
}

(to_api) {
	reverse_proxy api:8000 {
		header_up X-Forwarded-For {client_ip}   # replaces anything the visitor sent
		header_up X-Forwarded-Proto https       # the browser's scheme (TLS ends at Cloudflare)
	}
}

:80 {
	encode zstd gzip

	handle /api/health/* {
		uri strip_prefix /api
		import to_api
	}
	handle /api/* {
		request_body {
			max_size 60MB                        # BYI: 5 × 10 MB + multipart overhead
		}
		import to_api
	}
	handle_path /media/* {
		root * /srv/media
		file_server                              # no `browse`
		header Cache-Control "public, max-age=3600"
	}
	handle {
		reverse_proxy frontend:3000
	}
}
```

### Why the visitor IP cannot be spoofed in this chain
1. **Cloudflare edge** sets `CF-Connecting-IP` to the TCP peer it accepted, *overwriting* any
   `CF-Connecting-IP` the visitor sent. cloudflared forwards it unchanged.
2. **Caddy** port 8080 is bound to `127.0.0.1` only, so nothing off the laptop can reach Caddy
   except through the tunnel. `{client_ip}` takes `CF-Connecting-IP` only because the peer is in
   `trusted_proxies`. Without the header (direct `http://localhost:8080`) it falls back to the peer address.
3. **`header_up X-Forwarded-For {client_ip}`** *sets* the header (header ops run after Caddy's own
   X-Forwarded-* handling), discarding any `X-Forwarded-For` the visitor supplied. The api therefore
   receives exactly one IP.
4. **uvicorn** with `FORWARDED_ALLOW_IPS=*` takes that single value as `request.client.host`, so rate limits,
   IP hashes and BYI throttling see the real visitor. `*` is safe only because the api has no published
   port and only Caddy can reach it.

Residual risk: a process running on the laptop could talk to `127.0.0.1:8080` with a forged header.
That is accepted for a personal test box.

### Cookies and CSRF through the tunnel
- The browser sees `https://*.trycloudflare.com`. `ENVIRONMENT=staging` sets `Secure` + `HttpOnly` +
  `SameSite=Lax` (host-only, no `Domain`), which is valid over that HTTPS origin.
- Frontend, `/api` and `/media` share that one origin, so every API call is same-origin: cookies are sent,
  and the double-submit CSRF works (JS reads the non-HttpOnly `csrf_token` cookie and echoes it in `X-CSRF-Token`).
- The cookie flags depend only on `ENVIRONMENT`, not on the request scheme. `X-Forwarded-Proto: https` is
  still set so uvicorn's `request.url` is `https://…` (any absolute redirect, e.g. a trailing-slash
  redirect, stays on HTTPS instead of causing mixed content).
- Direct `http://localhost:8080` also works for the operator: browsers treat `localhost` as a secure
  context and accept `Secure` cookies there.

## 4. Turnstile (test keys, staging)
```
CAPTCHA_PROVIDER=turnstile
TURNSTILE_SECRET=1x0000000000000000000000000000000AA       # always-pass test secret
NEXT_PUBLIC_TURNSTILE_SITE_KEY=1x00000000000000000000AA     # always-pass test site key (build arg)
```
Per T1 the code accepts this under staging with no change. The backend still calls Cloudflare
`siteverify`, so the laptop needs internet. That is fine because the tunnel needs it anyway. The site key is
baked at build time but is hostname-independent, so a new tunnel URL needs **no** rebuild.

## 5. .env.staging.example (names + purpose; no secrets)

```
# ---- Public URL (changes with every Quick Tunnel; see deploy/staging-url.ps1) ----
PUBLIC_URL=https://example.trycloudflare.com   # injected as BASE_URL and FRONTEND_BASE_URL

# ---- Application ----
ENVIRONMENT=staging
DEBUG=false
APP_VERSION=0.1.0
GIT_COMMIT_SHA=               # optional: git rev-parse --short HEAD
LOG_LEVEL=INFO

# ---- Database / Redis ----
POSTGRES_USER=bekaa3d
POSTGRES_PASSWORD=            # generated; must match DATABASE_URL
POSTGRES_DB=bekaa3d
DATABASE_URL=postgresql+asyncpg://bekaa3d:<POSTGRES_PASSWORD>@postgres:5432/bekaa3d
REDIS_URL=redis://redis:6379/0

# ---- Security (generated; never reuse across environments) ----
JWT_SIGNING_KEY=
CSRF_SECRET=
IP_HASH_SALT=
PHONE_HASH_SALT=              # ≥ 32 chars enforced at boot; NEVER rotate
MFA_SECRET_KEY=               # losing it forces admin MFA re-enrolment
MFA_ISSUER=Bekaa3D Staging
ACCESS_TOKEN_MINUTES=15
REFRESH_TOKEN_DAYS=30

# ---- Storage (named volume `appdata` at /data) ----
STORAGE_ROOT=/data
STL_PRIVATE_DIR=/data/stl_private
UPLOADS_PRIVATE_DIR=/data/uploads_private
MEDIA_PUBLIC_DIR=/data/media_public
MEDIA_PUBLIC_URL=/media

# ---- Malware scanning (real) ----
SCANNER=clamav
CLAMAV_HOST=clamav
CLAMAV_PORT=3310

# ---- Payments ----
PAYMENT_PROVIDER=mock
MOCK_WEBHOOK_SECRET=          # generated; required in staging

# ---- Email (console: links appear in `dcs logs worker`) ----
EMAIL_PROVIDER=console
EMAIL_FROM=no-reply@example.com

# ---- Captcha (Cloudflare always-pass TEST keys, §4) ----
CAPTCHA_PROVIDER=turnstile
TURNSTILE_SECRET=1x0000000000000000000000000000000AA
NEXT_PUBLIC_TURNSTILE_SITE_KEY=1x00000000000000000000AA

# ---- Unused (leave empty) ----
WHISH_BASE_URL=
WHISH_CHANNEL=
WHISH_SECRET=
WHISH_WEBHOOK_IPS=
EMAIL_PROVIDER_KEY=
SENTRY_DSN=
```
`BASE_URL`/`FRONTEND_BASE_URL` are deliberately absent from the file. Compose sets them from `PUBLIC_URL`.

Generate secrets (PowerShell, no openssl needed):
```powershell
foreach ($v in 'POSTGRES_PASSWORD','JWT_SIGNING_KEY','CSRF_SECRET','IP_HASH_SALT','PHONE_HASH_SALT','MFA_SECRET_KEY','MOCK_WEBHOOK_SECRET') {
  $b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  "$v=" + (-join ($b | ForEach-Object { $_.ToString('x2') }))
}
```
(64 hex chars each. Equivalent: `openssl rand -hex 32` in Git Bash.)

## 6. When the tunnel URL changes

Depends on the public URL: **only** `PUBLIC_URL` → `BASE_URL` + `FRONTEND_BASE_URL` in api and worker (T3).
Does **not** depend on it: the frontend build (T2), Caddy (`:80` accepts any Host), Turnstile test keys,
CSP, `/media` URLs, the DB.

Procedure (no rebuild):
```powershell
.\deploy\staging-url.ps1 https://<new>.trycloudflare.com
```
which does:
```powershell
param([Parameter(Mandatory)][string]$Url)
(Get-Content .env.staging) -replace '^PUBLIC_URL=.*', "PUBLIC_URL=$($Url.TrimEnd('/'))" |
  Set-Content .env.staging -Encoding ascii
docker compose -p bekaa3d-staging --env-file .env.staging -f docker-compose.staging.yml up -d api worker
```
(The changed interpolated `environment:` changes the service config, so Compose recreates exactly api and worker.)

Side effects (expected):
- Testers log in again (host-only cookies).
- Emails already queued under the old URL carry old links. Swap the host by hand.
- A mock payment created before the change returns to the old URL. Settle it with `mock_pay.py` anyway.

## 7. Windows testing-session guide

**One-time**
1. Docker Desktop (WSL2 backend). Cap WSL memory in `%UserProfile%\.wslconfig`
   (`[wsl2]` `memory=6GB`), then run `wsl --shutdown` (§10).
2. cloudflared ≥ 2026.9.2: `winget install --id Cloudflare.cloudflared`, then `cloudflared --version`.
3. `Copy-Item .env.staging.example .env.staging`, then fill in the secrets (§5).
4. Build: `dcs build` (the frontend build takes the most RAM, ~1.5–2 GB transient).

**Each session**
```powershell
cd C:\yahya-work\Bekaa3d-hosting
docker compose down                         # stop the dev stack if it is running (RAM)
dcs up -d postgres redis clamav             # first boot: ClamAV downloads definitions, ~2–3 min
dcs run --rm api alembic upgrade head       # every session; a no-op when up to date
dcs up -d
dcs ps                                      # wait for all (healthy)
curl.exe -fsS http://localhost:8080/api/health/ready
```
Start the tunnel in a second terminal and leave it open:
```powershell
cloudflared tunnel --url http://localhost:8080
# or, only invited testers (Cloudflare emails them a one-time PIN; browsers only):
cloudflared tunnel --url http://localhost:8080 --allowed-mail tester@example.com
#   several: --allowed-mail 'a@example.com,b@example.com'   domain: --allowed-mail '*@example.com'
```
Copy the printed `https://….trycloudflare.com` URL, then:
```powershell
.\deploy\staging-url.ps1 https://<printed>.trycloudflare.com
```

**Email verification / password reset links** (console email provider):
```powershell
dcs logs worker --since 10m | Select-String -Pattern 'verify-email|reset-password'
```

**First admin** (once per database):
1. Register on the tunnel URL and open the verification link from the logs.
2. Promote and invalidate existing sessions:
   ```powershell
   dcs exec postgres psql -U bekaa3d -d bekaa3d -c "UPDATE users SET role='admin', auth_epoch = auth_epoch + 1 WHERE email='ADMIN@EMAIL';"
   ```
3. Log in. The admin area starts MFA enrolment: scan the `otpauth` QR in an authenticator app,
   confirm the code, and **save the 10 recovery codes** (shown once). (This bypasses the audit log; fine for staging.)

**Settle a mock payment** (payment id from the admin order view or the DB):
```powershell
dcs run --rm -v "${PWD}\scripts:/app/scripts:ro" api python scripts/mock_pay.py <payment_id> paid
```
The worker's `verify_payments` cron picks it up within ~1 min. Other states: `processing`, `failed`, `expired`.

**Stop cleanly**
1. `Ctrl+C` the cloudflared terminal (the URL dies immediately).
2. Optional: `.\deploy\backup-staging.ps1` (§9).
3. `dcs stop` keeps everything, and the next session runs `dcs up -d` again.
   `dcs down` also removes the containers; data stays in the named volumes.
   **Never `dcs down -v`** unless you mean to wipe the DB, uploads and ClamAV definitions.

## 8. Not needed vs the VM plan
No domain, DNS, Let's Encrypt, HSTS (the shared `trycloudflare.com` origin is Cloudflare's), firewall or
iptables steps. Nothing listens on the LAN. Inbound traffic arrives only through cloudflared's outbound connection.

## 9. Backups (Windows)

`./backups` (git-ignored: add `backups/` to `.gitignore`) is bind-mounted into postgres at `/backups`.
The dump is written **inside the container**, so PowerShell never touches the binary (T5).

`deploy/backup-staging.ps1`:
```powershell
param([switch]$WithUploads)
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
$stamp = Get-Date -Format 'yyyy-MM-dd_HHmm'
New-Item -ItemType Directory -Force backups | Out-Null
docker compose -p bekaa3d-staging --env-file .env.staging -f docker-compose.staging.yml `
  exec -T postgres sh -c "pg_dump -U `"`$POSTGRES_USER`" -d `"`$POSTGRES_DB`" -Fc -f /backups/bekaa3d-$stamp.dump"
if ($LASTEXITCODE -ne 0) { throw "pg_dump failed" }
Get-ChildItem backups\bekaa3d-*.dump | Sort-Object LastWriteTime -Descending | Select-Object -Skip 7 | Remove-Item
if ($WithUploads) {
  docker run --rm -v bekaa3d-staging_appdata:/d:ro -v "${PWD}\backups:/b" alpine `
    tar czf "/b/appdata-$stamp.tgz" -C /d .
  Get-ChildItem backups\appdata-*.tgz | Sort-Object LastWriteTime -Descending | Select-Object -Skip 3 | Remove-Item
}
```
- **Nightly**: Task Scheduler, daily at a time the laptop is usually on, with "Run task as soon as possible
  after a scheduled start is missed" enabled. Action: `powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\yahya-work\Bekaa3d-hosting\deploy\backup-staging.ps1`.
  It fails harmlessly when the stack is down. Also run it manually at the end of a session.
- **Restore DB**: `dcs exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists /backups/<file>.dump'`
- **Uploads** (`appdata`: product images, BYI attachments) are not in the DB dump. Use `-WithUploads`
  (keeps the last 3). Restore with
  `docker run --rm -v bekaa3d-staging_appdata:/d -v "${PWD}\backups:/b" alpine tar xzf /b/<file>.tgz -C /d`,
  then `dcs run --rm -u root api chown -R appuser:appuser /data`.
- Backups live on the same disk. Copy them elsewhere if the data matters.

## 10. Expected RAM (laptop)

| Component | Steady | Peak |
|---|---|---|
| ClamAV (clamd + freshclam) | 1.2–1.5 GB | ~2.5–3 GB during a definitions reload (old + new DB briefly in memory) |
| api (uvicorn, 1 process) | 150–250 MB | |
| worker | 150–250 MB | |
| frontend (`next start`) | 150–300 MB | |
| postgres | 100–200 MB | |
| redis / caddy | ~30 MB each | |
| **Containers total** | **~2–2.5 GB** | **~3.5–4 GB** |
| Docker Desktop / WSL2 VM overhead | ~0.5–1 GB | |
| cloudflared (Windows host) | ~30–50 MB | |
| `dcs build` (Next build) | | +1.5–2 GB transient |

Plan for **~3.5 GB steady, ~5 GB peak**. With 16 GB in the laptop, `memory=6GB` in `.wslconfig` is
comfortable. With 8 GB, stop the dev stack and close heavy apps during sessions. These are estimates;
check them with `docker stats` on the first session.

## 11. Changes: code vs config

**Code change (1, same as the VM plan):**
- **C1 — `Dockerfile`** runtime stage, before `USER appuser`:
  `RUN mkdir -p /data/media_public /data/uploads_private /data/stl_private && chown -R appuser:appuser /data`.
  Docker seeds the empty `appdata` volume with this ownership on first mount. Dev is unaffected (bind mounts).

**No code change needed for:** Turnstile test keys under staging (T1), the changing URL (T2/T3), cookies/CSRF (§3).

**Config only:**
- New: `docker-compose.staging.yml`, `deploy/Caddyfile.staging`, `frontend/Dockerfile`,
  `frontend/.dockerignore`, `.env.staging.example`, `deploy/staging-url.ps1`, `deploy/backup-staging.ps1`
- `.gitignore`: `!.env.staging.example` and `backups/`
- In compose/Caddy: `FORWARDED_ALLOW_IPS=*`, the CF-Connecting-IP → X-Forwarded-For mapping,
  `X-Forwarded-Proto: https`, the `/api/health` rewrite, the 60 MB body limit, clamav-debian

**Untouched:** `docker-compose.yml`, `.env.example`, `DEPLOY-staging-vm-plan.md`, application and frontend code.

## 12. Verify on first run
1. `dcs exec clamav ls /usr/local/bin/clamdcheck.sh` exists, otherwise switch the healthcheck to `clamdscan --ping 1`.
2. Real IP: request `/api/...` through the tunnel, then check that the api access log shows your public IP,
   not a 172.x/192.168.x address.
3. Spoofing: `curl.exe -H "X-Forwarded-For: 1.2.3.4" -H "CF-Connecting-IP: 1.2.3.4" https://<url>/api/health/live`.
   The log must show your real IP.
4. Cookies: after login, DevTools → Application → Cookies shows `access_token` (Secure, HttpOnly) and a
   `csrf_token`, and a cart change (a POST with CSRF) succeeds.
5. Upload a ~40 MB Bring Your Idea request through the tunnel.
6. `/media/...` image loads, and `/media/../uploads_private/...` returns 404.
