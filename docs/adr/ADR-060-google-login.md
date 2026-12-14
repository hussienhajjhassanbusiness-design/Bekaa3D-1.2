# ADR-060: "Continue with Google": a server-side OAuth 2.0 flow, accounts that may have no password, administrators excluded

**Status:** Accepted (2026-12-14).
**Date:** 2026-12-14
**Source basis:** Owner request and approved plan [VS-051](../plans/VS-051-google-login-plan.md). The SRS requires email and password at registration (BR-120, §14.1) and an email-verification step; this ADR adds a second way in and amends those rules for it.

## Context

Customers asked to sign in with a Google account. Registration costs a captcha and a verification email, and the email quota (ADR-058) is small. A Google sign-in proves the mailbox without either. It also puts a second credential on every account, which must not weaken the administrator boundary (password plus TOTP, SEC-04) or open an account-takeover route through an address someone pre-registered.

## Decision

1. **A server-side authorization-code flow with PKCE (S256), `state` and `nonce`.** `GET /auth/google/start` redirects to Google; `GET /auth/google/callback` finishes it. The browser never sees the client secret, the code exchange or the ID token. The only scope is `openid email` (owner decision); the Google access token is discarded and no refresh token is requested.
2. **One short-lived cookie carries the flow.** `g_oauth` holds the state, nonce, PKCE verifier, purpose and the validated return path, as a JWT signed with a key *derived* from `JWT_SIGNING_KEY` (HMAC-SHA256 with a fixed label), so no new secret is needed. `HttpOnly`, `Secure` outside development, `Path=/api/v1/auth/google`, 10 minutes, **`SameSite=Lax`** (Google's redirect back is a cross-site navigation, so `Strict` would drop the cookie). Each state is accepted once, through a Redis marker; Redis down means the sign-in is refused.
3. **ID token checks**: RS256 only, signature against Google's JWKS (cached up to an hour, one rate-limited refetch on an unknown `kid`), `iss` either `accounts.google.com` or `https://accounts.google.com`, `aud` our client id, `azp` if present, `exp`, `iat` not in the future and not older than 10 minutes, `nonce`, a `sub` of 1-255 characters, and `email_verified` true for any `sub` we have not seen. Endpoints are pinned constants; there is no discovery fetch.
4. **No new library.** `httpx` and `PyJWT`, already pinned, behind a port (`integrations/google/`). Authlib was rejected: it brings its own JOSE stack and a session-cookie system, and hides the steps this decision wants explicit and testable.
5. **Off by default.** `GOOGLE_OAUTH_ENABLED` (false), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`; Google is on only when the flag is true and both credentials are set. Off means the three Google routes answer the same 404 as an unknown path and `GET /auth/providers` says `{"google": false}`; a half-configured setup is logged at boot and never stops the API. The frontend reads the flag at runtime, so no rebuild is needed.
6. **Data.** `users.password_hash` becomes nullable (mypy `strict` then flags every consumer). `oauth_identities(user_id, provider, subject, email_at_link, created_at, last_login_at)` links a Google `sub` to a user, with `UNIQUE (provider, subject)` and `UNIQUE (user_id, provider)`: one Google account per user and one user per Google account, and no "disconnect" in V1 (owner decision). The migration's downgrade gives Google-only accounts an unusable Argon2 hash before restoring `NOT NULL`.
7. **Account rules**, in one transaction under the `users`-then-`sessions` lock order, the unique indexes settling every race:
   - a known `sub` signs its user in (the email Google now reports is ignored);
   - a new `sub` needs a Google-verified email;
   - no account for the email -> a **verified customer with no password**, no captcha, no email;
   - **administrators never use Google**, checked on every sign-in; promotion to administrator refuses a passwordless account and deletes any Google link;
   - deactivated, anonymised or deleted accounts stay blocked;
   - an account already linked to a *different* Google account is refused;
   - a verified account is **linked** and its owner is emailed (`google_account_linked`);
   - an **unverified** account (the pre-registration takeover) is verified, loses its password, has `auth_epoch` advanced and every session revoked, and has its verification and reset tokens burned, then is linked. Unverified accounts own no cart, wishlist, address, order or review, so there is nothing planted to inherit.
8. **Deleting an account with no password re-confirms with Google** (owner decision). `GET /auth/google/reauth` runs the same flow with `purpose=reauth` and `prompt=login`; on return the API records a 5-minute proof for that user in Redis, and `DELETE /me` (no `current_password`) accepts it once. A different Google account, or no proof, is `403 REAUTH_REQUIRED`. "Forgot password" also still works and is how such an account adds a password.
9. **Passwordless login** runs the dummy Argon2 verify and answers the same `401 INVALID_CREDENTIALS`, so the response never says an address is Google-only; the message for every wrong password now ends "If you signed up with Google, use Continue with Google."
10. **No CSP change.** The button is a link, the code exchange is server-side, and no Google script or frame is loaded. A test pins the policy free of Google origins.
11. **Abuse limits** per IP: 30 an hour on start and on callback, 10 an hour on *new accounts created here* (they skip the captcha), 120 an hour on `/auth/providers`. A refused navigation is a redirect (`google_rate_limited`), not a JSON 429.
12. **Refusals** reuse the existing failed-login audit (ADR-050, `user.login_failed`, reason `google_<why>`); successes write `user.registered_via_google`, `user.google_linked`, `user.google_logged_in` and `user.google_reauthenticated`. The callback's query string (code, state) is dropped from the access log and the sign-in material is redacted from structured logs.
13. **Data rights.** The export lists the sign-in methods (and the Google `sub` and address the user's own link holds); erasure deletes the link. The privacy text names Google, what it receives and the sign-in cookie.

## Consequences

+ Sign-up with no captcha, no verification email and no password, behind a flag that leaves production unchanged.
+ A pre-registered address cannot be used to take over a Google user's account.
+ Administrators keep one way in, with its second factor.
- An account's mailbox, or an address reassigned to someone else (a lapsed company domain), is as strong as before: it already opened "forgot password". The `UNIQUE (user_id, provider)` rule and the link notice limit the damage; the first link of a verified account cannot be refused on that ground.
- `Login` and `CompleteMfaLogin` still mint sessions themselves; a third copy lives in `session_issuer.py`. Folding them together is a follow-up.
- `GET` endpoints change state here (state, PKCE and a single-use cookie replace a CSRF token). This is specific to the OAuth redirect; do not copy the pattern to other routes.
- Rolling the code back after Google-only users exist needs the migration downgrade first, or the old login meets a `NULL` hash. Switching the flag off needs no rollback.
- Gmail dot and plus aliases are not normalised: an address is matched as Google reports it.

## Governance

- Do not rewrite accepted ADR history. A changed decision gets a new ADR that supersedes the old one.
- If a requirement changes, update the requirements/design first when applicable, then record the architecture consequence.
- Do not create ADRs for reversible implementation details.
