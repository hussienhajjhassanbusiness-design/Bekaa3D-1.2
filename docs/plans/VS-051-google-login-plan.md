# VS-051 — "Continue with Google" login

Status: **APPROVED and implemented** on `feature/google-login` (pull request #93). The "Approved decisions"
section below supersedes anything further down that differs; the rest is kept as the reasoning.
Branch: `feature/google-login` (from `origin/main` at `1394dc9`).
Depends on: VS-002 (registration), VS-003 (sessions), VS-004 (password reset), VS-005 (admin MFA),
VS-044 (data export), VS-045 (account deletion).
Format follows `docs/vertical-slice-plan.md`: one slice, every layer, mergeable on its own. When approved,
the implementation adds a VS-051 row and section to that file and a new ADR (ADR-060).

---

## Approved decisions (these override the text below where they differ)

Owner decisions of 2026-12-14:

1. **Library:** existing `httpx` + `PyJWT`, no Authlib. ID tokens are checked against Google's JWKS (cached, one
   rate-limited refetch on an unknown `kid`); `iss` is accepted as `accounts.google.com` or
   `https://accounts.google.com`; `aud`, `exp`, `nonce` and `email_verified` are checked.
2. **Deleting a Google-only account re-confirms with Google** (the same flow with a `reauth` purpose in the
   state), **not** "forgot password" (this replaces section 5.2's recommendation). `GET /auth/google/reauth`
   starts it (`prompt=login`); a successful return records a 5-minute proof in Redis; `DELETE /me` then
   needs no password. No proof, or a different Google account: `403 REAUTH_REQUIRED`.
3. **Yes** to the "a Google account was connected" email when Google is linked to an existing account
   (`google_account_linked`, a normal-priority email).
4. **Scope `openid email` only** (not `profile`).
5. One Google account per user, no disconnect button in V1.
6. A **separate dev Google client** with a localhost redirect.

Deviations while building, none of which change a decision:
- The dev redirect URI is `BASE_URL + /api/v1/auth/google/callback`, i.e.
  `http://localhost:8000/api/v1/auth/google/callback` by default (cookies are not scoped by port, so the
  session is also sent to the frontend on `localhost:3000`), not the `localhost:3000` guess in section 8.
- Section 8 step 5: tick only `openid` and `.../auth/userinfo.email`.
- Refused sign-ins are audited through the existing failed-login record (`user.login_failed`, reason
  `google_<why>`, ADR-050) rather than a new `user.google_login_refused` action; the erasure audit does not
  gain an `identities_deleted` count.
- `ErasureCounts` and the `DeleteAccount` audit payload are untouched (the link is deleted inside the
  erasure adapter), so the existing deletion tests keep their exact expectations.
- The create-admin audit row gains `google_links_removed` only when a link was actually removed.

---

## 0. Decisions needed from the owner (short list, details below)

| # | Question | Recommendation |
| --- | --- | --- |
| D1 | Library: hand-wire the flow on `httpx` + `PyJWT` (both already installed), or add Authlib? | **No new library** (§1.4). |
| D2 | A Google-only customer has no password, so how do they delete their account? | **Set a password first** through the existing "forgot password" link (§5.2). Alternative: re-confirm with Google (more code). |
| D3 | When Google is linked to an *already existing* account, send that account a "a Google account was connected" email? | **Yes.** One email per link event, which is rare, so it is cheap against the ADR-058 quota. |
| D4 | Ask Google for `profile` as well as `openid email`? | **Drop `profile`.** We would not store the name or photo, so asking for it only makes the consent screen scarier. Say so and I will use `openid email`. |
| D5 | One Google account per Bekaa3D account (and the reverse)? | **Yes** for V1 (§3.1 unique constraints). No "disconnect Google" button in V1. |
| D6 | Use a separate Google OAuth client for local development? | **Yes** (§8). The production client then never has a `localhost` redirect. |

Everything else in this plan is decided by your brief and the rules in §4.

---

## 1. Flow

### 1.1 What the code does today (findings that shape the design)

| Area | Today | Where |
| --- | --- | --- |
| Password column | `users.password_hash TEXT NOT NULL`, `User.password_hash: str` | `identity/infrastructure/models.py`, `domain/entities.py` |
| Login | Looks up by email, always runs Argon2 (dummy hash for unknown email), re-checks the hash under the row lock, then `AdminMfaGate`, then mints a session row and 3 cookies | `application/commands/login.py`, `api/auth.py` |
| Session cookies | `access_token` (15 min, path `/`), `refresh_token` (30 d, path `/api/v1/auth`), `csrf_token`; all `SameSite=Lax`, `Secure` outside development | `api/cookies.py` |
| Unverified accounts | May log in and browse; **cannot** write (cart, wishlist, addresses, orders, reviews need `current_verified_user`). `purge_unverified_accounts` removes them after the retention period | `identity/api/dependencies.py`, `jobs/purge_unverified.py` |
| Credential revocation | `User.invalidate_credentials()` bumps `auth_epoch`; `SessionStore.revoke_all_for_user()` revokes sessions (ADR-018) | `entities.py`, password reset |
| Admin boundary | Admin + confirmed TOTP; `AdminMfaGate.challenge_required` | `application/services/admin_mfa_gate.py` |
| Places that read `password_hash` | `login`, `delete_account`, `mfa_setup`, `mfa_regenerate_recovery_codes`, `confirm_password_reset` (writes), `register_user` (writes), repository mapping | grep of `src/` |
| Account deletion | Needs the password; anonymises the row; `account_erasure` wipes related data | `commands/delete_account.py`, `infrastructure/account_erasure.py` |
| Rate limiting | Fixed-window Redis limiter per IP (`core/rate_limit.py`), e.g. login 20/h, register 5/h | `api/auth.py` |
| CSP | Production-only header; `connect-src 'self'`, `form-action 'self'`, `frame-src` Turnstile + video players | `frontend/src/lib/config/securityHeaders.ts` |
| Proxy | Caddy sends all `/api/*` to the API on the **same origin** as the site; the query string is already stripped from Caddy's access log | `deploy/Caddyfile` |
| Env | `api` and `worker` get `.env.production` as `env_file`, so a new variable needs no compose change | `docker-compose.prod.yml` |
| Audit actions | Free-form strings (`user.logged_in`, `user.registered`, ...), no enum to extend | `SqlAuditWriter` |

### 1.2 Sequence (OAuth 2.0 authorization code + PKCE, server-side, "confidential client")

The browser never sees the client secret, the authorization code exchange, or the ID token. Everything
after the redirect happens in the API.

```
Browser                       Bekaa3D API                          Google
  | click "Continue with Google"  |                                  |
  |  <a href=/api/v1/auth/google/start?returnTo=/shop>               |
  |------------------------------>| 1. 404 if disabled               |
  |                               | 2. rate limit                    |
  |                               | 3. make state, nonce, PKCE       |
  |                               |    verifier; sign into cookie    |
  |<-- 302 Google + Set-Cookie g_oauth ----------------------------->|
  |  (user picks account, consents)                                  |
  |<------------------- 302 /api/v1/auth/google/callback?code&state -|
  |------------------------------>| 4. read g_oauth cookie, check    |
  |                               |    state, consume once           |
  |                               | 5. POST token endpoint (code +   |
  |                               |    code_verifier + secret) ----->|
  |                               |<-------- id_token ---------------|
  |                               | 6. verify ID token (§1.3)        |
  |                               | 7. account rules (§4)            |
  |                               | 8. mint session like Login       |
  |<-- 302 {FRONTEND_BASE_URL}{returnTo} + session cookies, clear g_oauth
```

Rules for the two endpoints:

- Both are `GET`, because both are browser navigations. They are the only state-changing `GET`s in the API,
  which is acceptable because **state + PKCE + a single-use cookie** replace the CSRF token. The session
  cookies are set on a **redirect response**, so they behave exactly as the login cookies do.
- Both answer with redirects, never JSON, and every failure redirects to `/login?error=<code>` (§6).
  Nothing Google sends back is ever echoed into a page or a URL.
- Both send `Cache-Control: no-store` so no CDN or browser caches a redirect carrying `Set-Cookie`.
- The `redirect_uri` is built from `BASE_URL` (already `https://${SITE_DOMAIN}` in production):
  `{BASE_URL}/api/v1/auth/google/callback`. It is never taken from the request.
- Google is asked for: `response_type=code`, `scope=openid email` (D4; the brief says `openid email profile`),
  `state`, `nonce`, `code_challenge` (S256), `code_challenge_method=S256`, `prompt=select_account`.
  No `access_type=offline`: we never want a refresh token or any later access to the Google account.
  The Google *access token* returned by the token endpoint is discarded without being stored or used.

### 1.3 The short-lived cookie and what is checked

**Cookie `g_oauth`** (set on `/start`, deleted on every `/callback` outcome):

- Contents: `state`, `nonce`, PKCE `code_verifier`, the validated `return_to`, `iat`, `exp` (10 minutes).
- Integrity: a signed JWT (HS256), signed with a key **derived** from the existing `JWT_SIGNING_KEY` by
  HMAC-SHA256 with the label `google-oauth-state-v1`, so the cookie key is distinct from the session-token
  key and no new env var is needed. The cookie is `HttpOnly`, `Secure` (non-dev), `Path=/api/v1/auth/google`,
  `Max-Age=600`.
- **`SameSite=Lax`, deliberately not `Strict`.** The callback is a cross-site top-level `GET` from
  `accounts.google.com`; a `Strict` cookie would not be sent and every login would fail.
- Single use: on `/callback` the API does `SET NX ratelimit-style key google_oauth_used:<sha256(state)>`
  (TTL 10 min) in Redis; a second use of the same state is refused. This stops a replayed callback URL.
  (If Redis is down the callback fails closed with `google_unavailable`; it never skips the check.)

**Callback checks, in this order, failing at the first problem:**

1. Google sent `error=...` (e.g. `access_denied`) -> `google_cancelled` / `google_failed`.
2. Cookie present, signature valid, not expired; `state` equals the query `state` (`secrets.compare_digest`).
3. Redis single-use marker set successfully.
4. Token exchange (httpx, 5 s timeout, no retry, `client_secret` in the POST body, `code_verifier` sent).
5. **ID token verification** (PyJWT does 1-5 and the first part of 6; the rest is ours):
   1. `alg` must be `RS256` (an allow-list of exactly one; `none` and `HS*` are refused).
   2. Signature against Google's JWKS (`https://www.googleapis.com/oauth2/v3/certs`), key picked by `kid`.
      The key set is cached in process for 1 hour (or as long as Google's `Cache-Control` says, whichever is
      shorter); an unknown `kid` triggers **one** refetch (at most once a minute), then fails.
   3. `iss` is `https://accounts.google.com` or `accounts.google.com`.
   4. `aud` equals our `GOOGLE_CLIENT_ID`; if `azp` is present it must equal it too.
   5. `exp` in the future, `iat` not in the future and not older than 10 minutes (60 s clock leeway).
   6. `nonce` equals the cookie's nonce (`compare_digest`). A token with no `nonce` is refused.
   7. `sub` present, 1-255 characters.
   8. `email` present and `email_verified` is `true` (Google has sent it as the boolean or the string
      `"true"`; both accepted, anything else refused). A *known* `sub` (§4 rule 1) skips the email checks,
      because the person is identified by `sub`, not by an address that may have changed.
6. Only now does the account logic of §4 run.

Endpoints are pinned as constants in the adapter (`accounts.google.com/o/oauth2/v2/auth`,
`oauth2.googleapis.com/token`, the JWKS URL above). We do not fetch the discovery document, so there is
nothing to poison and one fewer network call.

### 1.4 Library choice (D1)

**Recommended: no new dependency.** Use `httpx` for the token call and the JWKS fetch, and `PyJWT` (with
`cryptography`) for RS256 signature and claim checks. Both are already in `pyproject.toml` and hash-pinned in
`requirements.txt`, so the supply chain does not grow, `uv pip compile` does not change, and the Docker image
is unchanged. The new code is a small adapter (`integrations/google/`, about 150 lines) behind a port, the
same shape as `integrations/captcha/`, so tests swap in a fake with no network.

Why not the alternatives:

- **Authlib** is well maintained and does all of this, but it pulls in its own JOSE stack, its Starlette
  integration expects Starlette's `SessionMiddleware` (a second cookie system we would have to add and
  secure), and it hides exactly the steps (state, nonce, PKCE storage) that the brief wants explicit and
  testable. Reasonable fallback if you prefer a third-party flow: say so and I will switch.
- **google-auth** is the official Google library but is synchronous and brings `requests`; it only verifies
  tokens and does not run the flow.

---

## 2. Feature flag

New settings in `core/config.py` (all optional, all default to "off"):

| Env var | Settings field | Default |
| --- | --- | --- |
| `GOOGLE_OAUTH_ENABLED` | `google_oauth_enabled: bool` | `false` |
| `GOOGLE_CLIENT_ID` | `google_client_id: str` | `""` |
| `GOOGLE_CLIENT_SECRET` | `google_client_secret: SecretStr` | `SecretStr("")` |

Behaviour:

- A helper `google_login_available()` is true only when the flag is `true` **and** both credentials are
  non-empty. Every Google code path asks it.
- **Off** -> `GET /auth/google/start` and `/callback` return `404` (the standard problem response, same as an
  unknown route), the providers endpoint says `{"google": false}`, and the frontend hides the button.
- **Enabled but a credential is missing** -> treated as off, plus one `google_oauth_misconfigured` log line at
  API start (reason only, never a secret). The API never refuses to boot over this, the same stance VS-021
  took for email (decision 4 there).
- **Production keeps working with none of the three set**: the defaults are off, `.env.production` is not
  edited by this slice except for commented-out example lines in `.env.production.example`, and
  `docker-compose.prod.yml` already passes the whole env file. The worker never reads these.
- New public endpoint `GET /api/v1/auth/providers` -> `{"google": true|false}`. The frontend reads the flag
  at runtime from it, so **no `NEXT_PUBLIC_*` build variable and no frontend rebuild** is needed to turn the
  feature on or off. It returns no secrets, only a boolean, and is rate limited.

Turning it on later is: deploy the code (flag still off), then add the three variables to
`.env.production` and restart `api` (§8, step 9).

---

## 3. Data

### 3.1 New table `oauth_identities`

A generic name so a second provider later needs a new `provider` value, not a new table; V1 allows only
`google`.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | `uuid` PK, `gen_random_uuid()` | |
| `user_id` | `uuid` NOT NULL, FK `users(id)` `ON DELETE CASCADE` | cascade only for the never-verified purge, the same stance as `addresses` |
| `provider` | `text` NOT NULL | `CHECK (provider IN ('google'))` |
| `subject` | `text` NOT NULL | Google's `sub`; `CHECK (char_length(subject) BETWEEN 1 AND 255)` |
| `email_at_link` | `citext` NOT NULL | the verified Google email when linked (support/diagnostics); erased with the user |
| `created_at` | `timestamptz` NOT NULL default `now()` | |
| `last_login_at` | `timestamptz` NULL | updated on each Google login |

Constraints and indexes:

- `UNIQUE (provider, subject)` -> a Google account can belong to one Bekaa3D user only; this is also what
  settles two simultaneous first logins.
- `UNIQUE (user_id, provider)` -> a Bekaa3D user has at most one Google account (D5). This is the defence
  against "the email was reassigned to a different Google account" (§4 rule 3).
- No separate index on `user_id` is needed (the unique constraint serves lookups).

### 3.2 `users.password_hash` becomes nullable

Chosen over the alternative of keeping `NOT NULL` and storing an unusable hash: with `NULL`, mypy `strict`
(already on in this repo) reports **every** place that uses the hash without handling "no password", instead
of relying on someone remembering to grep. `User.password_hash: str | None`, plus `has_password` property and
`User.remove_password(at)`.

### 3.3 Migration `<rev>_google_login` (revises the current head; re-checked at implementation)

`upgrade()`:
1. `ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL` (instant, no rewrite).
2. `CREATE TABLE oauth_identities ...` with the constraints above.

`downgrade()` (must work, and is covered by `test_migration_reversibility` plus a dedicated test):
1. `DROP TABLE oauth_identities` (this deletes the links: Google-only customers can still get back in with
   "forgot password", because their mailbox was verified by Google).
2. `UPDATE users SET password_hash = '<frozen unusable argon2id hash>' WHERE password_hash IS NULL`. The
   constant is generated once from a random 32-byte secret that is never stored (same idea as account
   anonymisation), so no password matches it. It is declared locally in the migration file, as migrations are
   frozen history.
3. `ALTER TABLE users ALTER COLUMN password_hash SET NOT NULL`.

Safe to run while the API is live: both upgrade steps are metadata-only. **Rollback caveat (§9, risk 4)**:
once Google-only users exist, rolling back the *code* without running the downgrade makes the old login
code meet a `NULL` hash.

### 3.4 Every code path that must handle "no password"

| Path | File | Required behaviour with `password_hash IS NULL` |
| --- | --- | --- |
| Login by password | `commands/login.py` (lines using `user.password_hash`, both the first read and the re-check under lock) | Run the dummy Argon2 verify (so timing matches an unknown email), record a throttle failure, raise `InvalidCredentialsError`. The re-check under lock must not call `compare_digest(None, ...)`: treat "became NULL" as invalid credentials. The error text gets one generic hint for **everyone**: "...If you signed up with Google, use Continue with Google." It never says which case it was. |
| Delete account | `commands/delete_account.py` | See §5.2 (needs a decision, D2). Must never call `verify_password` with `None`. |
| Admin MFA setup / recovery-code regeneration | `commands/mfa_setup.py`, `mfa_regenerate_recovery_codes.py` | `None` -> `InvalidCredentialsError`. Admins always have a password (§4 rule 4), so this is a guard, not a feature. |
| Create administrator (CLI) | `commands/promote_to_admin.py` | New outcome `NO_PASSWORD`: refuse to promote a passwordless account. If the account has a Google link, promotion also **deletes** the link. The existing epoch bump ends its sessions. |
| Confirm password reset | `commands/confirm_password_reset.py` | Works unchanged and is **the way a Google-only user adds a password**. The audit row gains `had_password: false` to tell "password added" from "password changed". |
| Request password reset | `commands/request_password_reset.py` | Works unchanged for passwordless accounts (same enumeration-safe 202). |
| Register | `commands/register_user.py` | Unchanged. A visitor registering with an email that is a Google-only account gets the same silent 202 as for any existing verified account (enumeration-safe). The "forgot password" route is how they add a password. |
| Anonymise | `entities.py` `User.anonymise` | Unchanged: still writes an unusable hash (`str`). |
| Domain, repository, ports | `entities.py`, `models.py`, `repositories.py` (`_user_to_domain`, `add`, `add_if_absent`, `save`), `ports.py` | Types become `str | None`. New repository methods: `add_verified_without_password`, `remove_password` via `save`. |
| Profile API | `api/schemas.py` `UserProfileRead` | Adds `has_password: bool` and `google_linked: bool` so the account page can show the right delete-account UI. Nothing derived from the hash is exposed. |
| Log redaction | `core/logging.py` `_SENSITIVE_KEYS` | Add `id_token`, `code`, `code_verifier`, `client_secret`, `state`, `nonce`, `g_oauth`. |
| Token claims, refresh, MFA login, admin users | `refresh_session`, `mfa_complete_login`, `admin_users`, `session_tokens` | **Checked: none of these use the password.** No change. |

---

## 4. Account rules

The whole decision runs in **one transaction** in a new `GoogleLogin` command, using the project's lock order
(`users` before `sessions`), `get_by_email_for_update`, and the unique indexes as the final arbiter under
concurrency (a lost race re-reads and takes the "existing account" branch, exactly as `RegisterUser` does).

In order:

1. **`sub` already linked** -> that user. Then the role and state checks below (7 and 8) still apply. Log in.
2. `email_verified` is not true (and `sub` unknown) -> refuse `google_unverified_email`. Nothing is created.
3. Look up the live account by the Google email (case-insensitive, same as everywhere):
   - **No account** -> create a **verified customer** (`email_verified_at = now`, `password_hash = NULL`),
     the link row, and a session. No captcha (the visitor already passed Google's checks), no verification
     email, no outbox row. Audit `user.registered_via_google`.
   - **Account exists and is an administrator** -> refuse `google_admin_not_allowed` (rule 7).
   - **Account exists but cannot authenticate** (deactivated, anonymised, deleted) -> refuse
     `google_account_disabled` (rule 8). No link is created.
   - **Account exists but is already linked to a *different* Google `sub`** -> refuse
     `google_other_account_linked`. Never silently re-point an account to a new Google identity.
   - **Existing VERIFIED account** -> create the link, update `last_login_at`, log in. The existing password
     (if any) is kept. Audit `user.google_linked`. If D3 is yes, queue the "Google connected" notice email.
   - **Existing UNVERIFIED account** (the pre-registration takeover case): in the same transaction
     1. mark the email verified,
     2. **remove its password** (`password_hash = NULL`),
     3. `invalidate_credentials` (epoch + 1) and **revoke all its sessions**,
     4. consume every outstanding verification and password-reset token,
     5. create the link and the new session.
     Audit `user.google_linked` with `{was_unverified: true, password_removed: true, sessions_revoked: n}`.
     Why this is safe: whoever pre-registered the address with a password does not control the mailbox, so
     they lose the password *and* every session they hold. Unverified accounts cannot own carts, wishlists,
     addresses, orders or reviews (all need `current_verified_user`), so there is no attacker-planted data to
     inherit; a test asserts this so a future change cannot quietly break the assumption.
4. **Administrators never use Google** (rule 7 below), even if an admin's email matches a Google account.
5. A first-time `sub` for an email whose account has *no* identity and *is* verified is linked, as above.
6. Concurrent first logins for one new address produce one account and one identity row (unique indexes).
7. **Admin check, applied on every Google login (not only at link time).** `role == admin` -> refuse with
   `google_admin_not_allowed`, create no link, mint no session, and **do not offer MFA** (MFA is for the
   password route only). The user is sent to `/login` with a plain message telling them to use their email,
   password and authenticator code. Promotion to admin also removes any Google link (§3.4), so an admin who
   used Google as a customer first cannot keep that door open.
8. **Disabled and deleted accounts stay blocked.** `can_authenticate` is checked after the user is found by
   `sub` *and* after it is found by email. An *anonymised* account (user-requested deletion) has no link
   row any more (§5.3) and an unusable email, so a later Google login with the same address correctly
   creates a **new** account, the same as registering again with a password does today.

Known limitation (documented, accepted): the email is matched exactly as Google reports it. A customer who
registered `a.b@gmail.com` and signs in with a Google account that reports `ab@gmail.com` is treated as a new
customer. We do not guess at Gmail dot/plus rules.

Session issuing: the new command mints the session through a **new small helper**
(`application/services/session_issuer.py`) that copies what `Login` does (session row, refresh and access
token, CSRF value, `user.logged_in`-style audit). `Login` and `CompleteMfaLogin` are **not touched** in this
slice, to keep the regression risk low; folding them onto the helper is a follow-up.

---

## 5. Changes to existing features

### 5.1 Forgot password / change password

- **Forgot password** keeps working and keeps its uniform 202. For a Google-only user it is how they add a
  password (the confirm step sets one and, as today, revokes every session and bumps the epoch). The
  `forgot-password` page text gains one sentence: "Signed up with Google? You can also just use Continue with
  Google, or set a password here."
- **Change password:** the app has no logged-in change-password endpoint today (only reset), so nothing to
  change. If one is added later it must accept a passwordless user setting a first password.
- Resetting a password does **not** unlink Google and does not need to: Google remains a valid way in.

### 5.2 Delete account (decision D2)

`DeleteAccount` proves identity with the password. A Google-only user has none. Options:

- **Recommended - set a password first.** With `has_password == false` the account page shows: "You signed up
  with Google, so you have no password yet. Set one to delete your account." with a link to
  `/forgot-password` (that page already has the captcha). The API refuses a passwordless delete with a new
  stable code `PASSWORD_REQUIRED` (`409`), and never calls `verify_password(None)`. Zero new OAuth code and
  the strong "knows a secret, not just holds a session" guarantee stays.
- Alternative - **re-confirm with Google**: a second start/callback pair with `purpose=delete` and
  `prompt=login`, stored in the same signed cookie, returning a short-lived "recently re-authenticated" proof.
  Nicer UX, roughly +25% of the slice, and one more path that can go wrong. Not recommended for V1.

### 5.3 Export and deletion data

- **Export** (`reporting/.../export_adapters.py`, `data_export.py`): the profile section gains
  `sign_in_methods`: `{ "password": bool, "google": {linked_at, last_login_at} | null }`. We include Google's
  `sub` and `email_at_link` because they are the user's personal data; **no** Google name or picture exists
  to export, because none is ever stored. The OpenAPI/contract snapshot and export schema tests are updated.
- **Delete account**: `account_erasure.erase` also deletes the user's `oauth_identities` rows (so Google's
  `sub` and the address copy do not outlive the account). The `user.anonymized` audit counts gain
  `identities_deleted`.

### 5.4 Privacy policy (`frontend/src/app/privacy/page.tsx`)

- "Account details" line becomes: "your email address and either a password (stored only as a one-way hash)
  or a link to your Google account (Google's identifier for you; never your Google password)."
- New third-party line: "Google, only if you choose Continue with Google: we receive your email address and
  whether Google has verified it. We do not read your contacts, files or anything else from your Google
  account, and we do not store your Google name or photo."
- New cookie line: "While you sign in with Google we set one short-lived security cookie (about 10 minutes)
  to protect the sign-in. It is deleted when you come back."
- The page test and any "last updated" text are updated with it.

### 5.5 Content-Security-Policy

**No CSP change is needed**, and that is a deliberate outcome, pinned by a test:

- The button is a plain link (top-level navigation), not a form and not a script. `form-action 'self'` and
  `connect-src 'self'` are not involved; CSP does not govern top-level navigations or their redirects when
  triggered by a link.
- The token exchange and JWKS fetch happen server-to-server, outside the browser.
- We do **not** load Google's Identity Services script or iframe. The button is our own markup with an inline
  SVG "G" logo (following Google's published sign-in button guidelines for colours, text and spacing).
- The test in `securityHeaders.test.ts` asserts the policy contains no `google.com`/`gstatic.com` origin, so a
  future change that widens it has to be deliberate. If we ever adopt Google's script or One Tap, `script-src`,
  `frame-src` and `connect-src` need `accounts.google.com`/`apis.google.com`, which is a separate decision.

### 5.6 Rate limiting

All use the existing `rate_limiter` (per IP, Redis fixed window):

| Limiter | Limit | Why |
| --- | --- | --- |
| `auth:google-start` | 30 / hour | blunt scripted redirect storms |
| `auth:google-callback` | 30 / hour | callback failures are cheap for us but still hit Google |
| `auth:google-register` | 10 / hour | **new accounts created with no captcha**: cap per IP so Google cannot be used to mass-create accounts |
| `auth:providers` | 120 / hour | public flag read |

A 429 on `start`/`callback` is also a redirect (`google_rate_limited`), because the user is mid-navigation.
The per-(email, IP) `LoginThrottle` is not involved: there is no password to guess.

### 5.7 Audit log events

New `audit_logs` actions (strings, no schema change). None contains a token, code, or Google name:

- `user.registered_via_google` (entity User)
- `user.google_linked` (`after_data`: `was_unverified`, `password_removed`, `sessions_revoked`)
- `user.google_logged_in` (entity Session, like `user.logged_in`; `after_data` has no email)
- `user.google_login_refused` (`after_data.reason` is one of `unverified_email`, `admin_not_allowed`,
  `account_disabled`, `other_account_linked`, `state_invalid`, `token_invalid`; `actor_user_id` set when the
  account is known)
- `user.password_reset` gains `had_password` in `after_data` (§3.4).

---

## 6. Frontend

New and changed UI (reuses `AuthShell`, `Alert`, `Button`):

- **`GoogleSignInButton`** (`components/auth/`): an `<a>` styled as the project's secondary button with the
  Google "G" SVG and the text **"Continue with Google"**. `href` is
  `/api/v1/auth/google/start?returnTo=<encoded>` where `returnTo` has already passed `resolveReturnTo`
  (the existing open-redirect guard). Full-page navigation on purpose.
- **`useAuthProviders`** (`lib/auth/`): react-query `GET /api/v1/auth/providers`. The button renders **only**
  when the answer is `{google: true}`; while loading, on any error, or when `false`, nothing is shown, so a
  broken or disabled backend never shows a dead button.
- **Login page** (`app/login/page.tsx`): the button above the email form with an "or" divider; the card
  description changes from "Sign in or create an account to continue." only if needed. A
  `?error=google_*` query is turned into an `Alert` and then removed from the URL
  (`router.replace`) so a refresh does not show it again. `returnTo` is preserved.
- **Register page** (`app/register/page.tsx`): same button, same `returnTo` handling, helper line "No
  password needed". No captcha is involved in the Google route.
- **Where they land:** the server redirects to `FRONTEND_BASE_URL + return_to`, where `return_to` was validated
  server-side (§9, risk 6) and stored in the signed cookie, then the page loads fresh and `AuthProvider` reads
  `/me` as it does after any reload. Default destination `/`.
- **Account page** (`AccountPrivacySection`): when `has_password == false`, the delete-account form is
  replaced by the "set a password first" explanation and link (§5.2).
- **Forgot-password page:** the one-sentence addition in §5.1.

Plain-words messages (the only text shown; never Google's own error text):

| Code in the URL | Message |
| --- | --- |
| `google_cancelled` | "Google sign-in was cancelled. You can try again or use your email and password." |
| `google_unverified_email` | "Google hasn't verified that email address, so we can't use it to sign you in. Verify it with Google, or use your email and password." |
| `google_admin_not_allowed` | "Administrator accounts can't use Google sign-in. Please log in with your email, password and authenticator code." |
| `google_account_disabled` | "Unable to sign in to this account." (the same words the password login uses) |
| `google_other_account_linked` | "This email is already connected to a different Google account. Sign in with that Google account, or use your email and password." |
| `google_expired` | "That sign-in took too long or was interrupted. Please try again." |
| `google_rate_limited` | "Too many attempts. Please try again later." |
| `google_unavailable` | "Google sign-in isn't available right now. Please try again later or use your email and password." |
| `google_failed` (anything else) | "We couldn't complete Google sign-in. Please try again, or use your email and password." |

---

## 7. Tests (all run by GitHub CI; nothing is run locally)

New files fall under the existing `unit`, `integration-identity`, `integration-rest` and
`concurrency-security-e2e-smoke` shards by directory; I will confirm against `ci.yml` while implementing so no
file lands in no shard. Google is replaced by a fake port (as `integrations/captcha/fake.py` does) that signs
ID tokens with a throwaway RSA key, so **no test touches the network**.

### Backend, unit
- `test_google_id_token.py`: valid token; bad signature; `alg=none`; `alg=HS256` signed with the public key;
  wrong `iss` (both accepted spellings pass); wrong `aud`; `azp` mismatch; expired; `iat` in the future and too
  old; missing or wrong `nonce`; missing `sub`; `email_verified` false / `"false"` / missing / `"true"`;
  unknown `kid` refetches once then fails.
- `test_google_oauth_state.py`: cookie sign and verify; tampered; expired; wrong key; PKCE S256 against the
  RFC 7636 Appendix B test vector; state comparison.
- `test_return_to.py`: accepts `/shop`; rejects `//evil.com`, `/\evil.com`, `https://evil.com`, `javascript:`,
  encoded slashes, CR/LF, over-long values.
- `test_user_passwordless.py`: `has_password`, `remove_password`, entity invariants.
- `test_google_config.py`: defaults off; enabled without credentials behaves as off.
- `test_log_redaction.py`: the new keys are redacted.

### Backend, integration (testcontainers Postgres + Redis, fake Google)
- Flag off: both endpoints 404 even with a valid-looking cookie; providers `false`; the app boots with no
  `GOOGLE_*` env at all.
- New user: verified customer, `password_hash IS NULL`, identity row, session cookies set, **no outbox row**,
  no captcha needed, audit rows; second login reuses the account.
- Existing verified account: linked, password kept, can still log in with the password, link audit written.
- Existing **unverified** account: password removed, old password login fails, old refresh token fails, old
  access token fails (epoch), old verification and reset tokens are dead, account verified, new session works.
- Admin: by email match, and by previously-linked `sub`: no session, no link, no MFA challenge, audit row,
  redirect code `google_admin_not_allowed`.
- Deactivated, anonymised and `deleted_at` accounts blocked; an anonymised account's address creates a new
  account.
- Different-`sub` conflict -> `google_other_account_linked`.
- Callback failures (state mismatch, no cookie, replayed callback, `error=access_denied`, token endpoint 5xx,
  bad ID token, unverified email): every one redirects to `/login?error=...`, sets **no** session cookie, and
  clears `g_oauth`.
- Passwordless behaviour: password login for a Google-only account gives the same 401 body as an unknown
  email and runs the dummy verify; delete account -> `409 PASSWORD_REQUIRED`; MFA setup guard; `promote_to_admin`
  -> `NO_PASSWORD`, and promotion removes an existing link; forgot-password then reset adds a password, after
  which password login **and** Google login both work and the reset ends the old sessions.
- Rate limits for the four limiters; redirect responses carry `Cache-Control: no-store`.
- Erasure removes `oauth_identities`; export contains `sign_in_methods`; contract/OpenAPI tests updated.
- Migration: reversibility test extended; a dedicated test inserts a `NULL`-password user, downgrades, checks
  `NOT NULL` is back, the unusable hash is in place, and that password login for that user fails.
- Pre-registration data: an unverified account owns no cart, wishlist, address, order or review.

### Backend, concurrency / security
- Two simultaneous callbacks for the same new email -> one user, one identity.
- Callback racing a password registration for the same email -> no 500, no duplicate account.
- Callback racing a password reset on the same account -> lock order holds, no deadlock.
- Open-redirect suite against the real endpoints; cookie flag checks (`HttpOnly`, `Secure`, `Path`, `SameSite=Lax`).

### Frontend (Vitest)
- `GoogleSignInButton`: correct and sanitised `href`; accessible name.
- `useAuthProviders`: true / false / error -> button shown / hidden / hidden.
- Login page: existing tests unchanged and green; button shown only when enabled; each `?error=google_*` code
  shows its message, then the param is removed; `returnTo` carried into the link.
- Register page: same.
- `AccountPrivacySection`: passwordless variant; `forgot-password` page sentence; privacy page text.
- `securityHeaders.test.ts`: CSP contains no Google origin (§5.5).

---

## 8. What YOU do in Google Cloud (simple steps)

Do these only after I tell you the code is deployed, except steps 1-8 which can be done any time. Never paste
the secret into chat, an issue, or git.

1. Open <https://console.cloud.google.com> and sign in with the Google account that should **own** the
   login (best a shared business account, not someone's personal one, so it survives a staff change).
2. Top bar -> project picker -> **New project** -> name it `Bekaa3D` -> **Create**, then make sure it is the
   selected project.
3. Menu -> **APIs & Services** -> **OAuth consent screen** (newer console: **Google Auth Platform**) ->
   **Get started**. App name `Bekaa3D`; user support email = a mailbox you read; Audience **External**; contact
   email; accept the policy; **Create**.
4. **Branding** (or "Edit app"): App home page `https://bekaa3d.com`, Privacy policy
   `https://bekaa3d.com/privacy`, Terms `https://bekaa3d.com/terms`, **Authorized domain** `bekaa3d.com`.
   Skip the logo for now (adding one can trigger a manual review). Google may ask you to prove you own
   `bekaa3d.com` in Google Search Console, using a DNS TXT record added in Cloudflare.
5. **Data Access** (or "Scopes") -> **Add or remove scopes** -> tick `openid`, `.../auth/userinfo.email`
   and (only if you keep it, D4) `.../auth/userinfo.profile` -> **Update** -> **Save**. These are Google's
   basic, non-sensitive scopes, so no Google security review is required.
6. **Audience** -> keep **Testing** while you try it and add your own Gmail under **Test users**. When it
   works, click **Publish app** -> **In production**. With only these basic scopes it goes live without a
   review; until then only listed test users can sign in.
7. **Clients** (or **Credentials** -> **Create credentials** -> **OAuth client ID**) -> Application type
   **Web application**, name `Bekaa3D website`:
   - **Authorized JavaScript origins:** leave empty (this flow runs on the server).
   - **Authorized redirect URIs:** add exactly `https://bekaa3d.com/api/v1/auth/google/callback`
     (https, apex domain, no trailing slash, nothing else; `www` redirects to the apex at Caddy so it is not
     needed).
   - **Create.**
8. Copy the **Client ID** and **Client secret** (or download the JSON) somewhere private. For local testing
   create a **second** client named `Bekaa3D dev` whose only redirect URI is
   `http://localhost:3000/api/v1/auth/google/callback` (to be confirmed against the dev proxy setup, D6), so
   production never lists `localhost`.
9. When I confirm the code is live: on the server add three lines to `.env.production`
   `GOOGLE_OAUTH_ENABLED=true`, `GOOGLE_CLIENT_ID=<id>`, `GOOGLE_CLIENT_SECRET=<secret>`, then restart the
   `api` container the way your normal update procedure does. Nothing else changes.
10. Test in a private window: `https://bekaa3d.com/login` -> **Continue with Google**. Also confirm an admin
    email is refused with the clear message.
11. To rotate the secret later: Clients -> your client -> **Add secret** -> put the new one in
    `.env.production` -> restart `api` -> delete the old secret in the console.

---

## 9. Files and risks

### 9.1 Files I expect to add

Backend
- `migrations/versions/<rev>_google_login.py`
- `src/app/integrations/google/{__init__,ports,client,id_token,factory,fake}.py`
- `src/app/identity/api/google_auth.py` (`/auth/google/start`, `/auth/google/callback`, `/auth/providers`)
- `src/app/identity/application/commands/google_login.py`
- `src/app/identity/application/services/{session_issuer,google_oauth_state}.py`
- `src/app/identity/domain/oauth_identity.py` (entity + `OAuthProvider` enum)
- `docs/adr/ADR-060-google-login.md`
- Tests: `tests/unit/identity/{test_google_id_token,test_google_oauth_state,test_return_to,test_user_passwordless,test_google_config}.py`,
  `tests/integration/identity/test_google_login_*.py` (about 8 files), `tests/integration/identity/test_passwordless_paths.py`,
  `tests/concurrency/test_google_login_races.py`, `tests/security/test_google_login_redirects.py`

Frontend
- `frontend/src/components/auth/GoogleSignInButton.tsx` (+ test)
- `frontend/src/lib/auth/useAuthProviders.ts` (+ test), `frontend/src/lib/auth/googleErrors.ts` (+ test)

### 9.2 Files I expect to change

Backend
- `src/app/core/config.py`, `src/app/core/logging.py`
- `src/app/identity/domain/{entities,exceptions,enums}.py`
- `src/app/identity/infrastructure/{models,repositories,account_erasure}.py`
- `src/app/identity/application/ports.py`
- `src/app/identity/application/commands/{login,delete_account,mfa_setup,mfa_regenerate_recovery_codes,promote_to_admin,confirm_password_reset}.py`
- `src/app/identity/api/{schemas,profile}.py`, `src/app/api/v1/auth.py` (include the new router)
- `src/app/reporting/infrastructure/export_adapters.py`, `src/app/reporting/application/data_export.py`
- `src/app/cli.py` (create-admin message for `NO_PASSWORD`)
- `.env.production.example` (commented example lines only)

Frontend
- `frontend/src/app/login/page.tsx`, `frontend/src/app/register/page.tsx`, `frontend/src/app/forgot-password/page.tsx`
- `frontend/src/app/privacy/page.tsx`
- `frontend/src/components/account/AccountPrivacySection.tsx`
- profile types/adapter that read `/me` (add `has_password`, `google_linked`)
- the existing tests for all of the above

Docs
- `docs/vertical-slice-plan.md` (VS-051 row and section), `docs/SRS.md` (registration/captcha rules), `docs/requirments/{api-endpoints,database-design}.md`,
  `docs/frontend-handoff/openapi.json`, `docs/manual-testing/01-identity.md`, `docs/adr/README.md`,
  `frontend/docs/setup/production-readiness.md`

**Not changed:** `docker-compose.prod.yml`, `deploy/Caddyfile`, `deploy/*.sh`, `requirements*.txt`,
`pyproject.toml` (with D1 as recommended), the frontend CSP, and `.env.production` on the server (until
step 9 of §8).

### 9.3 Risks

1. **`password_hash` becomes nullable.** Every consumer must handle `None`. Mitigation: mypy `strict` flags
   each use; §3.4 lists them; each has a test.
2. **Auto-linking trusts Google's `email_verified`.** That is what you asked for, and it is the standard
   model, but note two real edges: (a) a company or school address can be reassigned to a new person, who
   could then sign in as the old owner's Bekaa3D account; mitigated for the *second* Google account by the
   `UNIQUE (user_id, provider)` rule and by the D3 notice email, not for the *first* link; (b) any account
   whose mailbox is compromised is compromised here too, as it already is through "forgot password".
3. **Pre-registration takeover handling** must be exactly right (verify, remove password, bump epoch, revoke
   sessions, burn tokens, link, in one transaction). It is the most security-sensitive part and has its own
   test file.
4. **Rollback after launch.** Once Google-only users exist, an old image meeting `password_hash IS NULL` can
   fail on login for those users. Rollback is "run the migration downgrade, then the old image"; the
   downgrade gives them an unusable hash and "forgot password" gets them back in. Noted for the deploy
   runbook. Turning the flag off is always the fast safe step, and it needs no rollback.
5. **`SameSite=Lax` on `g_oauth` is mandatory.** `Strict` silently breaks every login. A test pins the flag.
6. **Open redirect through `returnTo`.** Validated twice: at `/start` before it goes into the signed cookie,
   and again by the frontend. The callback never reads `returnTo` from the query string.
7. **Authorization code in server logs.** The callback URL carries `code` and `state`. Caddy already strips
   query strings from its log. I will verify the API's request logging does the same and redact
   `code`/`state` if not. The code is single-use, short-lived, and unusable without the PKCE verifier, so
   the exposure is small even if it leaks.
8. **State-changing `GET`s.** Acceptable here (state + PKCE + single-use cookie + `Lax`), but it breaks the
   "GET never changes anything" habit; stated in the ADR so nobody copies the pattern elsewhere.
9. **Outbound network from the API container** to `oauth2.googleapis.com` and `www.googleapis.com` is needed.
   Resend already proves outbound HTTPS works; verify the same on first production test.
10. **Cloudflare in front.** Bot or WAF rules could challenge the callback navigation. Test once after
    launch; if challenged, add a skip rule for `/api/v1/auth/google/*`.
11. **No-captcha account creation** is the one new abuse surface. Mitigated by the 10 / hour / IP cap and
    because Google itself gates account creation; the `purge_unverified` job is irrelevant since these
    accounts are verified.
12. **Session code is duplicated** a third time (§4). Deliberate, to avoid touching `Login` and
    `CompleteMfaLogin`; tracked as a follow-up refactor.
13. **SRS wins over plans** (`docs/vertical-slice-plan.md` intro). The SRS currently requires captcha and
    email verification at registration and a password; the SRS and ADR-060 must be amended in the same pull
    request or the docs will contradict the code.
14. **Google branding rules.** The button must follow Google's sign-in button guidelines (logo, text, no
    recolouring) or Google can reject the consent-screen review if one is ever required.
15. **Gmail dot/plus addresses** are not normalised (§4, known limitation).

### 9.4 Out of scope for VS-051
"Disconnect Google" and "connect Google to my account from settings" screens; Google One Tap; any other
provider (the table allows it later); admin-user list showing the sign-in method; folding `Login` /
`CompleteMfaLogin` onto the session helper.

---

## 10. Done when

- With no `GOOGLE_*` variable set, production behaves exactly as today, the endpoints answer 404, no button
  shows, and CI is green.
- With the flag on and valid credentials, a new Google email gets a verified customer account with no
  captcha and no email; an existing verified account is linked and logged in; an existing unverified account
  is linked, verified, loses its password and all sessions; an admin email is refused with a clear message;
  disabled accounts stay blocked.
- The migration upgrades and downgrades cleanly (CI).
- Every `password_hash` consumer handles `None` (mypy strict clean, tests in §7).
- Privacy text, data export and account deletion reflect the new data.
