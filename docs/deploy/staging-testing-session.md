# Staging testing session (Windows + Cloudflare Quick Tunnel)

How to host Bekaa3D for online testing from a Windows machine: the full stack runs in
Docker as the separate project `bekaa3d-staging` (`ENVIRONMENT=staging`), and a Cloudflare
Quick Tunnel gives it a public `https://<random>.trycloudflare.com` URL.
Design and reasoning: [`docs/plans/DEPLOY-staging-tunnel-plan.md`](../plans/DEPLOY-staging-tunnel-plan.md).

> **One host at a time.** Each host has its **own** database, uploads and admin
> account (Docker volumes on that machine). Testers on two hosts see two unrelated shops.
> Agree on who hosts a session, and share that host's tunnel URL.

All commands are **PowerShell**, run from the repository root.

---

## First-time setup for a new host

### 1. Prerequisites

- **Docker Desktop** with the WSL2 backend, running.
- **Git**.
- About **4 GB free RAM** while the stack runs (ClamAV alone uses ~1.1 GB).
- Optional: cap WSL's memory in `%UserProfile%\.wslconfig`, then run `wsl --shutdown`:
  ```ini
  [wsl2]
  memory=6GB
  ```

### 2. Install cloudflared (≥ 2026.9.2 for `--allowed-mail`)

```powershell
winget install --id Cloudflare.cloudflared
cloudflared --version
```
Open a new terminal afterwards so `cloudflared` is on `PATH`.

### 3. Clone

```powershell
git clone https://github.com/hussienhajjhassanbusiness-design/Bekaa3D-1.2.git Bekaa3D-staging
cd Bekaa3D-staging
```

### 4. Create `.env.staging` with your own secrets

`.env.staging` is git-ignored. Never commit it, and never copy another host's file: generate your own.
This block copies the example, fills every secret with 64 random hex characters, and puts the
database password into `DATABASE_URL`:

```powershell
Copy-Item .env.staging.example .env.staging
$envText = Get-Content .env.staging -Raw
foreach ($v in 'POSTGRES_PASSWORD','JWT_SIGNING_KEY','CSRF_SECRET','IP_HASH_SALT','PHONE_HASH_SALT','MFA_SECRET_KEY','MOCK_WEBHOOK_SECRET') {
    $b = New-Object byte[] 32
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
    $secret = -join ($b | ForEach-Object { $_.ToString('x2') })
    $envText = $envText -replace "(?m)^$v=.*$", "$v=$secret"
}
$pw = [regex]::Match($envText, '(?m)^POSTGRES_PASSWORD=([0-9a-f]+)').Groups[1].Value
$envText = $envText.Replace('<POSTGRES_PASSWORD>', $pw)
Set-Content .env.staging $envText -Encoding ascii -NoNewline
```

Run it **once**. Re-running it replaces the secrets, so the existing database password no longer
matches and every session, MFA secret and phone hash is invalidated. To start over completely,
see [Reset everything](#reset-everything).

### 5. Define the `dcs` shortcut

Every command below uses it. Paste it into each new terminal, or add it to your `$PROFILE`:

```powershell
function dcs { docker compose -p bekaa3d-staging --env-file .env.staging -f docker-compose.staging.yml @args }
```

### 6. Build, start and migrate

```powershell
dcs build
dcs up -d postgres redis clamav
dcs ps
```
Wait until `clamav` shows `(healthy)`. The first boot downloads virus definitions and takes 2–3 minutes.

```powershell
dcs run --rm api alembic upgrade head
dcs up -d
dcs ps
```
All seven services should be `Up`, and all except `caddy` should show `(healthy)`. Check locally:

```powershell
curl.exe -fsS http://localhost:8080/api/health/ready
```

### 7. Start the tunnel and set the URL

Do this as in [Each testing session](#each-testing-session), steps 3–4.

### 8. Create the first admin (once per host)

1. Open the tunnel URL, then **register** with the admin's email address.
2. Get the verification link from the worker log and open it:
   ```powershell
   dcs logs worker --since 10m | Select-String -Pattern 'verify-email'
   ```
3. Promote the account. Bumping `auth_epoch` ends its current sessions, so the next login carries the role:
   ```powershell
   dcs exec postgres psql -U bekaa3d -d bekaa3d -c "UPDATE users SET role='admin', auth_epoch = auth_epoch + 1 WHERE email='ADMIN@EXAMPLE.COM';"
   ```
   The output must be `UPDATE 1`.
4. **Log in** again. The admin area asks you to set up two-step login: scan the QR code with an
   authenticator app, enter the 6-digit code, and **save the 10 recovery codes** (they are shown only once).
5. From now on the admin login asks for the authenticator code after the password.

---

## Each testing session

### 1. Start Docker Desktop and the stack

```powershell
cd <path-to>\Bekaa3D-staging
function dcs { docker compose -p bekaa3d-staging --env-file .env.staging -f docker-compose.staging.yml @args }
docker compose down          # only if the dev stack is running in this same folder (frees RAM)
dcs up -d postgres redis clamav
dcs run --rm api alembic upgrade head
dcs up -d
dcs ps
```

### 2. Check it locally

```powershell
curl.exe -fsS http://localhost:8080/api/health/ready
```

### 3. Start the tunnel (second terminal, leave it open)

Anyone with the link:
```powershell
cloudflared tunnel --url http://localhost:8080
```

Only invited testers (Cloudflare emails each one a one-time PIN; browsers only):
```powershell
cloudflared tunnel --url http://localhost:8080 --allowed-mail tester@example.com
```
For several testers use `--allowed-mail 'a@example.com,b@example.com'`. For a whole domain use `--allowed-mail '*@example.com'`.

Copy the `https://<random>.trycloudflare.com` URL that cloudflared prints.

### 4. Point the stack at the new URL (back in the first terminal)

```powershell
.\deploy\staging-url.ps1 https://<random>.trycloudflare.com
```
This recreates only `api` and `worker`, with no rebuild. Share the URL with the testers.
Each new URL starts a fresh cookie jar, so everyone logs in again.

---

## During a session

### Read email links (emails are written to the worker log, not sent)

```powershell
dcs logs worker --since 30m | Select-String -Pattern 'verify-email|reset-password'
```

### Settle a mock payment

Take the payment id from the admin order view, then:
```powershell
dcs run --rm -v "${PWD}\scripts:/app/scripts:ro" api python scripts/mock_pay.py <payment_id> paid
```
Other outcomes: `processing`, `failed`, `expired`. The worker picks up the change within about a minute.

### Captcha

Staging uses Cloudflare's always-pass **test** keys. The widget shows "Testing only" and always passes.

### Status and logs

```powershell
dcs ps
dcs logs -f api worker
docker stats --no-stream
```

---

## Stop cleanly

1. Press **Ctrl+C** in the cloudflared terminal. The URL stops working immediately.
2. Back up (recommended):
   ```powershell
   .\deploy\backup-staging.ps1 -WithUploads
   ```
3. Stop the containers. All data stays in the Docker volumes:
   ```powershell
   dcs stop
   ```

> **Never run `dcs down -v`** unless you mean to delete the database, uploads and ClamAV definitions.

---

## Backups

```powershell
.\deploy\backup-staging.ps1                # database only -> backups\bekaa3d-<date>.dump (keeps 7)
.\deploy\backup-staging.ps1 -WithUploads   # + uploads     -> backups\appdata-<date>.tgz  (keeps 3)
```

Restore the database:
```powershell
dcs exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists /backups/<file>.dump'
```

Restore the uploads:
```powershell
docker run --rm -v bekaa3d-staging_appdata:/d -v "${PWD}\backups:/b" alpine tar xzf /b/<file>.tgz -C /d
dcs run --rm -u root api chown -R appuser:appuser /data
```

Nightly (optional): in Task Scheduler, create a daily task with "Run task as soon as possible after a
scheduled start is missed" enabled, and this action:
```
powershell.exe -NoProfile -ExecutionPolicy Bypass -File <path-to>\Bekaa3D-staging\deploy\backup-staging.ps1
```

---

## Updating to new code

```powershell
git pull
dcs build
dcs run --rm api alembic upgrade head
dcs up -d
```

---

## Reset everything

This deletes this host's staging database, uploads and admin account:
```powershell
dcs down -v
```
Then repeat first-time setup from step 4 (new secrets) or step 6 (keep the secrets).

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `dcs ps` shows `clamav` starting for minutes | First boot is downloading definitions. Wait; `api` and `worker` start after it is healthy. |
| Tunnel URL works but login does not stick | `PUBLIC_URL` is not the current tunnel URL. Run `.\deploy\staging-url.ps1 <url>`. Open the site only through the `https://` tunnel URL or `http://localhost:8080`. |
| Email links point to an old URL | They were created before the URL changed. Replace the host part by hand. |
| `running scripts is disabled` | `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`, or run the script with `powershell -ExecutionPolicy Bypass -File ...`. |
| Images 404 after restoring uploads | Run the `chown` line from the uploads restore again. |
| Testers get 429 errors | The tunnel allows at most 200 requests in flight. Fine for normal testing. |
