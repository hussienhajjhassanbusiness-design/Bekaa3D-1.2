# DEPLOY — production on one Contabo VPS (plan)

Status: **approved 2026-12-07 with changes (HSTS ramp, C5 cut, C4 placeholders, R2 or B2). Phase 1 (files and code)
implemented on `deploy/production`; nothing done on the server yet.** Where this plan and a committed file differ, the file wins.
Branch `deploy/production` (from `origin/main`).
Target: Contabo VPS, Ubuntu 24.04 x86_64, 4 vCPU / 8 GB / ~96 GB, `77.216.209.77`,
`ENVIRONMENT=production`, real customers, launch in ~2 days. `DOMAIN` is a placeholder.
Reference: `docs/plans/DEPLOY-staging-vm-plan.md` (on branch `deploy/staging-tunnel`). Reused where it
still applies. Oracle/ARM/iptables parts are dropped, and the laptop and Quick Tunnel parts stay out.

## 0. Read this first

### Launch blockers and decisions

| # | Item | Why it matters |
|---|---|---|
| B1 | **Email (VS-021) is a hard dependency for taking orders.** | Acting (cart, checkout, offers, reviews, addresses) needs a *verified* email (`current_verified_user`, BR-121). Only `EMAIL_PROVIDER=console` exists today. It logs the payload **keys only**, never the link (SEC-26), and the outbox marks the mail "sent", so it is lost for good. Real customers can neither verify nor reset a password. **Fallback if VS-021 is late:** launch browse-only (`accepting_orders=false`, WhatsApp button live) and open ordering when email works (§12). |
| B2 | Domain not bought | Needed for Caddy's certificate, Turnstile, cookies and email DNS. Cheapest path: buy at Cloudflare Registrar (DNS is then already on Cloudflare). |
| B3 | Repo read access from the server | A read-only **deploy key** on the GitHub repo. It needs someone with admin on `Bekaa3D-1.2` (§10.1). |
| B4 | Real Turnstile widget for `DOMAIN` | Prod refuses the fake captcha, and the staging test keys are out (§7). |

### What I verified in the code (affects the plan)

- Boot refuses (api and worker): fake/unknown captcha, `PAYMENT_PROVIDER=mock`/unknown/`cash`, a `PHONE_HASH_SALT` that is short or a placeholder. The worker also dies on any `EMAIL_PROVIDER` other than `console` until VS-021 adds one.
- **Nothing refuses `EMAIL_PROVIDER=console` in production.** It silently swallows every email. `SCANNER=fake` fails at the *first upload*, not at boot.
- `BASE_URL` / `FRONTEND_BASE_URL` default to `localhost`, and no check catches that. The compose file therefore derives both from `SITE_DOMAIN`.
- The staging guide's "grep `verify-email` in the worker log" can never have worked: the console provider does not log links. In production the first admin is verified by SQL (§10.3).
- Client IP = `request.client.host` (rate limits, IP hashes). It needs `FORWARDED_ALLOW_IPS` on the api plus correct headers from Caddy (§3).

### Code changes vs config-only (summary)

| Type | Item | Size |
|---|---|---|
| **Code** | C1 Dockerfile `/data` ownership (already written on `deploy/staging-tunnel`) | bring over, 0 min |
| **Code** | C2 page title/description (`frontend/src/app/layout.tsx`) | 15 min |
| **Code** | C3 register page shows the real failure kind (§8) | 1.5 h |
| **Code** | C4 `/privacy` and `/terms` with clearly marked placeholder text + footer/checkout links (§11) | 2–3 h (owner text later) |
| ~~Code~~ | ~~C5 Turnstile hostname check (§7)~~: **cut for launch**, later improvement | — |
| Code (VS-021) | Email adapter | **built separately, not here** |
| Config | `docker-compose.prod.yml`, `deploy/Caddyfile`, `deploy/cloudflare-ips.caddy` (generated on the server, git-ignored), `.env.production.example`, `deploy/{backup,update,rollback,update-cloudflare-ips}.sh`, `frontend/Dockerfile`, `frontend/.dockerignore`, `.gitignore` (+2 lines) | §2–§4, §9, §10 |
| Server | hardening, Cloudflare, Turnstile, rclone, monitors | §1, §3, §9 |

## 1. Branch and files

Done by this plan: `git switch -c deploy/production origin/main --no-track`.
On approval, bring over **only** these (no staging compose/Caddy/scripts, no test keys, no mock, no console email):

```bash
git checkout deploy/staging-tunnel -- Dockerfile frontend/Dockerfile frontend/.dockerignore
# frontend/Dockerfile: reword the header comment (it names the staging stack); keep
# NEXT_PUBLIC_ALLOW_MOCK_PAYMENTS default "false".
# .gitignore: add  !.env.production.example  and  backups/   (the staging .gitignore edit is NOT copied)
git diff --stat origin/main      # must show only those files + the new production files
git grep -n -i "staging\|trycloudflare\|1x0000" -- . ':!docs'   # must print nothing
```

Server tracks `deploy/production`. VS-021 and later work arrive by merging `origin/main` into it on
your machine (`git merge origin/main`, push); the server only fast-forwards. Once it is proven, I suggest
merging the deploy files into `main` so there is a single line of history. They contain no secrets.

## 2. Server hardening (Section A, ~1–1.5 h)

Safe order (nothing is disabled until the new login is proven). Keep the **root session open** until step 8.
Variable: `U=deploy` (pick any name). If you ever lock yourself out: Contabo panel → VNC console / rescue.

```bash
# --- 1. as root: update, base packages, timezone, swap
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
apt update && apt -y full-upgrade
apt -y install ufw fail2ban unattended-upgrades curl ca-certificates git rclone
timedatectl set-timezone Asia/Beirut          # host cron/logs only; containers stay UTC
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab
echo 'vm.swappiness=10' > /etc/sysctl.d/99-swap.conf && sysctl --system   # safety net for ClamAV reloads

# --- 2. non-root sudo user with your SSH key (sudo asks this password; SSH password login stays impossible)
adduser --disabled-password --gecos "" deploy
passwd deploy                                  # strong; store in the password manager
usermod -aG sudo deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
install -m 600 -o deploy -g deploy /root/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys
```
```bash
# --- 3. SECOND terminal on your PC: prove the new user works BEFORE touching ssh/firewall
ssh deploy@77.216.209.77 'id && sudo -v && echo OK'        # must print OK
```
```bash
# --- 4. as root (first session): firewall. 22 is allowed BEFORE enabling.
ufw default deny incoming && ufw default allow outgoing
ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp
ufw --force enable && ufw status verbose
# THIRD terminal: ssh deploy@... again, must still connect.

# --- 5. fail2ban (sshd jail; Ubuntu 24.04 logs to journald)
cat >/etc/fail2ban/jail.d/sshd.local <<'EOF'
[sshd]
enabled  = true
backend  = systemd
maxretry = 5
findtime = 10m
bantime  = 1h
EOF
systemctl enable --now fail2ban && fail2ban-client status sshd

# --- 6. unattended security upgrades; reboot only at 04:30 (after the 02:30 backup)
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF
cat >/etc/apt/apt.conf.d/52unattended-local <<'EOF'
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
EOF
unattended-upgrade --dry-run 2>&1 | tail -3

# --- 7. SSH: key only, no root. File name starts with 00- because sshd keeps the FIRST value it
#        reads and Ubuntu's cloud-init drop-in (50-...) may say "PasswordAuthentication yes".
cat >/etc/ssh/sshd_config.d/00-hardening.conf <<'EOF'
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
MaxAuthTries 3
X11Forwarding no
EOF
sshd -t && systemctl reload ssh
sshd -T | grep -E '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication) '   # no / no / no
```
```bash
# --- 8. from your PC, three checks, then (only then) close the root session
ssh deploy@77.216.209.77 'echo still-ok'                                   # works
ssh -o PubkeyAuthentication=no deploy@77.216.209.77                        # "Permission denied"
ssh root@77.216.209.77                                                     # "Permission denied"
# --- 9. as deploy: lock the root password (Contabo emailed one), install Docker
sudo passwd -l root
```
Docker (official repo; Engine ≥ 26 is needed for the `volume.subpath` mount):
```bash
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo $VERSION_CODENAME) stable" \
  | sudo tee /etc/apt/sources.list.d/docker.list
sudo apt update && sudo apt -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo usermod -aG docker deploy                      # log out and in again
echo '{"log-driver":"json-file","log-opts":{"max-size":"10m","max-file":"3"}}' | sudo tee /etc/docker/daemon.json
sudo systemctl restart docker && docker version --format '{{.Server.Version}}' && docker compose version
```
**Docker vs ufw:** Docker writes its own iptables rules, so *published* ports ignore ufw. ufw therefore
guards only SSH and the host. The compose file publishes **only Caddy (80, 443)**, which are open anyway.
After the first deploy confirm from your PC: `nmap -Pn -p- 77.216.209.77` shows only 22, 80, 443
(on the server: `sudo ss -tlnp`). With Cloudflare in front there is no UDP 443 and no HTTP/3 at the origin.

## 3. Cloudflare: proxied or DNS-only? (Section C)

**Recommendation: proxied (orange cloud), with the certificate issued first while grey.**
For a single 8 GB box with real customers, the proxy absorbs floods and bots for free, caches
`/_next/static` and `/media` images, and gives a WAF. DNS-only would be simpler, but any traffic spike would hit Caddy directly.
Costs, all acceptable: Cloudflare's ~100 s origin timeout (Bring Your Idea scans take seconds, so `524` is only
a risk on a stuck scan), a 100 MB body cap on the free plan (the app's cap is ~50 MB), and a little more setup.
The origin IP stays discoverable (DNS history, internet scans), so hiding it is a bonus, not the control.

**DNS records** (zone `DOMAIN` on Cloudflare):

| Type | Name | Content | Proxy |
|---|---|---|---|
| A | `@` | `77.216.209.77` | grey first → orange after step 3 below |
| CNAME | `www` | `DOMAIN` | grey first → orange |
| (no AAAA) | | | Docker would not carry real IPv6 sources, and the edge already serves IPv6 |
| email records | §6 | | **always grey** |

**Order** (this avoids debugging ACME and the proxy at once):
1. Both records grey. Deploy (§10). Wait for Caddy to log `certificate obtained successfully` for `DOMAIN` and `www.DOMAIN`.
2. `curl -sI https://DOMAIN/api/health/ready` works directly against the origin.
3. SSL/TLS → **Full (strict)**. Then turn both records **orange**. Re-test.

**Cloudflare settings:** *Always Use HTTPS* **off** (Caddy redirects 80→443 itself, and a CF redirect can interfere with
ACME renewals). Cloudflare HSTS **off** (Caddy sends it, so no double header). *Rocket Loader* and *Email Address
Obfuscation* **off** (both rewrite the HTML and break React hydration). *Bot Fight Mode* **off** at launch (it can
challenge `fetch` calls to `/api`; revisit with a rule that skips `/api`). Minimum TLS 1.2. Cache Rule: **bypass cache** for
`DOMAIN/api/*`. Skip CAA (Caddy may use Let's Encrypt or ZeroSSL). If ACME ever misbehaves behind the proxy, the fallback
is a Cloudflare Origin CA certificate mounted in Caddy (`tls cert key`, 15 years, no renewal), which works only while proxied.

**Real client IP, not spoofable.** Cloudflare sends `CF-Connecting-IP`. Caddy honours it **only when the TCP peer is a
Cloudflare range** (`trusted_proxies static`), so a visitor who talks to `77.216.209.77` directly cannot invent an IP: Caddy
ignores the header and uses the real peer address. Caddy then *overwrites* `X-Forwarded-For` with the one resulting IP,
so the api sees exactly one address. The ranges come from `https://www.cloudflare.com/ips-v4` and `/ips-v6`,
fetched by `deploy/update-cloudflare-ips.sh` into `deploy/cloudflare-ips.caddy` (git-ignored; written before the first start and on
every update; a failed or short download keeps the previous file). No ranges are typed from memory.

## 4. docker-compose.prod.yml (shape; Section B, ~2–3 h with the other files)

Implemented as `docker-compose.prod.yml` (the file is authoritative); the shape below is the plan as approved.

Run everything with `alias dc='docker compose --env-file .env.production -f docker-compose.prod.yml'`.

```yaml
name: bekaa3d
x-logging: &logging { driver: json-file, options: { max-size: "10m", max-file: "3" } }

services:
  caddy:                        # the ONLY service with published ports
    image: caddy:2
    restart: unless-stopped
    logging: *logging
    ports: ["80:80", "443:443"]
    environment: { SITE_DOMAIN: "${SITE_DOMAIN:?}", ACME_EMAIL: "${ACME_EMAIL:?}" }
    volumes:
      - ./deploy/Caddyfile:/etc/caddy/Caddyfile:ro
      - ./deploy/cloudflare-ips.caddy:/etc/caddy/cloudflare-ips.caddy:ro
      - caddy_data:/data          # certificates: never `down -v` this one
      - caddy_config:/config
      - { type: volume, source: appdata, target: /srv/media, read_only: true,
          volume: { subpath: media_public } }      # Caddy never sees uploads_private/stl_private
    depends_on: { api: { condition: service_healthy }, frontend: { condition: service_healthy } }

  frontend:
    build:
      context: ./frontend
      args:
        NEXT_PUBLIC_TURNSTILE_SITE_KEY: "${NEXT_PUBLIC_TURNSTILE_SITE_KEY:?}"
        NEXT_PUBLIC_ALLOW_MOCK_PAYMENTS: "false"   # hard-coded, not read from the env file
    image: bekaa3d-frontend:${APP_TAG:-dev}
    restart: unless-stopped
    logging: *logging
    healthcheck: { test: ["CMD","node","-e","fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"],
                   interval: 30s, timeout: 10s, retries: 3, start_period: 30s }

  api:
    build: .
    image: bekaa3d-backend:${APP_TAG:-dev}
    restart: unless-stopped
    logging: *logging
    env_file: .env.production
    environment:
      BASE_URL: "https://${SITE_DOMAIN}"           # single source of truth; not in the env file
      FRONTEND_BASE_URL: "https://${SITE_DOMAIN}"
      GIT_COMMIT_SHA: "${APP_TAG:-dev}"
      FORWARDED_ALLOW_IPS: "*"        # safe: the api publishes no port; only Caddy can reach it (F3)
    volumes: ["appdata:/data"]
    depends_on: { postgres: { condition: service_healthy }, redis: { condition: service_healthy }, clamav: { condition: service_healthy } }
    # CMD + healthcheck (/health/live) come from the Dockerfile; no --reload, no source mounts.

  worker:
    image: bekaa3d-backend:${APP_TAG:-dev}        # same image as api (built once by `api`)
    restart: unless-stopped
    logging: *logging
    env_file: .env.production
    environment:
      BASE_URL: "https://${SITE_DOMAIN}"
      FRONTEND_BASE_URL: "https://${SITE_DOMAIN}"
      PYTHONPATH: /app/src
    command: ["python", "-m", "app.worker"]
    volumes: ["appdata:/data"]
    healthcheck: { test: ["CMD","python","-m","app.worker_health"], interval: 30s, timeout: 10s, retries: 3, start_period: 15s }
    depends_on: { postgres: { condition: service_healthy }, redis: { condition: service_healthy }, clamav: { condition: service_healthy } }

  postgres:                       # gets only POSTGRES_* (not the app secrets), no ports
    image: postgres:16
    restart: unless-stopped
    logging: *logging
    environment: { POSTGRES_USER: "${POSTGRES_USER}", POSTGRES_PASSWORD: "${POSTGRES_PASSWORD}", POSTGRES_DB: "${POSTGRES_DB}" }
    command: ["postgres","-c","shared_buffers=512MB","-c","effective_cache_size=2GB","-c","log_min_duration_statement=1000"]
    volumes: ["pgdata:/var/lib/postgresql/data"]
    healthcheck: { test: ["CMD-SHELL","pg_isready -U $${POSTGRES_USER} -d $${POSTGRES_DB}"], interval: 5s, timeout: 5s, retries: 10 }

  redis:                          # holds rate limits and the arq job queue; AOF on
    image: redis:7-alpine
    restart: unless-stopped
    logging: *logging
    command: ["redis-server","--appendonly","yes"]
    volumes: ["redisdata:/data"]
    healthcheck: { test: ["CMD","redis-cli","ping"], interval: 5s, timeout: 5s, retries: 10 }

  clamav:                         # x86: the standard image is fine
    image: clamav/clamav:stable
    restart: unless-stopped
    logging: *logging
    volumes: ["clamav_db:/var/lib/clamav"]
    healthcheck: { test: ["CMD","/usr/local/bin/clamdcheck.sh"], interval: 30s, timeout: 10s, retries: 10, start_period: 180s }

volumes: { appdata: , pgdata: , redisdata: , clamav_db: , caddy_data: , caddy_config: }
```
Differences from staging: no clamav-debian swap, no mock, `BASE_URL` derived from `SITE_DOMAIN`, postgres no longer sees app secrets,
images tagged `APP_TAG` (rollback), JSON log rotation everywhere, no UDP 443. Memory budget on 8 GB: ClamAV ~1.2–2 GB,
Postgres ~0.7 GB, Next ~0.4 GB, api + worker ~0.5 GB, the rest is page cache. Uvicorn stays a single process (launch traffic);
`--workers 2` is a later option.

## 5. deploy/Caddyfile

Implemented as `deploy/Caddyfile` (the file is authoritative). In short:

- Global: `email {$ACME_EMAIL}`; `servers { import cloudflare-ips.caddy; client_ip_headers CF-Connecting-IP }`. The imported
  file is one generated line, `trusted_proxies static <Cloudflare v4 + v6 ranges>` (§3).
- `(to_api)`: `reverse_proxy api:8000` with `header_up X-Forwarded-For {client_ip}` (replaces whatever the visitor sent) and
  `header_up X-Forwarded-Proto https`.
- `www.{$SITE_DOMAIN}` → `redir https://{$SITE_DOMAIN}{uri} permanent`.
- `{$SITE_DOMAIN}`: `encode zstd gzip`; `Strict-Transport-Security "max-age=604800"` and `-Server`; JSON access log on stdout
  with the query string replaced by `?[redacted]` (admin searches carry customer emails/phones); `/api/health/*` → strip
  `/api` → api; `/api/*` with `request_body max_size 60MB` → api (no response timeout: scans can take a while); `/media/*` →
  static from the read-only `media_public` mount with `Cache-Control: public, max-age=3600` and `nosniff`; everything else →
  `frontend:3000`.

**HSTS ramp (approved change):** launch with `max-age=604800` (1 week), **no `includeSubDomains`**, no `preload`. After ~2 stable
weeks on HTTPS, raise it to `max-age=31536000; includeSubDomains` (comment in the Caddyfile, checklist item §11.9). Caddy's
default `log_credentials` is off, so `Cookie` and `Authorization` are not logged. Headers `Content-Security-Policy`, nosniff
and frame options for pages come from Next (no duplicates added here).

**Verified in Phase 1** (Caddy v2.11.9; `caddy validate` with `SITE_DOMAIN=shop.example.com` → "Valid configuration"; then a
local run with stand-in `api`/`frontend` containers): `/api/health/ready` reaches the api as `/health/ready`; HSTS
`max-age=604800`; no `Server` header; `/media/*` served with `nosniff`; `www` → 301 to the apex; a 61 MB POST → 413; the
access log shows `/shop?[redacted]`; from an untrusted peer, forged `X-Forwarded-For` and `CF-Connecting-IP` are both ignored
(the api sees the real peer); from a trusted peer, `CF-Connecting-IP` is used and the forged `X-Forwarded-For` is dropped.

## 6. `.env.production.example` — what ENVIRONMENT=production requires or refuses (Section D)

`.env.production` lives on the server only (`chmod 600`, git-ignored by `.env.*`, un-ignored template via `!.env.production.example`).
Generate once; re-running replaces the secrets (invalidates sessions, MFA, phone hashes):

```bash
cp .env.production.example .env.production && chmod 600 .env.production
for v in POSTGRES_PASSWORD JWT_SIGNING_KEY CSRF_SECRET IP_HASH_SALT PHONE_HASH_SALT MFA_SECRET_KEY; do
  sed -i "s|^$v=.*|$v=$(openssl rand -hex 32)|" .env.production; done
pw=$(grep '^POSTGRES_PASSWORD=' .env.production | cut -d= -f2); sed -i "s|<POSTGRES_PASSWORD>|$pw|" .env.production
```

| Variable | You provide | Production rule (code) |
|---|---|---|
| `SITE_DOMAIN`, `ACME_EMAIL` | domain; an inbox for certificate notices | Compose stops if empty (`:?`). `BASE_URL` / `FRONTEND_BASE_URL` are derived, so email links and Turnstile's hostname always agree. |
| `ENVIRONMENT=production` | exactly lowercase | `Production` counts as non-production: logs stay plain text and the cookie/mock rules differ. Also turns on JSON logs. `DEBUG=false`. |
| `DATABASE_URL`, `REDIS_URL`, `POSTGRES_USER/PASSWORD/DB` | generated password | Required (no defaults). `DATABASE_URL` must embed the same password. |
| `JWT_SIGNING_KEY`, `CSRF_SECRET`, `IP_HASH_SALT`, `MFA_SECRET_KEY` | 64 hex each, **new for prod** | Required. `MFA_SECRET_KEY` lost = every admin must re-enrol MFA. |
| `PHONE_HASH_SALT` | 64 hex | **≥ 32 chars and not `generate_with__…`, else api and worker refuse to boot. NEVER rotate** (cash blocks depend on it). |
| `MFA_ISSUER=Bekaa3D`, token lifetimes | defaults ok | — |
| Storage `STORAGE_ROOT=/data`, `*_DIR`, `MEDIA_PUBLIC_URL=/media` | as the example | Volume `appdata` (C1 makes it writable by `appuser`). |
| `SCANNER=clamav`, `CLAMAV_HOST=clamav`, `CLAMAV_PORT=3310` | — | `fake` is refused, but only at the first upload. ClamAV down → uploads 503. |
| `CAPTCHA_PROVIDER=turnstile`, `TURNSTILE_SECRET` | secret key of the **DOMAIN widget** | `fake`/unknown refused at boot. Empty secret refused at boot. Site key `NEXT_PUBLIC_TURNSTILE_SITE_KEY` is a **build arg** (rebuild to change). |
| `PAYMENT_PROVIDER=manual` | — | Allowed: `manual`, `none` (checkout 503). `mock`, unknown names and `cash` are refused at boot. Leave `MOCK_WEBHOOK_SECRET` out. |
| `EMAIL_PROVIDER`, `EMAIL_PROVIDER_KEY`, `EMAIL_FROM` | from VS-021 | **Not enforced**: `console` boots and drops mail. The template leaves it **empty**, so the worker refuses to start (loud) until VS-021's provider is set; `console` only knowingly, for a browse-only launch. `EMAIL_FROM=no-reply@DOMAIN`. |
| `LOG_LEVEL=INFO`, `SENTRY_DSN` (optional) | — | Logs are structured JSON, sensitive keys redacted. |
| `APP_VERSION`, `APP_TAG` | `APP_TAG` is written by `update.sh` | Appears in `/api/health/ready` (version, commit). |
| Left out entirely | `WHISH_*`, `MOCK_WEBHOOK_SECRET` | unused |

Cookies: `Secure` + `HttpOnly` + `SameSite=Lax` (refresh cookie scoped to `/api/v1/auth`), CSRF double submit. Works because the
frontend, `/api` and `/media` share one origin. The site only signs in over HTTPS, which is why plain-HTTP-by-IP testing looks logged-out.

**Email DNS (for VS-021; configuration only, nothing built here).** Provider values (SPF include, DKIM keys, return-path)
come from the provider you pick. Pick one that sends over **HTTPS API or port 587**. Contabo may block outbound
port 25 (test with `nc -vz <smtp-host> 587` from the server). Records, all **DNS-only (grey)**:

| Type | Name | Value |
|---|---|---|
| TXT | `@` | `v=spf1 include:<provider-spf> ~all` — **one** SPF record only. Merge includes if you also use Cloudflare Email Routing. |
| CNAME/TXT | `<selector>._domainkey` | DKIM, exactly as the provider shows |
| TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:dmarc@DOMAIN` — move to `p=quarantine` after ~2 weeks of clean reports |
| MX | `@` | only if you want a real inbox for `info@`/`dmarc@` (Cloudflare Email Routing → forwards free to your Gmail) |

After VS-021 lands: send a test to a Gmail address, open "Show original", and confirm SPF, DKIM and DMARC all say `PASS`.

## 7. Payments and Turnstile

**Manual payment (VS-050):** `PAYMENT_PROVIDER=manual` boots in production (ADR-049 d4). Checkout creates a `pending_payment` order
with `next_step: await_admin_contact`; the admin sees a `manual_payment_due` alert and `GET /api/v1/admin/payments?awaiting_confirmation=true`,
contacts the customer by phone/WhatsApp and confirms in the admin UI. Mock is off in three places: boot refusal (it cannot start), the
compose build arg hard-coded `"false"`, and no mock secret in the env file. Smoke test after deploy (§10.4): an STL checkout ends in
"awaiting contact", with no redirect to any payment page.
The unpaid hold is 7 days (`manual_payment_hold_period`) and a customer can hold 3 unpaid orders (`manual_max_open_orders`); review both (§11).

**Turnstile:** Cloudflare dashboard → Turnstile → Add widget → hostname **`DOMAIN` only** (not `www`: it redirects before any page renders; never
`localhost` or a staging host), mode Managed. Site key → `NEXT_PUBLIC_TURNSTILE_SITE_KEY` (build), secret → `TURNSTILE_SECRET`.

**Hostname check (C5) — cut for launch, a later improvement.** The real control is the widget's hostname allow-list in the
dashboard (set it to `DOMAIN` only), and a token from another widget already fails `siteverify` against our secret. Later, as
defence in depth: `TurnstileCaptcha` takes `expected_hostname`; the factory passes the host of `FRONTEND_BASE_URL` only when
`environment == "production"` (Cloudflare's dummy keys return a placeholder hostname); `_judge` raises `CaptchaRefusedError`
and logs `captcha_hostname_mismatch` on a difference. Tests: match, mismatch, missing hostname, not enforced outside
production. About 45 minutes.

## 8. The signup bug ("Something went wrong", no register request reached the api)

Root cause is **not known**. The generic copy is shown for *every* failure that is not a captcha error or a 429, so it hides which one happened:
network error, timeout, 5xx, any other 4xx, or a parse failure. "Never reached the api" is consistent with a dropped connection (the Quick Tunnel is
my first suspect, unverifiable now), a `502/413` produced by the proxy, a client-side 10 s timeout, or a browser extension. Check it on the server **right after
the first successful HTTPS deploy**, before DNS goes orange and again after:

```bash
# 1. route + health through the public name
curl -si https://DOMAIN/api/health/ready | head -5                      # 200, {"status":"ok",version,commit}
# 2. the register route with a deliberately bad captcha token
curl -si -X POST https://DOMAIN/api/v1/auth/register -H 'content-type: application/json' \
  -d '{"email":"probe@example.com","password":"correct horse battery staple","captcha_token":"x"}'
#   400 CAPTCHA_INVALID  -> proxy->api path, secret and Cloudflare reachability all fine
#   503                  -> the api cannot get a verdict: dc logs api | grep captcha_unavailable  (error_codes shows why, e.g. invalid-input-secret)
#   502 / no reply       -> Caddy cannot reach the api: dc ps, dc logs caddy api
# 3. watch both logs while you submit the real form from a phone on mobile data, then from a desktop
dc logs -f --since 1m caddy api
```
In the browser (DevTools → Network, filter `register`, private window, extensions off):
no request listed → a client-side error before `fetch` (read the Console); request `(failed)` → network or proxy (Caddy's log tells whether it arrived);
a status → open the response (`code`) and `X-Request-ID`, then `dc logs api | grep <id>`. If a request shows in Caddy but not in the api, Caddy answered it itself
(status in its JSON log). A request that does reach the api always writes a `POST /api/v1/auth/register` access line.

**C3 — show the real error (implemented, `frontend/src/app/register/page.tsx`).** Still never the backend `detail` or a
validation `msg`: register answers 202 in every account state, so a status or code leaks nothing. Copy owned by the frontend, per kind:

| Failure | Message |
|---|---|
| `network` | We couldn't reach the server. Check your connection and try again. |
| `timeout` | The server took too long to respond. Please try again. |
| HTTP 5xx | The server had a problem (`CODE` or `error 502`). Please try again in a few minutes. |
| HTTP 422 on `email` / `password` | `Email: <safe message from validationErrors>` |
| other 4xx / 422 | Registration failed (`CODE` or `error 400`). Please check your details and try again. |
| `parse` | The server sent a response we couldn't read. Please try again in a few minutes. |
| not an ApiError | Something went wrong (unexpected error). Please reload the page and try again. |
| captcha (400 / 503 / 422 on the token), 429 | unchanged |

A `code` is shown only if it matches `^[A-Z][A-Z0-9_]{1,63}$`; otherwise the status is used. Nothing is written to the browser
console (the project logs raw errors there only outside production, see `error.tsx`); the reference on the page plus
DevTools → Network is the diagnostic. Login, forgot-password and resend still share the old catch-all and could reuse this later.

## 9. Backups (Section F, ~2 h)

Local, nightly 02:30 (host cron, user `deploy`), keep **7**; **off-server copy** after every run, encrypted client-side.

**Off-server: Cloudflare R2 or Backblaze B2, same rclone setup** (approved change: both are supported, in case R2 asks for a
card you can't use). `deploy/backup.sh` only knows a remote called **`offsite`**: a `crypt` remote wrapping either provider, so
the dumps, archives and `.env.production` leave the server encrypted. Free tiers at the time of writing: about 10 GB on each;
confirm the current terms when signing up.

| Step | Cloudflare R2 | Backblaze B2 |
|---|---|---|
| 1. Bucket | R2 → Create bucket `bekaa3d-backups` | Buckets → Create `bekaa3d-backups` (private) |
| 2. Key | R2 → Manage API tokens → *Object Read & Write*, this bucket only → Access Key ID + Secret | App Keys → Add key, this bucket only, Read and Write → keyID + applicationKey |
| 3. Storage remote | `rclone config create store s3 provider=Cloudflare access_key_id=<id> secret_access_key=<secret> endpoint=https://<ACCOUNT_ID>.r2.cloudflarestorage.com acl=private` | `rclone config create store b2 account=<keyID> key=<applicationKey>` |
| 4. Encrypted remote (same for both) | `rclone config create offsite crypt remote=store:bekaa3d-backups password=$(rclone obscure '<P1>') password2=$(rclone obscure '<P2>')` | same |

`<P1>` / `<P2>`: two long random passwords (`openssl rand -hex 24`), **written into the password manager before the first
backup**; without them the off-site copies cannot be decrypted. Check: `rclone lsd store:` lists the bucket, and
`rclone mkdir offsite:db && rclone ls offsite:` works. The config lives in `~deploy/.config/rclone/rclone.conf` (chmod 600).
Switching provider later means recreating `store` only; `offsite` stays the same.

`deploy/backup.sh nightly` (implemented): disk check (fails at ≥ 85 %), `pg_dump -Fc` from the postgres container, a tar of the
`bekaa3d_appdata` volume, keep 7 locally (`backups/nightly-*`), then `rclone copy` of both plus `.env.production` to `offsite:`,
off-site retention 30 days, and a healthchecks.io ping (`HC_URL`; `/fail` on any error). `deploy/backup.sh predeploy` is the
local-only restore point that `update.sh` takes before migrating (keeps 3).

Cron: `30 2 * * * /opt/bekaa3d/deploy/backup.sh nightly >> /opt/bekaa3d/backups/backup.log 2>&1`.
If `appdata` grows beyond a few GB, switch the files step to an incremental `rclone sync`.

**Restore test (do it once before launch, then monthly)** — into a scratch database, production untouched:
```bash
f=$(ls -1t backups/nightly-db-*.dump | head -1)
dc exec -T postgres createdb -U "$POSTGRES_USER" restore_test
dc exec -T postgres pg_restore -U "$POSTGRES_USER" -d restore_test --no-owner < "$f"
dc exec -T postgres psql -U "$POSTGRES_USER" -d restore_test -c "select count(*) from users; select max(version_num) from alembic_version;"
dc exec -T postgres dropdb -U "$POSTGRES_USER" restore_test
tar tzf "$(ls -1t backups/nightly-files-*.tgz | head -1)" | head      # lists media_public/, uploads_private/…
rclone copy offsite:db/ /tmp/rt --max-age 2d && ls -l /tmp/rt         # the off-site copy decrypts and has the right size
```
**Real restore** (corruption/bad deploy): `dc stop api worker`; `dc exec -T postgres pg_restore -U … -d … --clean --if-exists < dump`;
files: `docker run --rm -i -v bekaa3d_appdata:/d alpine:3 sh -c 'rm -rf /d/* && tar xzf - -C /d' < files.tgz`;
`dc run --rm api alembic upgrade head`; `dc up -d`.
**New server** (disaster): §2 hardening, clone, bring back `.env.production` (rclone `offsite:config/`), `dc up -d postgres`, create DB if
needed, `pg_restore`, restore files, `alembic upgrade head`, `dc up -d`, point DNS at the new IP.

## 10. First deploy, first admin, updates

### 10.1 First deploy (Section E, ~1.5–2 h)

```bash
# on the server as deploy
ssh-keygen -t ed25519 -f ~/.ssh/bekaa3d_deploy -N ""      # add the .pub as a READ-ONLY Deploy key in the GitHub repo
printf 'Host github.com\n  IdentityFile ~/.ssh/bekaa3d_deploy\n  IdentitiesOnly yes\n' >> ~/.ssh/config
sudo mkdir -p /opt/bekaa3d && sudo chown deploy: /opt/bekaa3d
git clone -b deploy/production git@github.com:hussienhajjhassanbusiness-design/Bekaa3D-1.2.git /opt/bekaa3d
cd /opt/bekaa3d && cp .env.production.example .env.production   # fill in (§6); chmod 600
deploy/update-cloudflare-ips.sh
export APP_TAG=$(git rev-parse --short HEAD) && sed -i "s/^APP_TAG=.*/APP_TAG=$APP_TAG/" .env.production
dc build
dc up -d postgres redis clamav            # wait until clamav is healthy (2–3 min: it downloads signatures)
dc run --rm api alembic upgrade head
dc up -d && dc ps                         # everything healthy
curl -fsS https://DOMAIN/api/health/ready
```
Then §3 (certificate → orange), §8 probes, and `sudo ss -tlnp` + external `nmap` (only 22/80/443).

### 10.2 `deploy/update.sh` (update flow) and `deploy/rollback.sh`

`deploy/update.sh` (implemented): `git fetch` + `merge --ff-only origin/deploy/production` → refresh the Cloudflare ranges →
`APP_TAG=<short sha>` exported **in the shell only** → `dc build` (the old containers keep serving) → `backup.sh predeploy` →
`alembic upgrade head` (new image) → only then write `APP_TAG` into `.env.production` and the old tag into `.prev-tag` →
`dc up -d` (swaps api/worker/frontend, ~10–40 s of 502s) → `caddy reload` → wait until `/api/health/ready` reports the new
commit → delete all but the three newest images (never the running or the previous one). A failure before the swap leaves the
running release and `.env.production` untouched.

Read each new migration before deploying: additive ones (new table/column) are safe while the old code still runs.

**Rollback:** `deploy/rollback.sh` (to `.prev-tag`) or `deploy/rollback.sh <tag>`: checks both images still exist, writes the
tag into `.env.production`, `dc up -d --no-build api worker frontend`, waits until `/api/health/ready` reports it. Running it again
returns to the release just left. Rollback restores **code only**: if the failed release ran a migration the old code cannot
use, restore the `predeploy-db-*` dump (§9) and accept losing what changed since. Never `alembic downgrade` unless that
migration's downgrade has been read and tested.

### 10.3 First admin (incl. TOTP)

1. `https://DOMAIN/register` with the admin's real email (real Turnstile; do this in a browser, since it also proves §7 and §8).
2. No verification mail exists yet (B1) and the console log has no link, so verify and promote in SQL. The `auth_epoch` bump ends existing sessions so the next login carries the role:
   ```bash
   dc exec postgres psql -U bekaa3d -d bekaa3d -c \
     "UPDATE users SET email_verified_at = now(), role='admin', auth_epoch = auth_epoch + 1
      WHERE lower(email)=lower('ADMIN@EMAIL') RETURNING id, role, email_verified_at;"
   ```
3. Log in. The admin area forces MFA enrolment: scan the QR in an authenticator app, confirm the code, and **save the 10 recovery codes offline, outside the server** (shown once).
4. From then on login is password + TOTP. Consider a second admin in the same way as a backup.
(The promotion bypasses the audit log. Write the date in your notes.)

### 10.4 Post-deploy smoke test (before any real customer)

`scripts/smoke/vs012_post_deploy.sh https://DOMAIN` (read-only) + browser: home, `/shop`, `/login`, `/register` (Turnstile renders, register shows a real result), `/contact`,
admin login with TOTP, upload a product image (proves ClamAV, `/data` ownership and `/media`), then one STL checkout with a throwaway test product and a second test customer
(manual-payment flow, admin confirm; requires B1 or a SQL-verified test customer). `dc logs api worker | grep -i -E "error|traceback"` should be empty.

## 11. Pre-launch checklist (Section G, ~3 h)

1. **Test data:** the production DB is born empty. Do the end-to-end test with *one throwaway product and test accounts*, then **reset** before real data
   so reports, order numbers and audit start clean:
   ```bash
   dc down && docker volume rm bekaa3d_pgdata bekaa3d_appdata bekaa3d_redisdata   # keep caddy_data (certs) and clamav_db
   dc up -d postgres redis clamav && dc run --rm api alembic upgrade head && dc up -d
   ```
   then redo §10.3 (register, SQL promote, MFA) and enter the real catalog. Secrets are unchanged, so nothing else is redone.
2. **Owner settings** (Admin → Settings), shop stays closed until last: `whatsapp_number` (E.164, e.g. `+961…`), `pickup_address`, `pickup_hours`,
   `cash_payment_enabled`, `cash_max_order_total` (cents, default 10000 = 100 USD), `cash_max_open_orders` (1), `manual_max_open_orders` (3),
   `manual_payment_hold_period` (default 7 days; confirm with the owner). **Last of all** `accepting_orders = true`.
3. **Page title (C2):** `frontend/src/app/layout.tsx` still has `title: "Create Next App"` / "Generated by create next app". Set a real title and description
   (e.g. "Bekaa3D — 3D-printed goods & STL files"), no `title.template` because other pages already hard-code "… — Bekaa3D". Update `layout.test.tsx` if it asserts it.
4. **Legal pages (C4, implemented with placeholders):** `/privacy` and `/terms` exist, linked from a "Legal" nav in the footer's
   bottom bar and below the checkout consent boxes (new tab, outside the checkbox labels; cart and offer checkout share it).
   Each page carries a warning banner ("Placeholder: this page is not the final text…") and, per section, a
   "[Placeholder: owner to write this section.]" marker plus the points the text must cover (taken from what the shop actually
   does). Both are `noindex` until the real text lands. **Before launch:** the owner's reviewed wording replaces the sections, and
   the banner and the `robots` noindex are removed (a lawyer's review is advisable for Lebanese requirements). Also check
   `/about` and `/contact` copy for real contact details.
5. **Monitoring (free):** UptimeRobot (or similar) HTTPS monitors on `https://DOMAIN/api/health/ready` and `https://DOMAIN/`, alerting to email/phone;
   healthchecks.io for the backup (§9). Weekly glance: `dc ps` (worker health), `df -h`, `docker system df`.
6. Backup running and restore test passed (§9). Off-site copy exists. `.env.production` and the rclone passwords are in the password manager.
7. Certificate valid and both records orange (§3); `curl -sI https://DOMAIN | grep -i strict-transport`; `curl -sI http://DOMAIN` redirects; `www` redirects.
8. Email works end to end with SPF/DKIM/DMARC `PASS` (after VS-021), or the browse-only fallback is in force.
9. **About 2 weeks after launch, if HTTPS has been stable:** raise HSTS in `deploy/Caddyfile` to
   `max-age=31536000; includeSubDomains` (only once every subdomain in use serves HTTPS), commit, deploy, check with `curl -sI`.
10. Later improvements (not launch): C5 Turnstile hostname check (§7); the C3 failure messages on login, forgot-password and resend.

## 12. Time estimate and what to cut

| Part | Hands-on |
|---|---|
| A Hardening + Docker (§2) | 1–1.5 h |
| B Branch, compose, Caddyfile, env example, scripts (§1, §4–§6, §9–§10) | 2.5–3 h |
| C Domain, Cloudflare, Turnstile (§3, §7) | 1 h (+ DNS wait) |
| D Code C2, C3, C4 (placeholders) | 4 h (owner's legal text later) |
| E First deploy, admin, smoke (§10) | 2 h |
| F Backups, rclone, restore test (§9) | 2 h |
| G Test purchase, reset, settings, monitors (§11) | 3 h |
| **Total** | **~16–18 h**, plus **VS-021 (outside this plan)** |

Suggested split: **Day 1** A, B, C, start E (site up on HTTPS, probes of §8). **Day 2** F, D, rest of E, G, then switch on ordering.

If 2 days are not enough, cut in this order (all safe; C5 is already cut): (1) UptimeRobot beyond one monitor; (2) the Postgres
tuning flags and the slow-query log; (3) the log filter in Caddy (keep the plain `log`). The legal pages ship as marked placeholders
until the owner's text arrives. **Do not cut:** hardening, HTTPS, fresh secrets, nightly backup plus one off-server copy and a single restore test, the
`/data` fix, and email (or the browse-only launch). If VS-021 is late, launching with `accepting_orders=false` (§0 B1) is the safe cut: the site, catalog and WhatsApp work, and ordering opens when email does.

## 13. What is verified and what is not

Verified in Phase 1: the Caddyfile (§5: validate, routing, HSTS, log redaction, real-IP handling); the compose file
(`docker compose config`: only Caddy publishes ports, mock hard-coded `"false"`, `BASE_URL` derived from `SITE_DOMAIN`); the
backend image (`/data` owned by `appuser`, writable on a fresh named volume); the frontend image (builds and runs as `node`,
site key inlined, `/privacy` and `/terms` prerendered, no "Create Next App"); `.env.production.example` filled by the documented
loop passes the production boot checks for captcha, phone salt and `PAYMENT_PROVIDER=manual` (→ `['manual']`), while mock, the
fake captcha and a short salt are refused; the template's empty `EMAIL_PROVIDER` makes the worker refuse to boot, as intended
until VS-021; shellcheck is clean on all four scripts.

Still to verify on the server or with providers:
- Contabo outbound port 25 blocking, and the chosen email provider's supported ports.
- Current R2 and B2 free-tier terms (card requirement); UptimeRobot / healthchecks.io free limits.
- `/usr/local/bin/clamdcheck.sh` in `clamav/clamav:stable` on x86 (the dev compose already relies on it).
- `update.sh`, `rollback.sh` and `backup.sh` end to end (they need the running stack, rclone and a real domain).
- `nmap` from outside after the first deploy (only 22/80/443).
