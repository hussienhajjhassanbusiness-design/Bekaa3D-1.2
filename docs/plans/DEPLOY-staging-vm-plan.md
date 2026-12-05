# DEPLOY — staging on a single ARM64 VM (plan)

Status: **plan only, not implemented.** Target: one Ubuntu VM (Oracle Cloud Always Free,
aarch64), `ENVIRONMENT=staging`, for online testing. Local dev (`docker-compose.yml`,
`.env.example`) stays untouched.

## 0. Findings that shape the plan

| # | Finding | Consequence |
|---|---|---|
| F1 | `clamav/clamav:stable` is **amd64-only** (checked with `docker manifest inspect`). | Use `clamav/clamav-debian:stable` (amd64 + arm64, same clamd on 3310). |
| F2 | The Dockerfile never creates `/data`; the image runs as `appuser` (uid 1000). A named volume mounted on a path the image lacks is created root-owned. | api/worker cannot write uploads → **code change C1**. |
| F3 | The client IP comes from `request.client.host` (rate limits, IP hashes, BYI throttling). Uvicorn trusts `X-Forwarded-For` only from `127.0.0.1` by default. | Behind Caddy every visitor would share Caddy's IP, so one rate-limit bucket would cover everyone. Set `FORWARDED_ALLOW_IPS=*` on api (config only; safe because api publishes no port). |
| F4 | The frontend calls `/api/health/ready`, but the backend serves `/health/*` (no `/api` prefix). The Next rewrite used to translate it. | Caddy must rewrite `/api/health/*` → `/health/*` before the generic `/api/*` route. |
| F5 | `.gitignore` has `.env.*` with only `!.env.example` re-included. | A committed `.env.production.example` would be ignored, so add `!.env.production.example`. |
| F6 | `scripts/` (incl. `mock_pay.py`) is not copied into the image. | Mock payments are settled by a one-off container with `./scripts` bind-mounted (config only). |
| F7 | No admin-bootstrap command exists for non-dev; `dev_seed.py` refuses `staging`. | First admin = register normally + one SQL `UPDATE` + MFA enrolment in the UI (step 5). |
| F8 | `requirements.txt` is a `uv pip compile --universal --generate-hashes` lock (e.g. 57 hashes for asyncpg). | aarch64 wheels are covered, and `--require-hashes` works on ARM. |
| F9 | Media URLs are root-relative (`MEDIA_PUBLIC_URL=/media`); the browser only calls same-origin `/api` and `/media` (CSP `connect-src 'self'`). | One origin behind Caddy fits the existing design with no CORS. |

## 1. Images and arm64

| Service | Image | linux/arm64 |
|---|---|---|
| caddy | `caddy:2` | yes |
| frontend | built from `node:22-bookworm-slim` | yes |
| api / worker | built from `python:3.13-slim` (existing Dockerfile) | yes |
| postgres | `postgres:16` | yes |
| redis | `redis:7-alpine` | yes |
| clamav | **`clamav/clamav-debian:stable`** (replaces `clamav/clamav`) | yes |

Verify on the VM: `docker compose ... exec clamav /usr/local/bin/clamdcheck.sh` exists in the
debian image. If it does not, use `clamdscan --ping 1` (or `echo PING | nc localhost 3310`) as
the health test. ClamAV needs ~1.2 GB RAM. The free A1 shape (up to 24 GB) is fine; give the VM ≥ 6 GB.

## 2. Files to add (config)

- `docker-compose.prod.yml`
- `deploy/Caddyfile`
- `frontend/Dockerfile` + `frontend/.dockerignore`
- `.env.production.example`
- `deploy/backup.sh`
- `.gitignore`: add `!.env.production.example`

All commands below use:
```
alias dc='docker compose --env-file .env.production -f docker-compose.prod.yml'
```
(`--env-file` feeds `${SITE_DOMAIN}` and build args; each service also has `env_file: .env.production`.)

### 2.1 docker-compose.prod.yml (shape)

- **caddy**: `ports: ["80:80", "443:443", "443:443/udp"]` (the only published ports).
  Volumes: `./deploy/Caddyfile:/etc/caddy/Caddyfile:ro`, `caddy_data:/data`, `caddy_config:/config`,
  and `appdata` mounted **read-only with `volume.subpath: media_public`** at `/srv/media`, so Caddy
  cannot see `uploads_private`. Env `SITE_DOMAIN`. `depends_on`: api and frontend healthy.
- **frontend**: `build: ./frontend` with `args: NEXT_PUBLIC_TURNSTILE_SITE_KEY, NEXT_PUBLIC_ALLOW_MOCK_PAYMENTS`.
  No ports. Healthcheck `node -e "fetch('http://127.0.0.1:3000').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"`.
- **api**: `build: .` and the Dockerfile CMD (no `--reload`, no source mounts). Env adds `FORWARDED_ALLOW_IPS=*`.
  Volume `appdata:/data`. Healthcheck from the Dockerfile (`/health/live`). `depends_on` postgres,
  redis and clamav `condition: service_healthy`.
- **worker**: same image, `command: ["python","-m","app.worker"]`, `PYTHONPATH=/app/src`,
  `appdata:/data`, healthcheck `python -m app.worker_health` (interval 30s, start_period 15s),
  same `depends_on` as api.
- **postgres**: `postgres:16`, `pgdata:/var/lib/postgresql/data`, `pg_isready` healthcheck, **no ports**.
- **redis**: `redis:7-alpine`, `command: redis-server --appendonly yes`, `redisdata:/data`,
  `redis-cli ping` healthcheck, **no ports**.
- **clamav**: `clamav/clamav-debian:stable`, `clamav_db:/var/lib/clamav`, healthcheck as §1
  (start_period 180s: the first boot downloads definitions), **no ports**.
- All services: `restart: unless-stopped`.
- Named volumes: `appdata`, `pgdata`, `redisdata`, `clamav_db`, `caddy_data`, `caddy_config`.

`volume.subpath` needs Docker Engine ≥ 26 / Compose ≥ 2.23. The install in §7 gives current
versions. If unavailable, mount the whole `appdata:/srv/data:ro` and set the Caddy root to
`/srv/data/media_public`. The root confines file serving, but Caddy can then read the private dir.

### 2.2 deploy/Caddyfile (shape)

```
{$SITE_DOMAIN} {
    encode zstd gzip
    header Strict-Transport-Security "max-age=86400"   # short for staging

    handle /api/health/* {
        uri strip_prefix /api
        reverse_proxy api:8000
    }
    handle /api/* {
        request_body { max_size 60MB }        # BYI: 5 × 10 MB + multipart overhead
        reverse_proxy api:8000
    }
    handle_path /media/* {
        root * /srv/media
        file_server                            # no `browse`
        header Cache-Control "public, max-age=3600"
    }
    handle {
        reverse_proxy frontend:3000
    }
}
```
Caddy sets `X-Forwarded-For/Proto/Host` itself and obtains and renews Let's Encrypt certificates for
`SITE_DOMAIN` automatically (DNS A record → VM public IP, ports 80 and 443 open). With no domain,
`<ip-with-dashes>.sslip.io` works.

## 3. Frontend build (decision: **Caddy routes /api, Next does not proxy**)

- `API_PROXY_TARGET` is **left unset**. `buildProxyRewrites` then registers no rewrites, and Caddy
  sends `/api/*` straight to api. Reasons: Next buffers at most 10 MB per proxied body (BYI is up to ~50 MB);
  one less hop; it is the topology `frontend/.env.local.example` already recommends. I found no
  server-side fetches to the backend (the only `process.env` reads are the two `NEXT_PUBLIC_*` keys),
  so Next never needs the backend's address.
- `NEXT_PUBLIC_*` values are inlined by `next build`, so they are **build args**:
  `frontend/Dockerfile` declares `ARG NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `ARG NEXT_PUBLIC_ALLOW_MOCK_PAYMENTS`
  → `ENV` → `npm ci && npm run build`. The runtime stage runs `npm run start` (`next start -p 3000 -H 0.0.0.0`)
  as a non-root user. Changing either value requires `dc build frontend`.
- `NEXT_PUBLIC_ALLOW_MOCK_PAYMENTS=true` is hard-set in compose `args` (staging only).

## 4. .env.production.example (names + purpose; no values)

```
# ---- Deploy ----
SITE_DOMAIN=                 # e.g. staging.example.com (Caddy + Turnstile hostname)

# ---- Application ----
ENVIRONMENT=staging
DEBUG=false
BASE_URL=https://<SITE_DOMAIN>           # write the literal domain, not a ${...} reference
FRONTEND_BASE_URL=https://<SITE_DOMAIN>  # email links + mock payment return URL
APP_VERSION=0.1.0
GIT_COMMIT_SHA=              # set by deploy: git rev-parse --short HEAD
LOG_LEVEL=INFO

# ---- Database ----
POSTGRES_USER=bekaa3d
POSTGRES_PASSWORD=           # random; must match DATABASE_URL
POSTGRES_DB=bekaa3d
DATABASE_URL=postgresql+asyncpg://bekaa3d:<POSTGRES_PASSWORD>@postgres:5432/bekaa3d
REDIS_URL=redis://redis:6379/0

# ---- Security (generate, never reuse across environments) ----
JWT_SIGNING_KEY=             # 64 hex chars
CSRF_SECRET=                 # 64 hex chars
IP_HASH_SALT=                # 64 hex chars (IP-hash pepper)
PHONE_HASH_SALT=             # 64 hex chars; ≥32 enforced at boot; NEVER rotate
MFA_SECRET_KEY=              # 64 hex chars; losing it forces admin MFA re-enrolment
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
MOCK_WEBHOOK_SECRET=         # 64 hex chars; required in staging (default is refused)

# ---- Email (logs only; read links with `dc logs worker`) ----
EMAIL_PROVIDER=console
EMAIL_FROM=no-reply@<SITE_DOMAIN>

# ---- Captcha (real Cloudflare Turnstile widget for SITE_DOMAIN) ----
CAPTCHA_PROVIDER=turnstile
TURNSTILE_SECRET=            # Turnstile secret key (backend)
NEXT_PUBLIC_TURNSTILE_SITE_KEY=  # Turnstile site key (frontend build arg)

# ---- Unused in staging (leave empty) ----
WHISH_BASE_URL=
WHISH_CHANNEL=
WHISH_SECRET=
WHISH_WEBHOOK_IPS=
EMAIL_PROVIDER_KEY=
SENTRY_DSN=
```
Generate all secrets at once:
```
for v in POSTGRES_PASSWORD JWT_SIGNING_KEY CSRF_SECRET IP_HASH_SALT PHONE_HASH_SALT MFA_SECRET_KEY MOCK_WEBHOOK_SECRET; do
  echo "$v=$(openssl rand -hex 32)"; done
```
`.env.production` on the server: `chmod 600`. It is git-ignored by the existing `.env.*` rule.

## 5. What changes under ENVIRONMENT=staging

- **Cookies**: `Secure` is on (any env ≠ `development`), so cookies need HTTPS. Caddy provides it.
  `SameSite=Lax`, `access_token` on path `/`, `refresh_token` on path `/api/v1/auth`, both HttpOnly.
  Because frontend, `/api` and `/media` share **one origin**, every API call is same-site and
  cookies flow without CORS. CSRF is a double submit: JS reads the non-HttpOnly `csrf_token` cookie
  and echoes it in `X-CSRF-Token`, which works same-origin. Nothing here depends on the host name, so no
  code change is needed. Plain-HTTP access to the IP will look logged-out (expected).
- **Captcha**: `fake` is refused, so real Turnstile keys are required on both sides. The widget hostname must
  equal `SITE_DOMAIN`.
- **Scanner**: `fake` is refused, so ClamAV must be healthy before api/worker start.
- **Mock payments**: allowed only with an own `MOCK_WEBHOOK_SECRET`. The frontend shows mock checkout only
  because of the build arg.
- **PHONE_HASH_SALT**: boot refuses < 32 chars or the placeholder (api and worker).
- **dev_seed.py** refuses staging, so there is no demo data. `mock_pay.py` works (own secret).
- Not production, so production-only logging paths (`is_production`) stay off.
- CSP is sent (production *build* of Next), allowing only `challenges.cloudflare.com` as a third party.

## 6. Migrations and first admin

Migrations run as a **one-off step on every deploy**, before (re)starting api/worker:
```
dc run --rm api alembic upgrade head
```
(`alembic.ini` and `migrations/` are in the image; `env.py` reads `DATABASE_URL`.)

First admin (no bootstrap command exists, F7):
1. Open `https://SITE_DOMAIN`, register with the admin's email (real Turnstile).
2. Get the verification link from the console email: `dc logs worker | grep -i verify-email`, open it.
3. Promote it, and bump `auth_epoch` so existing sessions die and the next login carries the role:
   ```
   dc exec postgres psql -U bekaa3d -d bekaa3d -c \
     "UPDATE users SET role='admin', auth_epoch = auth_epoch + 1 WHERE email='ADMIN@EMAIL';"
   ```
4. Log in. The admin area (`AdminGuard`) starts MFA enrolment (`/auth/mfa/setup` → scan `otpauth_uri`
   in an authenticator app → `/auth/mfa/setup/confirm`). **Save the 10 recovery codes** (shown once).
5. From then on, login returns a challenge, and the TOTP code completes it.
(This promotion bypasses the audit log; acceptable for staging.)

Settling a mock payment (F6), with the payment id from the admin UI/DB:
```
dc run --rm -v "$PWD/scripts:/app/scripts:ro" api python scripts/mock_pay.py <payment_id> paid
```
Without `--send-to` it sets the mock state; the worker's `verify_payments` cron picks it up within ~1 min.

## 7. Nightly backup (keep 7)

`deploy/backup.sh` (run by host cron as the deploy user):
```
#!/usr/bin/env bash
set -euo pipefail
cd /opt/bekaa3d
mkdir -p backups
f="backups/bekaa3d-$(date +%F).dump"
docker compose --env-file .env.production -f docker-compose.prod.yml \
  exec -T postgres pg_dump -U bekaa3d -d bekaa3d -Fc > "$f.tmp" && mv "$f.tmp" "$f"
ls -1t backups/bekaa3d-*.dump | tail -n +8 | xargs -r rm --
```
Cron: `15 2 * * * /opt/bekaa3d/deploy/backup.sh >> /opt/bekaa3d/backups/backup.log 2>&1`.
Restore: `dc exec -T postgres pg_restore -U bekaa3d -d bekaa3d --clean --if-exists < backups/<file>.dump`.
Uploaded files (`appdata`) are not included. For staging that is acceptable; optional weekly
`docker run --rm -v bekaa3d_appdata:/d:ro -v $PWD/backups:/b alpine tar czf /b/appdata-$(date +%F).tgz -C /d .`.

## 8. Deploy procedure

### First time (fresh Ubuntu VM)
1. **Oracle Cloud**: in the VCN security list, add ingress TCP 80, TCP 443 (+ UDP 443 for HTTP/3) from 0.0.0.0/0.
   Keep 22.
2. **Host firewall**: Oracle's Ubuntu image ships iptables rules that REJECT everything except 22.
   Add before the REJECT rule, then persist:
   ```
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
   sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
   sudo iptables -I INPUT 6 -m state --state NEW -p udp --dport 443 -j ACCEPT
   sudo netfilter-persistent save
   ```
   (Do not enable ufw on OCI images. It conflicts with these rules. Docker-published ports bypass ufw anyway,
   which is why only Caddy publishes any.)
3. **Docker** (official repo, includes the compose plugin):
   ```
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker $USER   # re-login
   ```
4. **DNS**: A record `SITE_DOMAIN` → VM public IP (or use sslip.io).
5. **Turnstile**: create a widget for `SITE_DOMAIN` in Cloudflare and note the site and secret keys.
6. **Code + env**:
   ```
   sudo mkdir -p /opt/bekaa3d && sudo chown $USER /opt/bekaa3d
   git clone <repo> /opt/bekaa3d && cd /opt/bekaa3d
   cp .env.production.example .env.production && chmod 600 .env.production   # fill in (§4)
   ```
7. **Build + start data services + migrate + start all**:
   ```
   dc build
   dc up -d postgres redis clamav      # wait for clamav healthy (~2-3 min first boot)
   dc run --rm api alembic upgrade head
   dc up -d
   dc ps                               # all healthy
   curl -fsS https://$SITE_DOMAIN/api/health/ready
   ```
8. First admin (§6), backup cron (§7).

### Update
```
cd /opt/bekaa3d
git pull
sed -i "s/^GIT_COMMIT_SHA=.*/GIT_COMMIT_SHA=$(git rev-parse --short HEAD)/" .env.production
dc build
dc run --rm api alembic upgrade head
dc up -d                       # recreates only changed services
dc image prune -f
```
Optionally run `scripts/smoke/vs012_post_deploy.sh https://$SITE_DOMAIN` afterwards.

## 9. Changes: code vs config

**Code change required (1):**
- **C1 — `Dockerfile`**, runtime stage, before `USER appuser`:
  `RUN mkdir -p /data/media_public /data/uploads_private /data/stl_private && chown -R appuser:appuser /data`.
  Docker seeds an empty named volume with this ownership on first mount. Local dev is unaffected
  (it bind-mounts `./storage/*` over these paths). If the `appdata` volume was created before C1, fix
  it once: `dc run --rm -u root api chown -R appuser:appuser /data`.

**Config-only (new files / settings, no app logic):**
- `docker-compose.prod.yml`, `deploy/Caddyfile`, `deploy/backup.sh`
- `frontend/Dockerfile`, `frontend/.dockerignore` (`node_modules`, `.next`, `.next-e2e`, `e2e`, `.env*`)
- `.env.production.example` + `.gitignore` line `!.env.production.example`
- clamav image swap to `clamav/clamav-debian:stable` (prod compose only)
- `FORWARDED_ALLOW_IPS=*` on api (F3), the `/api/health` rewrite in Caddy (F4)

**Not changed:** `docker-compose.yml`, `.env.example`, application code, frontend code.

## 10. Known limits (staging, accepted)
- Email is logs-only; any tester who needs a verification/reset link needs an operator to read `dc logs worker`.
- Single VM, single api process. Uploads live in a local volume (not object storage).
- Backups stay on the same VM. Copy them off-box if the data matters.
