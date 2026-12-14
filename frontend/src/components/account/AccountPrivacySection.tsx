"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { Alert } from "@/components/feedback/Alert";
import { useToast } from "@/components/feedback/ToastProvider";
import { Button, buttonLinkClassName } from "@/components/forms/Button";
import { GoogleLogo } from "@/components/auth/GoogleSignInButton";
import { PasswordField } from "@/components/forms/PasswordField";
import {
  ACCOUNT_MESSAGES,
  accountApi,
  describeDeleteAccountError,
  describeExportError,
  saveBlob,
} from "@/lib/account/accountApi";
import { AUTH_SESSION_QUERY_KEY, type SafeUser } from "@/lib/auth/authSession";
import { googleErrorMessage, googleReauthHref } from "@/lib/auth/googleErrors";
import { createCrossTabSignal } from "@/lib/auth/crossTabSignal";
import { leaveAfterSignOut } from "@/lib/auth/signOutDestination";
import { clearUserScopedQueries } from "@/lib/auth/userScopedQueries";
import { Icon } from "@/components/ui/Icon";
import { AccountSection } from "./accountUi";

// Data export (GET /me/export) and account deletion (DELETE /me), ADR-046/047.
export function AccountPrivacySection() {
  return (
    <div className="mt-6 grid grid-cols-1 gap-6 desktop:grid-cols-2">
      <DataExport />
      <DeleteAccount />
    </div>
  );
}

function DataExport() {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  async function download() {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const { blob, filename } = await accountApi.exportMyData();
      saveBlob(blob, filename);
      setNotice({ ok: true, text: ACCOUNT_MESSAGES.exportReady });
    } catch (error) {
      setNotice({ ok: false, text: describeExportError(error) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <AccountSection title="Your data" icon="download">
      <p className="text-body-md text-on-surface-variant">
        Download a copy of your profile, addresses, orders, reviews, offers and messages as a JSON file. You can do this
        up to 3 times a day.
      </p>
      {notice && <Alert variant={notice.ok ? "success" : "error"} message={notice.text} />}
      <div>
        <Button type="button" variant="outline" onClick={() => void download()} isLoading={busy} disabled={busy}>
          Download my data
        </Button>
      </div>
    </AccountSection>
  );
}

interface Arrival {
  reauthDone: boolean;
  googleError: string | null;
  returnPath: string;
}

// Read once, at first render. This section only renders after the session has loaded in the
// browser, so there is no server render for it to disagree with.
function readArrival(): Arrival {
  if (typeof window === "undefined") {
    return { reauthDone: false, googleError: null, returnPath: "/account/profile" };
  }
  const params = new URLSearchParams(window.location.search);
  return {
    reauthDone: params.get("reauth") === "google",
    googleError: googleErrorMessage(params.get("google_error")),
    returnPath: window.location.pathname,
  };
}

function DeleteAccount() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const inFlight = useRef(false);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | undefined>(undefined);
  // Google sends the visitor back here with ?reauth=google, or ?google_error=<code> (VS-051).
  const [arrival] = useState(readArrival);
  const [error, setError] = useState<string | null>(arrival.googleError);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  // VS-051: an account with no password (it signed up with Google) proves it is the owner by
  // signing in with Google again; the server remembers that for a few minutes.
  const user = queryClient.getQueryData<SafeUser | null>(AUTH_SESSION_QUERY_KEY);
  const hasPassword = user?.hasPassword !== false;
  const [reauthDone, setReauthDone] = useState(arrival.reauthDone);
  const returnPath = arrival.returnPath;
  useEffect(() => {
    // The one-off parameters are spent: drop them so a refresh does not repeat the message.
    const params = new URLSearchParams(window.location.search);
    if (params.has("reauth") || params.has("google_error")) {
      params.delete("reauth");
      params.delete("google_error");
      const rest = params.toString();
      window.history.replaceState(null, "", window.location.pathname + (rest ? `?${rest}` : ""));
    }
  }, []);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!hasPassword) {
      if (reauthDone) setConfirming(true);
      return;
    }
    if (password === "") {
      setPasswordError(ACCOUNT_MESSAGES.passwordRequired);
      return;
    }
    setConfirming(true);
  }

  async function confirmDelete() {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await accountApi.deleteAccount(hasPassword ? password : null);
      // 204 cleared the auth cookies: the user is signed out everywhere.
      // Clearing the session wakes the account guard, so tell it to go home.
      leaveAfterSignOut("/");
      queryClient.setQueryData(AUTH_SESSION_QUERY_KEY, null);
      clearUserScopedQueries(queryClient);
      const signal = createCrossTabSignal();
      signal.announce("logout");
      signal.close();
      showToast({ message: ACCOUNT_MESSAGES.deleted, variant: "success" });
      router.replace("/");
    } catch (caught) {
      const outcome = describeDeleteAccountError(caught);
      setConfirming(false);
      if (outcome.reauthNeeded) setReauthDone(false);
      if (outcome.passwordField) setPasswordError(outcome.message);
      else setError(outcome.message);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby="danger-zone-heading"
      className="flex min-w-0 flex-col gap-4 rounded-card border-2 border-error/40 bg-error-container/30 p-5 tablet:p-6"
    >
      <h2 id="danger-zone-heading" className="flex items-center gap-2 font-headline text-headline-md text-error">
        <Icon name="warning" className="h-5 w-5 shrink-0" />
        Danger zone
      </h2>
      <h3 className="font-headline text-title-sm text-on-surface">Delete account</h3>
      <p className="text-body-md text-on-surface-variant">
        Deleting your account signs you out and removes your personal details. Order and payment records we must keep are
        anonymised. This can&apos;t be undone.
      </p>
      {error && <Alert variant="error" message={error} />}
      <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
        {hasPassword ? (
          <PasswordField
            label="Current password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              setPasswordError(undefined);
            }}
            error={passwordError}
            disabled={busy}
          />
        ) : (
          <>
            <p className="text-body-md text-on-surface-variant">
              You signed up with Google, so there is no password to check. Confirm it&apos;s you with Google first.
            </p>
            {reauthDone ? (
              <Alert variant="success" message={ACCOUNT_MESSAGES.reauthDone} />
            ) : (
              <div>
                <a href={googleReauthHref(returnPath)} className={buttonLinkClassName("outline")}>
                  <GoogleLogo />
                  Confirm with Google
                </a>
              </div>
            )}
          </>
        )}
        <div>
          <Button type="submit" variant="destructive" disabled={busy || (!hasPassword && !reauthDone)}>
            Delete my account
          </Button>
        </div>
      </form>
      <ConfirmDialog
        open={confirming}
        title="Delete your account?"
        description="You'll be signed out, and you won't be able to sign in to this account again. This can't be undone."
        confirmLabel="Delete my account"
        isDestructive
        isConfirming={busy}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void confirmDelete()}
      />
    </section>
  );
}
