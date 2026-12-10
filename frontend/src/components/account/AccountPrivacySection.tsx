"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { Alert } from "@/components/feedback/Alert";
import { useToast } from "@/components/feedback/ToastProvider";
import { Button } from "@/components/forms/Button";
import { PasswordField } from "@/components/forms/PasswordField";
import {
  ACCOUNT_MESSAGES,
  accountApi,
  describeDeleteAccountError,
  describeExportError,
  saveBlob,
} from "@/lib/account/accountApi";
import { AUTH_SESSION_QUERY_KEY } from "@/lib/auth/authSession";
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

function DeleteAccount() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const inFlight = useRef(false);
  const [password, setPassword] = useState("");
  const [passwordError, setPasswordError] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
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
      await accountApi.deleteAccount(password);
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
        <div>
          <Button type="submit" variant="destructive" disabled={busy}>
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
