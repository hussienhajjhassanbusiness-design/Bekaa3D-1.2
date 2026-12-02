import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { auditLogsApi, type AuditLogDTO } from "@/lib/admin/audit/auditLogsApi";
import { AuditLogDetailView } from "./AuditLogDetailView";
import { AUDIT_MESSAGES, AuditLogList } from "./AuditLogList";

const ENTRY: AuditLogDTO = {
  id: "a-1",
  action: "review.hidden",
  entity_type: "review",
  entity_id: "3d4204de-66ce-4603-bdea-335793a77ff9",
  actor_user_id: "11111111-2222-3333-4444-555555555555",
  request_id: "req_1",
  before_data: { is_hidden: false },
  after_data: { is_hidden: true, reason: "spam" },
  created_at: "2026-12-02T20:00:00Z",
};

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

afterEach(() => vi.restoreAllMocks());

describe("AuditLogList", () => {
  it("lists entries with the action in words and its key, the entity and who did it, linking to the entry", async () => {
    vi.spyOn(auditLogsApi, "listAuditLogs").mockResolvedValue({
      items: [ENTRY, { ...ENTRY, id: "a-2", actor_user_id: null, action: "payment.verified", entity_id: null }],
      next_cursor: null,
    });
    wrap(<AuditLogList />);
    expect(await screen.findByText("Review hidden")).toBeInTheDocument();
    expect(screen.getByText("review.hidden")).toBeInTheDocument();
    expect(screen.getByText("System")).toBeInTheDocument();
    expect(screen.getAllByRole("link")[0]).toHaveAttribute("href", "/admin/audit-log/a-1");
  });

  it("applies filters on submit, refusing a partial ID and a reversed range", async () => {
    const list = vi.spyOn(auditLogsApi, "listAuditLogs").mockResolvedValue({ items: [], next_cursor: null });
    const user = userEvent.setup();
    wrap(<AuditLogList />);
    await screen.findByText("No audit entries match these filters.");
    await user.type(screen.getByLabelText("Action"), "review.hidden");
    await user.type(screen.getByLabelText("Entity ID"), "3d4204de");
    await user.click(screen.getByRole("button", { name: "Filter" }));
    expect(screen.getByText(AUDIT_MESSAGES.uuid)).toBeInTheDocument();
    expect(list).toHaveBeenCalledTimes(1);

    await user.clear(screen.getByLabelText("Entity ID"));
    await user.type(screen.getByLabelText("Entity ID"), ENTRY.entity_id!);
    await user.type(screen.getByLabelText("From"), "2026-12-02");
    await user.type(screen.getByLabelText("To"), "2026-12-01");
    await user.click(screen.getByRole("button", { name: "Filter" }));
    expect(screen.getByText(AUDIT_MESSAGES.range)).toBeInTheDocument();

    await user.clear(screen.getByLabelText("To"));
    await user.type(screen.getByLabelText("To"), "2026-12-02");
    await user.click(screen.getByRole("button", { name: "Filter" }));
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith(
        expect.objectContaining({
          action: "review.hidden",
          entity_id: ENTRY.entity_id,
          created_after: expect.stringMatching(/Z$/),
          created_before: expect.stringMatching(/Z$/),
        })
      )
    );
  });
});

describe("AuditLogDetailView", () => {
  it("shows the entry and its before / after data as recorded", async () => {
    vi.spyOn(auditLogsApi, "getAuditLog").mockResolvedValue(ENTRY);
    wrap(<AuditLogDetailView auditId="a-1" />);
    expect(await screen.findByRole("heading", { level: 1, name: "Review hidden" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Entry" })).toHaveTextContent("req_1");
    expect(screen.getByRole("region", { name: "Before" })).toHaveTextContent('"is_hidden": false');
    expect(screen.getByRole("region", { name: "After" })).toHaveTextContent('"reason": "spam"');
  });
});
