import { apiClient } from "@/lib/api/apiClient";
import type { ApiError } from "@/lib/api/ApiError";
import { readProblemString } from "@/lib/api/problemExtensions";
import { authenticatedRequest } from "@/lib/auth/authenticatedRequest";

// BACKEND-RESPONSE 1.2: GET /api/v1/me/export needs X-CSRF-Token, so it is a
// fetch saved as a file, never a plain link (3 a day per user). DELETE
// /api/v1/me takes {current_password}; 204 clears the auth cookies (ADR-047).

export const EXPORT_TIMEOUT_MS = 60_000;
const FALLBACK_EXPORT_FILENAME = "bekaa3d-my-data.json";

async function exportMyData(): Promise<{ blob: Blob; filename: string }> {
  const { blob, filename } = await authenticatedRequest(() =>
    apiClient.getBlob("/api/v1/me/export", { csrf: true, timeoutMs: EXPORT_TIMEOUT_MS })
  );
  return { blob, filename: filename ?? FALLBACK_EXPORT_FILENAME };
}

// Not wrapped in the refresh-and-retry: a 401 here can be the wrong password
// (INVALID_CREDENTIALS), which a silent retry must never resend.
// An account with no password (Google sign-in, VS-051) sends none: it re-confirmed with Google just
// before, which the server remembers for a few minutes.
function deleteAccount(currentPassword: string | null): Promise<void> {
  return apiClient.del<void>("/api/v1/me", {
    csrf: true,
    body: currentPassword === null ? {} : { current_password: currentPassword },
  });
}

export const accountApi = { exportMyData, deleteAccount };

export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export const ACCOUNT_MESSAGES = {
  csrf: "Unable to verify your session. Please refresh the page and try again.",
  sessionExpired: "Your session has expired. Please sign in again.",
  exportFailed: "We couldn't prepare your data. Please try again.",
  exportLimited: "You've reached today's limit of 3 data exports. Please try again tomorrow.",
  exportReady: "Your data has been downloaded.",
  deleteFailed: "We couldn't delete your account. Please try again.",
  wrongPassword: "That password isn't right.",
  passwordRequired: "Enter your current password to confirm.",
  blockedOpenOrder:
    "You have an order that's still open. Wait for it to be completed, or cancel it, before deleting your account.",
  blockedRefund: "You have a refund that hasn't been settled yet. Please wait for it before deleting your account.",
  blocked: "Your account can't be deleted right now. Please contact us for help.",
  deleteLimited: "Too many attempts. Please wait a while and try again.",
  deleted: "Your account has been deleted.",
  reauthRequired: "Please confirm it's you with Google first, then delete your account.",
  reauthDone: "Confirmed with Google. You can now delete your account.",
} as const;

function asApiError(error: unknown): ApiError | undefined {
  return typeof error === "object" && error !== null && "kind" in error ? (error as ApiError) : undefined;
}

export function describeExportError(error: unknown): string {
  const e = asApiError(error);
  if (e?.kind === "csrf") return ACCOUNT_MESSAGES.csrf;
  if (e?.kind !== "http") return ACCOUNT_MESSAGES.exportFailed;
  if (e.status === 403 && e.code === "CSRF_INVALID") return ACCOUNT_MESSAGES.csrf;
  if (e.status === 401) return ACCOUNT_MESSAGES.sessionExpired;
  if (e.status === 429) return ACCOUNT_MESSAGES.exportLimited;
  return ACCOUNT_MESSAGES.exportFailed;
}

export interface DeleteAccountOutcome {
  message: string;
  // The message belongs under the password field.
  passwordField: boolean;
  // VS-051: the Google re-confirmation is missing or has expired; ask for it again.
  reauthNeeded?: boolean;
}

export function describeDeleteAccountError(error: unknown): DeleteAccountOutcome {
  const general = (message: string): DeleteAccountOutcome => ({ message, passwordField: false });
  const e = asApiError(error);
  if (e?.kind === "csrf") return general(ACCOUNT_MESSAGES.csrf);
  if (e?.kind !== "http") return general(ACCOUNT_MESSAGES.deleteFailed);
  switch (`${e.status} ${e.code ?? ""}`) {
    case "401 INVALID_CREDENTIALS":
      return { message: ACCOUNT_MESSAGES.wrongPassword, passwordField: true };
    case "401 AUTH_REQUIRED":
      return general(ACCOUNT_MESSAGES.sessionExpired);
    case "403 CSRF_INVALID":
      return general(ACCOUNT_MESSAGES.csrf);
    case "403 REAUTH_REQUIRED":
      return { message: ACCOUNT_MESSAGES.reauthRequired, passwordField: false, reauthNeeded: true };
    case "409 ACCOUNT_DELETION_BLOCKED": {
      const reason = readProblemString(e, "reason");
      if (reason === "open_order") return general(ACCOUNT_MESSAGES.blockedOpenOrder);
      if (reason === "unsettled_refund") return general(ACCOUNT_MESSAGES.blockedRefund);
      return general(ACCOUNT_MESSAGES.blocked);
    }
    case "422 VALIDATION_ERROR":
      return { message: ACCOUNT_MESSAGES.passwordRequired, passwordField: true };
    case "429 RATE_LIMITED":
      return general(ACCOUNT_MESSAGES.deleteLimited);
    default:
      return general(ACCOUNT_MESSAGES.deleteFailed);
  }
}
