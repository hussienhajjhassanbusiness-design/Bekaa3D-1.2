import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastProvider } from "@/components/feedback/ToastProvider";
import { ACCOUNT_MESSAGES, accountApi, describeDeleteAccountError, describeExportError } from "@/lib/account/accountApi";
import { apiClient } from "@/lib/api/apiClient";
import type { ApiError } from "@/lib/api/ApiError";
import { AUTH_SESSION_QUERY_KEY } from "@/lib/auth/authSession";
import { takeSignOutDestination } from "@/lib/auth/signOutDestination";
import { AccountPrivacySection } from "./AccountPrivacySection";

const replace = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, push: vi.fn() }) }));

const http = (status: number, code: string, raw: Record<string, unknown> = {}) =>
  ({ kind: "http", status, code, message: "x", raw: { code, ...raw } }) as ApiError;

let client: QueryClient;

function renderSection() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(AUTH_SESSION_QUERY_KEY, { id: "u-1" });
  client.setQueryData(["orders", "list"], { items: [] });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
  render(<AccountPrivacySection />, { wrapper });
}

beforeEach(() => {
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:export"), revokeObjectURL: vi.fn() });
});
afterEach(() => {
  vi.restoreAllMocks();
  replace.mockReset();
});

describe("accountApi", () => {
  it("exports with CSRF through getBlob, falling back to a filename", async () => {
    const blob = new Blob(["{}"]);
    const getBlob = vi.spyOn(apiClient, "getBlob").mockResolvedValue({ blob, filename: null });
    expect(await accountApi.exportMyData()).toEqual({ blob, filename: "bekaa3d-my-data.json" });
    expect(getBlob).toHaveBeenCalledWith("/api/v1/me/export", { csrf: true, timeoutMs: 60_000 });
  });

  it("deletes with the current password in the body and CSRF", async () => {
    const del = vi.spyOn(apiClient, "del").mockResolvedValue(undefined);
    await accountApi.deleteAccount("s3cret");
    expect(del).toHaveBeenCalledWith("/api/v1/me", { csrf: true, body: { current_password: "s3cret" } });
  });

  it("maps the export and deletion refusals", () => {
    expect(describeExportError(http(429, "RATE_LIMITED"))).toBe(ACCOUNT_MESSAGES.exportLimited);
    expect(describeExportError(http(403, "CSRF_INVALID"))).toBe(ACCOUNT_MESSAGES.csrf);
    expect(describeDeleteAccountError(http(401, "INVALID_CREDENTIALS"))).toEqual({
      message: ACCOUNT_MESSAGES.wrongPassword,
      passwordField: true,
    });
    expect(describeDeleteAccountError(http(409, "ACCOUNT_DELETION_BLOCKED", { reason: "open_order" })).message).toBe(
      ACCOUNT_MESSAGES.blockedOpenOrder
    );
    expect(describeDeleteAccountError(http(409, "ACCOUNT_DELETION_BLOCKED", { reason: "unsettled_refund" })).message).toBe(
      ACCOUNT_MESSAGES.blockedRefund
    );
    expect(describeDeleteAccountError(http(401, "AUTH_REQUIRED")).message).toBe(ACCOUNT_MESSAGES.sessionExpired);
  });
});

describe("AccountPrivacySection: data export", () => {
  it("downloads the export as a file under the server's filename", async () => {
    const blob = new Blob(["{}"], { type: "application/json" });
    vi.spyOn(accountApi, "exportMyData").mockResolvedValue({ blob, filename: "bekaa3d-export-2026-12-02.json" });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe("bekaa3d-export-2026-12-02.json");
      expect(this.href).toBe("blob:export");
    });
    renderSection();
    await userEvent.setup().click(screen.getByRole("button", { name: "Download my data" }));
    expect(await screen.findByText(ACCOUNT_MESSAGES.exportReady)).toBeInTheDocument();
    expect(click).toHaveBeenCalledTimes(1);
    expect(URL.createObjectURL).toHaveBeenCalledWith(blob);
  });

  it("explains the daily limit", async () => {
    vi.spyOn(accountApi, "exportMyData").mockRejectedValue(http(429, "RATE_LIMITED"));
    renderSection();
    await userEvent.setup().click(screen.getByRole("button", { name: "Download my data" }));
    expect(await screen.findByText(ACCOUNT_MESSAGES.exportLimited)).toBeInTheDocument();
  });
});

describe("AccountPrivacySection: account deletion", () => {
  it("needs the password, then a confirmation, then signs out and leaves the account area", async () => {
    const remove = vi.spyOn(accountApi, "deleteAccount").mockResolvedValue(undefined);
    renderSection();
    const user = userEvent.setup();
    const section = screen.getByRole("region", { name: "Delete account" });

    await user.click(within(section).getByRole("button", { name: "Delete my account" }));
    expect(within(section).getByText(ACCOUNT_MESSAGES.passwordRequired)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.type(within(section).getByLabelText("Current password"), "s3cret");
    await user.click(within(section).getByRole("button", { name: "Delete my account" }));
    const dialog = screen.getByRole("dialog");
    expect(remove).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Delete my account" }));

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    // The account guard, woken by the cleared session, is sent home too.
    expect(takeSignOutDestination()).toBe("/");
    expect(remove).toHaveBeenCalledWith("s3cret");
    expect(client.getQueryData(AUTH_SESSION_QUERY_KEY)).toBeNull();
    expect(client.getQueryData(["orders", "list"])).toBeUndefined();
    expect(await screen.findByText(ACCOUNT_MESSAGES.deleted)).toBeInTheDocument();
  });

  it("a wrong password stays signed in and shows the error on the field", async () => {
    vi.spyOn(accountApi, "deleteAccount").mockRejectedValue(http(401, "INVALID_CREDENTIALS"));
    renderSection();
    const user = userEvent.setup();
    const section = screen.getByRole("region", { name: "Delete account" });
    await user.type(within(section).getByLabelText("Current password"), "wrong");
    await user.click(within(section).getByRole("button", { name: "Delete my account" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete my account" }));

    expect(await within(section).findByText(ACCOUNT_MESSAGES.wrongPassword)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(replace).not.toHaveBeenCalled();
    expect(takeSignOutDestination()).toBeNull();
    expect(client.getQueryData(AUTH_SESSION_QUERY_KEY)).toEqual({ id: "u-1" });
  });

  it("explains a deletion blocked by an open order", async () => {
    vi.spyOn(accountApi, "deleteAccount").mockRejectedValue(http(409, "ACCOUNT_DELETION_BLOCKED", { reason: "open_order" }));
    renderSection();
    const user = userEvent.setup();
    const section = screen.getByRole("region", { name: "Delete account" });
    await user.type(within(section).getByLabelText("Current password"), "s3cret");
    await user.click(within(section).getByRole("button", { name: "Delete my account" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Delete my account" }));
    expect(await within(section).findByText(ACCOUNT_MESSAGES.blockedOpenOrder)).toBeInTheDocument();
  });
});
