# VS-021 — Production email (+ admin bootstrap CLI)

Status: **APPROVED and implemented** on this branch (not merged). The "Approved decisions" section below
supersedes anything further down that differs; the rest is kept as the reasoning.
Branch: `feature/VS-021-production-email` (from `main` at `00cf87c`).
Urgency: production (https://bekaa3d.com) runs `EMAIL_PROVIDER=console`, so every email is
dropped and no one can verify an address, which means no one can order. Target: live within ~1 day.

---

## Approved decisions (these override the text below where they differ)

**Scope shipped:** Resend provider (httpx; the outbox row id as `Idempotency-Key`; click tracking
off in the Resend dashboard), real subject + text + HTML for `verification_email`,
`password_reset_email`, `order_payment_confirmed`, `order_checkout_expired`, `order_cash_placed`,
`order_awaiting_payment`, `order_refund_issued`, `order_refund_cancelled` and `admin_payment_alert`,
and a generic fallback email for every other template; the console-in-production refusal; the
`create-admin` and `send-test-email` CLI commands.

**Answers to §11:**
1. Reply-to `bekaa3d.store@gmail.com`. DMARC `p=none` **without `rua`** for now: reports to an
   external gmail.com address need an authorisation record that Gmail will not publish. Later: add
   `rua=mailto:dmarc@bekaa3d.com`, with `dmarc@bekaa3d.com` forwarded to the Gmail through
   Cloudflare Email Routing.
2. From: `Bekaa3D <orders@bekaa3d.com>` (`EMAIL_FROM=orders@bekaa3d.com`, `EMAIL_FROM_NAME=Bekaa3D`).
3. The payment alert links to `/admin/payments`.
4. Only the **worker** refuses to start on a bad email configuration or on console-in-production.
   The **API keeps serving**: it logs `email_misconfigured` (with the reason, never a secret) at
   startup and `/api/health/ready` returns `"email": "ok" | "console" | "misconfigured"` (still
   HTTP 200). `deploy/update.sh` prints a warning when the status is `misconfigured`.

**Deviations from the sketch below:**
- The console provider is unchanged (it still logs payload keys only); only the Resend provider renders.
- The provider opens one short-lived `httpx.AsyncClient` per send (no client lifecycle to manage);
  the worker resolves the provider once at startup and hands it to `dispatch_outbox` through `ctx`.
- `EMAIL_PROVIDER_KEY` is a `SecretStr`. Config validation lives in one function
  (`integrations/email/config_check.py`) shared by the factory, the API startup log and `/health/ready`.
- Verification and reset links are rebuilt at send time from the token and `FRONTEND_BASE_URL`
  (the payload's URL is ignored).
- `User` gained `promote_to_admin`, and `UserRepository.save` now persists `role`.

**Follow-up (tomorrow):** dedicated wording for `order_stl_delivered`, `order_cancelled`,
`offer_countered`, `offer_accepted`, `offer_rejected`, `offer_expiring_soon` (today they use the
generic email); Resend bounce/complaint webhooks; the `rua` DMARC address above.

---

## 0. What the code does today (findings)

| Area | Today | File |
| --- | --- | --- |
| Port | `EmailProviderPort.send(*, to, template, payload)`; must raise on failure | `src/app/integrations/email/ports.py` |
| Factory | Only `console`; anything else → `NotImplementedError` | `src/app/integrations/email/factory.py` |
| Console | Logs `to`, `template`, `payload_keys` only; returns normally → row marked **sent** (mail lost) | `src/app/integrations/email/console.py` |
| Worker | Calls `get_email_provider()` at startup → bad provider = crash loop (good, keep) | `src/app/worker.py:45` |
| API | Does **not** check the email provider at boot | `src/app/main.py` lifespan |
| Outbox job | `dispatch_outbox` every minute, 1 row per transaction, `SKIP LOCKED`; on exception → `mark_failed` with backoff `60 s × 2^attempt`; `MAX_OUTBOX_ATTEMPTS = 5` → `FAILED` + payload redacted; on success `mark_sent` + payload redacted | `src/app/jobs/outbox.py`, `src/app/platform/domain/entities.py` |
| Error scrubbing | `last_error` has every payload value replaced with `[redacted]` (BUG-22) | `EmailOutboxMessage.scrub` |
| Rendering | **None exists.** Templates are just string names + JSON payloads; nothing turns them into a subject/body | — |
| Config | `EMAIL_PROVIDER`, `EMAIL_PROVIDER_KEY`, `EMAIL_FROM` already in `Settings` and `.env.production.example` | `src/app/core/config.py:64-66` |
| Links | Only verification and reset carry links; both already built from `FRONTEND_BASE_URL` with the token in the `#fragment` | `identity/application/services/verification.py`, `password_reset.py` |
| Compose | api and worker both get `FRONTEND_BASE_URL=https://${SITE_DOMAIN}` | `docker-compose.prod.yml` |
| Admin creation | No API, no CLI — raw SQL only (no audit row, no epoch bump) | — |

Consequence: the real work is **(a)** an HTTP provider and **(b)** a renderer for 15 templates. The
outbox already handles retries, backoff, terminal failure, and redaction correctly. A failed send is
already not marked sent; console is the only thing that "succeeds" without sending.

### Every template the app enqueues today (15)

| # | Template | Producer | Recipient | Payload keys (relevant) | Link in email (new, built from `FRONTEND_BASE_URL`) |
| --- | --- | --- | --- | --- | --- |
| 1 | `verification_email` | identity/verification | customer | `verification_url`, `token`, `expires_at` | `verification_url` (already built) |
| 2 | `password_reset_email` | identity/password_reset | customer | `reset_url`, `token`, `expires_at` | `reset_url` (already built) |
| 3 | `order_payment_confirmed` | payments/ordering_side | customer | `order_id`, `order_number`, `total_cents`, `currency`, `fulfillment_method`, `estimated_dispatch_at`, `delivery_fee_note` | `/account/orders/{order_id}` |
| 4 | `order_checkout_expired` | payments/ordering_side | customer | `order_id`, `order_number` | `/account/orders/{order_id}` |
| 5 | `order_cash_placed` | ordering/notices | customer | `order_number`, `amount_due_cents`, `currency`, `fulfillment_method`, `estimated_dispatch_at`, `delivery_fee_note`, `pickup` | `/account/orders/{order_id}` |
| 6 | `order_awaiting_payment` | ordering/notices | customer | `order_number`, `total_cents`, `currency` | `/account/orders/{order_id}` |
| 7 | `order_stl_delivered` | fulfillment/delivery_side | customer | `order_number`, `item_id`, `product_name` | `/account/stl-files` |
| 8 | `order_cancelled` | fulfillment/delivery_side | customer | `order_number`, `items`, `order_cancelled`, `amount_due_cents`, `refund_cents`, `currency` | `/account/orders/{order_id}` |
| 9 | `order_refund_issued` | payments/refund_side | customer | `order_number`, `refund_id`, `amount_cents`, `currency` | `/account/orders/{order_id}` |
| 10 | `order_refund_cancelled` | payments/refund_side | customer | same as 9 | `/account/orders/{order_id}` |
| 11 | `admin_payment_alert` | payments/alerts | every active admin | `kind`, `payment_id`, `order_id`, `order_number`, `provider`, details | `/admin/payments` (or `/admin/orders/{order_id}`) |
| 12 | `offer_countered` | negotiation/respond_to_offer | customer | `offer_id`, `product_name`, `amount_cents`, `currency`, `responds_by` | `/account/offers/{offer_id}` |
| 13 | `offer_accepted` | negotiation/respond_to_offer | customer | `offer_id`, `product_name`, `agreed_amount_cents`, `currency`, `checkout_expires_at` | `/account/offers/{offer_id}` |
| 14 | `offer_rejected` | negotiation/respond_to_offer | customer | `offer_id`, `product_name`, `cooldown_until` | `/account/offers/{offer_id}` |
| 15 | `offer_expiring_soon` | negotiation/expire_offers | customer | `offer_id`, `product_name`, `amount_cents`, `currency`, `responds_by` | `/account/offers/{offer_id}` |

Implementation step 1 re-greps every `outbox.add` / `mailer.send` / `*_TEMPLATE` and confirms each
template's exact payload against the producer and `docs/notification-contract.md`, and confirms the
`[id]` route params (`frontend/src/app/account/orders/[id]`, `account/offers/[id]`) take the UUID.
The renderer builds non-token links from `settings.frontend_base_url.rstrip('/')` — never from the
payload, never from `BASE_URL`. No new link ever carries a token.

---

## 1. Provider: Resend (recommended)

**Resend**, over its HTTPS API (`POST https://api.resend.com/emails`, `Authorization: Bearer <key>`).

Why:
- One JSON POST with `from`, `to`, `subject`, `text`, `html`, `reply_to`. We already depend on
  `httpx`, so **no new dependency** (no SDK needed).
- HTTPS on 443 → Contabo's port-25 block is irrelevant.
- Supports an `Idempotency-Key` header → we send the outbox row's UUID, which closes most of the
  at-least-once re-send window that the outbox docstring describes (verify the key's retention window).
- DNS setup is 3–4 records, DKIM-signed with `d=bekaa3d.com` → DMARC aligns.
- Before the domain is verified you can send from `onboarding@resend.dev` **to your own account
  address only** — exactly the "real test send to myself" we need.

Brevo would work too (HTTP API, larger free daily quota), but it needs account/sender approval
steps, and its API is no simpler for us. Nothing in the code favours it.

Free tier (**verify on resend.com/pricing before relying on it**): ~3,000 emails/month,
~100/day, 1 domain, API rate limit ~2 req/s. Our volume is far below this. The daily cap is the
one to watch: a burst of admin alerts × admins could hit it; the outbox would just retry later.

---

## 2. Implementation (inside the existing abstraction + outbox)

### 2.1 Files

```
src/app/integrations/email/
  ports.py        # + optional idempotency_key kwarg; + EmailRendering dataclass
  rendering.py    # NEW: render(template, payload, settings) -> RenderedEmail(subject, text, html)
  templates.py    # NEW: one entry per template (subject + text body + html body)
  resend.py       # NEW: ResendEmailProvider(httpx)
  console.py      # renders too, logs subject + template + payload_keys (still no values, no link)
  factory.py      # "console" | "resend"; production guard (§7)
  errors.py       # NEW: EmailSendError, PermanentEmailError
src/app/jobs/outbox.py   # pass idempotency_key=str(message.id); PermanentEmailError -> straight to FAILED
src/app/main.py          # lifespan logs email_misconfigured (does NOT refuse to boot); health.py reports it
src/app/core/config.py   # + email_from_name, email_reply_to, email_timeout_seconds, email_allow_console_in_production
```

### 2.2 Config

| Env var | Default | Production value |
| --- | --- | --- |
| `EMAIL_PROVIDER` | `console` | `resend` |
| `EMAIL_PROVIDER_KEY` | `""` | Resend API key (`re_...`), **sending-only** permission, scoped to `bekaa3d.com`. Becomes `SecretStr`. |
| `EMAIL_FROM` | `no-reply@example.com` | `orders@bekaa3d.com` |
| `EMAIL_FROM_NAME` (new) | `Bekaa3D` | `Bekaa3D` → header `Bekaa3D <no-reply@bekaa3d.com>` |
| `EMAIL_REPLY_TO` (new) | `""` | `bekaa3d.store@gmail.com` (replies go to a real inbox) |
| `EMAIL_TIMEOUT_SECONDS` (new) | `10` | `10` |
| `EMAIL_ALLOW_CONSOLE_IN_PRODUCTION` (new) | `false` | unset (§7) |

Validation at factory time: `resend` requires a non-empty key and an `EMAIL_FROM` that is not
`@example.com`; otherwise raise → worker and API refuse to start (loud, like today).

### 2.3 Resend provider behaviour

- One shared `httpx.AsyncClient(base_url="https://api.resend.com", timeout=httpx.Timeout(10, connect=5))`,
  closed in the worker's `on_shutdown` (same pattern as payment providers).
- `send()` renders first (an unknown template raises `PermanentEmailError` — a code bug, no point retrying 5×).
- Headers: `Authorization: Bearer <key>`, `Idempotency-Key: <outbox id>`, `User-Agent: bekaa3d/<version>`.
- Response handling:
  - `2xx` → return (outbox marks sent).
  - `429`, `5xx`, timeouts, connection errors → raise `EmailSendError` → outbox `mark_failed`
    with the existing backoff (1, 2, 4, 8 min → FAILED after 5 attempts, ~15 min total).
  - `400` / `422` (invalid recipient/payload) → `PermanentEmailError` → outbox marks FAILED now.
  - `401` / `403` (bad key / unverified domain) → **retryable** `EmailSendError`: it's a config
    error you can fix by redeploying within the backoff window, and the log line is loud.
- **No retries inside the provider** — the outbox is the single retry mechanism. Keeps one
  worker tick short (10 s max per message × 20 per batch).
- Error text = `f"resend {status}: {error.name}"` only (Resend's error `name`, e.g.
  `validation_error`) — never the response body, never the request, never headers. The outbox
  additionally scrubs payload values, so a token cannot reach `last_error` or logs either way.
- Logging: one `email_sent` info line with `outbox_id`, `template`, provider message id, and the
  recipient's **domain only**. Never the subject's variable parts, body, link, token or key.

### 2.4 Outbox change (small)

```python
except PermanentEmailError as exc:
    message.mark_failed_permanently(str(exc), at=now)   # FAILED + redacted, logs outbox_message_permanently_failed
except Exception as exc:
    ...existing backoff path...
```
`mark_failed_permanently` is a new entity method (sets attempt_count += 1, scrubbed error, FAILED,
redact). Everything else in `dispatch_outbox` stays as it is.

---

## 3. Content

- Every email: **plain text + simple HTML** (inline styles, a single 600 px column, no images,
  no tracking pixels, no external CSS). Turn off Resend open/click tracking (click tracking would
  rewrite the token link through Resend's domain — **must stay off**).
- Sender `Bekaa3D <orders@bekaa3d.com>`, reply-to the store's Gmail.
- Templates in Python (`templates.py`): a subject string + a text function + an html function per
  template. All payload values HTML-escaped (`html.escape`) in the HTML part. Money formatted from
  cents + currency with one shared helper; dates formatted from ISO strings in one helper.
- English only (matching the site). Footer: "You're receiving this because you have an account at
  bekaa3d.com." + link to `/privacy`.
- Token emails also show the raw link as text under the button (some clients strip buttons), and
  state the expiry.

---

## 4. Tests

Unit (no network; `httpx.MockTransport` — no new test dependency):
1. `test_resend_provider.py` — correct URL/headers/JSON (from with name, reply_to, text, html,
   Idempotency-Key); 200 → returns; 429/500/timeout/connect error → `EmailSendError`;
   422 → `PermanentEmailError`; 401 → retryable; error text contains no key, no token, no body.
2. `test_rendering.py` — **parametrised over every template constant found in the code** (a test
   that greps/imports all `*_TEMPLATE` names + the two identity names and fails if any lacks a
   renderer, so a future template can't silently fail in production); each renders non-empty
   subject/text/html; links start with `FRONTEND_BASE_URL`; HTML-escaping of a `<script>` product name;
   verification/reset link appears verbatim with the `#token=` fragment.
3. `test_email_factory.py` — console / resend / unknown; resend without key → raises; production +
   console → raises unless `EMAIL_ALLOW_CONSOLE_IN_PRODUCTION=true`.
4. `test_console_provider` (existing behaviour) — still logs keys only, never the URL.

Integration (existing outbox tests + 2 new):
5. Provider raising `EmailSendError` → row stays `pending`, `attempt_count` 1, `send_after` pushed,
   **not** sent, payload still intact.
6. Provider raising `PermanentEmailError` → row `failed`, payload redacted, no further attempts.

### Real test send from your laptop (before the domain is verified)

1. Create a Resend account with **your own** email; create an API key (Sending access).
2. In your local `.env`: `EMAIL_PROVIDER=resend`, `EMAIL_PROVIDER_KEY=re_...`,
   `EMAIL_FROM=onboarding@resend.dev`, `FRONTEND_BASE_URL=http://localhost:3000`.
3. Run the stack, register a new account **with the same email as your Resend account**
   (Resend only delivers to that address until a domain is verified).
4. Within ~1 minute the worker sends it; check inbox and spam, click the link → `/verify-email` works.
5. Also try "Forgot password" for the same account. Then set `.env` back to console.

A tiny helper is included for this: `python -m app.cli send-test-email --to you@example.com`
(renders `verification_email` with a dummy, non-working link and sends it directly — no DB).

---

## 5. Production rollout

### 5.1 Resend + Cloudflare DNS

1. Resend → Domains → Add `bekaa3d.com` (region: pick the nearest, e.g. eu-west-1).
2. Resend shows the exact records. They look like this (**copy the real values from the dashboard;
   the DKIM key and the SES region are account-specific**). In Cloudflare DNS, every record below
   is **DNS only (grey cloud)** — TXT/MX can't be proxied anyway; just make sure nothing is orange.

| Type | Name (Cloudflare) | Content | Priority | Purpose |
| --- | --- | --- | --- | --- |
| TXT | `resend._domainkey` | `p=MIGfMA0...` (from Resend) | — | DKIM, `d=bekaa3d.com` |
| MX | `send` | `feedback-smtp.<region>.amazonses.com` | 10 | bounce/return-path for `send.bekaa3d.com` |
| TXT | `send` | `v=spf1 include:amazonses.com ~all` | — | SPF for the return-path domain |
| TXT | `_dmarc` | `v=DMARC1; p=none; adkim=r; aspf=r` | — | DMARC monitor mode (no `rua` yet) |

Notes:
- The SPF record lives on `send.bekaa3d.com` (the envelope sender), **not** the apex — the apex
  has no SPF today and we don't need one for Resend. With relaxed alignment `send.bekaa3d.com`
  aligns with `bekaa3d.com`, and DKIM aligns independently.
- If an apex SPF ever gets added (e.g. for Google Workspace later), there must be exactly one
  `v=spf1` TXT per name.
- `p=none` now; after ~2 weeks of clean aggregate reports, move to `p=quarantine`.
- No `rua` yet (see Approved decisions); add it once `dmarc@bekaa3d.com` forwards to the Gmail.
- No MX on the apex → bekaa3d.com cannot *receive* mail; that's fine because reply-to is the Gmail.

3. Click **Verify** in Resend; wait until all records show *Verified* (minutes to an hour).
   Check from your machine: `nslookup -type=TXT resend._domainkey.bekaa3d.com`,
   `nslookup -type=TXT _dmarc.bekaa3d.com`, `nslookup -type=MX send.bekaa3d.com`.
4. In Resend → Domain settings: **disable click and open tracking**.
5. Create a production API key: *Sending access*, domain `bekaa3d.com` only. Store it only in
   `.env.production` on the server (and your password manager).

### 5.2 `.env.production` (server)

```
EMAIL_PROVIDER=resend
EMAIL_PROVIDER_KEY=re_xxxxxxxxxxxxxxxxx
EMAIL_FROM=orders@bekaa3d.com
EMAIL_FROM_NAME=Bekaa3D
EMAIL_REPLY_TO=bekaa3d.store@gmail.com
```
`.env.production.example` gets the same keys (with empty values) in this slice.

### 5.3 Deploy order

1. PR `feature/VS-021-production-email` → `main`; CI green; merge.
2. Locally: `git switch deploy/production && git pull --ff-only && git merge --no-ff main`
   (merge commit) → `git push origin deploy/production`.
3. **On the server, edit `.env.production` first** (5.2) — the new code with the old
   `EMAIL_PROVIDER=console` would refuse to boot in production because of §7, and `update.sh`
   would then fail the health check (no outage: old containers keep serving until the swap, but
   don't rely on that — edit first).
4. On the server: `deploy/update.sh`. No migration in this slice (alembic is a no-op).
5. Watch: `dc logs -f worker` — startup OK, no `email_provider` error.

### 5.4 Verify PASS

1. On the site, log in as the existing unverified account → **Request a new link**. The old
   verification email was "sent" by console and its payload redacted — it cannot be recovered;
   requesting a new link is the right path.
2. Within ~1 min: `dc logs worker | grep email_sent` → one line, no error.
3. In Gmail: open the message → ⋮ → **Show original**. Expect:
   `SPF: PASS`, `DKIM: 'PASS' with domain bekaa3d.com`, `DMARC: 'PASS'`. Not in spam.
4. Optionally send one to https://www.mail-tester.com (via the CLI `send-test-email`) — aim ≥ 9/10.
5. Click the link → account verified → place a small test order → the order email arrives.
6. Resend dashboard → Emails: status *Delivered*.

### 5.5 Rollback

`deploy/rollback.sh <prev>` restores the previous image; set `EMAIL_PROVIDER=console` +
`EMAIL_ALLOW_CONSOLE_IN_PRODUCTION=true` only if you knowingly accept dropped mail. Pending
outbox rows are not lost by a rollback — they retry when a real provider is back (up to 5 attempts).

---

## 7. Should production refuse `console`? — **Yes (recommended)**

Today console in production silently marks every email *sent* — exactly the failure we're fixing.
Proposal: in `get_email_provider`, if `settings.is_production and provider == "console"` and not
`EMAIL_ALLOW_CONSOLE_IN_PRODUCTION`, raise. Called at startup in **both** the worker (already) and
**the worker only** (decision 4: the API logs and reports it on `/health/ready` instead). The escape hatch exists for a deliberate browse-only emergency and is visible in the env
file. Also log a startup warning whenever console is active with the override.

---

## 8. Admin bootstrap CLI

`python -m app.cli create-admin --email someone@example.com`

New module `src/app/cli.py` (argparse — no new dependency; subcommands `create-admin` and
`send-test-email`). Logic in an application command
`identity/application/commands/promote_to_admin.py` so it's testable without the CLI.

Behaviour, in one transaction (`SELECT ... FOR UPDATE` via `get_by_email_for_update`):
1. Look up the user by email (normalised like registration does). Not found → exit 2,
   `error: no user with that email; register on the site first`.
2. Refuse unless `user.can_authenticate` (active, not anonymised, not deleted) → exit 2.
3. Refuse unless `user.is_verified` → exit 2, `error: email not verified; verify it first`.
4. Already admin → print `already an admin, nothing changed`, exit 0, **no** audit row, no epoch bump.
5. Otherwise: `role = ADMIN`, `invalidate_credentials(now)` (bumps `auth_epoch`, so any existing
   customer session must log in again and gets a token with the admin role), then
   `SqlAuditWriter.record(actor_user_id=None, action="user.promoted_to_admin",
   entity_type="user", entity_id=user.id, before_data={"role": "customer"},
   after_data={"role": "admin", "actor": "system:cli"})`. Commit.
6. Print `promoted <email> (id <uuid>) to admin; existing sessions revoked`. Exit 0.

On the server:
```
dc run --rm -e PYTHONPATH=/app/src api python -m app.cli create-admin --email you@example.com
```
(`dc` as defined in `deploy/update.sh`; the api image has no `PYTHONPATH`, the worker sets it in
compose.) No secret on the command line. The new admin then logs in and is taken through the
existing admin-MFA enrolment (`admin_mfa_gate`).

Check during implementation: whether `audit_logs` has an `actor_type`-like column or an existing
convention for system actions (e.g. the payment-alert writer uses `actor_user_id=None`); follow it.
Also confirm the admin audit-log page renders a `null` actor as "system".

Tests (integration, real DB like the existing identity tests):
- verified customer → admin, epoch +1, one audit row with the expected action/actor/before/after;
- unknown email, unverified, deactivated, anonymised → refused, nothing changed, no audit row;
- already admin → no-op, no audit row;
- CLI wrapper: exit codes and output for success and one refusal (calls `main(argv)` directly).

---

## 9. Estimate

| Work | Time |
| --- | --- |
| Provider + errors + factory + config + outbox tweak + API boot check | 2 h |
| Renderer + 15 templates (text + HTML) | 2.5 h |
| Unit + integration tests | 2 h |
| Admin CLI + tests | 1.5 h |
| Docs (`.env.production.example`, notification-contract "Email rendering", deploy plan note) | 0.5 h |
| Resend account, DNS, verification, deploy, PASS checks | 1 h (+ DNS propagation wait) |
| **Total** | **~9–10 h** — fits one day |

### Minimal version if time is short (~4 h)

Ship in this order; each step is deployable:
1. Resend provider + factory + config + error handling + tests (§2.3, §4 items 1, 3, 5).
2. Real templates for **`verification_email` and `password_reset_email`** and the 5 order/payment
   customer emails (#3–#6, #9). Every other template gets a **generic fallback**: subject
   "Update on your Bekaa3D account", one sentence plus a link to `/account` (or `/admin` for the admin
   alert) — still delivered, still escaped, no payload values beyond the order/offer number.
3. Production console refusal (§7).
4. DNS + deploy + verify (§5).
5. Then, next day: the remaining dedicated templates and the admin CLI. Until the CLI lands,
   don't create admins by hand-written SQL on production if it can wait a day.

---

## 10. Out of scope

- Inbound email / MX on the apex; bounce & complaint webhooks (Resend → suppress list) — follow-up
  slice; for now bounces show in the Resend dashboard and failed rows in `email_outbox`.
- Requeueing `FAILED` outbox rows (no path exists; unchanged).
- Localisation of emails.
- Recovering mail "sent" by console before this slice (impossible — payloads were redacted).

## 11. Open questions for you (answered: see Approved decisions)

1. The store Gmail address for `EMAIL_REPLY_TO` and DMARC `rua` (or no `rua`)?
2. `no-reply@bekaa3d.com` as the sender, or something like `orders@bekaa3d.com`?
3. Admin alert link target: `/admin/payments` or the order page?
4. OK to make the API (not only the worker) refuse to boot on a bad email config?
