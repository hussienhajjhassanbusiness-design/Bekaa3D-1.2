// VS-051 (ADR-060) — "Continue with Google". Pure helpers, no React.
//
// The API never shows Google's own error text. Every failed round trip lands on
// /login?error=<code> (or, for the account page's re-confirmation, back on that page with
// ?google_error=<code>), and only these frontend-authored sentences are ever rendered.
import { resolveReturnTo } from "./returnTo";

export const GOOGLE_START_PATH = "/api/v1/auth/google/start";
export const GOOGLE_REAUTH_PATH = "/api/v1/auth/google/reauth";

const SIGN_IN_FALLBACK = "use your email and password";

export const GOOGLE_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  google_cancelled: `Google sign-in was cancelled. You can try again or ${SIGN_IN_FALLBACK}.`,
  google_unverified_email:
    "Google hasn't verified that email address, so we can't use it to sign you in. Verify it with Google, or use your email and password.",
  google_admin_not_allowed:
    "Administrator accounts can't use Google sign-in. Please log in with your email, password and authenticator code.",
  google_account_disabled: "Unable to sign in to this account.",
  google_other_account_linked:
    "This email is already connected to a different Google account. Sign in with that Google account, or use your email and password.",
  google_expired: "That sign-in took too long or was interrupted. Please try again.",
  google_rate_limited: "Too many attempts. Please try again later.",
  google_unavailable: `Google sign-in isn't available right now. Please try again later or ${SIGN_IN_FALLBACK}.`,
  google_failed: `We couldn't complete Google sign-in. Please try again, or ${SIGN_IN_FALLBACK}.`,
  google_reauth_mismatch:
    "That wasn't the Google account linked to this Bekaa3D account. Please try again with the right one.",
};

// null for anything that is not one of our own codes, so an arbitrary ?error= value can never
// put text on the page.
export function googleErrorMessage(code: string | null | undefined): string | null {
  if (!code || !Object.prototype.hasOwnProperty.call(GOOGLE_ERROR_MESSAGES, code)) {
    return null;
  }
  return GOOGLE_ERROR_MESSAGES[code] ?? null;
}

// The full-page navigation target. `returnTo` is passed through the same same-origin check the
// login page already uses, and only when it is not the home page, so "/" stays implicit.
function withReturnTo(path: string, returnTo: string | null | undefined): string {
  const safe = resolveReturnTo(returnTo);
  return safe === "/" ? path : `${path}?returnTo=${encodeURIComponent(safe)}`;
}

export function googleStartHref(returnTo?: string | null): string {
  return withReturnTo(GOOGLE_START_PATH, returnTo);
}

export function googleReauthHref(returnTo?: string | null): string {
  return withReturnTo(GOOGLE_REAUTH_PATH, returnTo);
}
