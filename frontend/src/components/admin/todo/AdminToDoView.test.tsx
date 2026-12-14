import { describe, expect, it, vi, afterEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AdminToDoView } from "./AdminToDoView";
import AdminIndexPage from "@/app/admin/page";
import { apiClient } from "@/lib/api/apiClient";

function wrap(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const EMAILS = { sent_this_month: 312, monthly_limit: 1000, sent_today: 12, daily_limit: 100 };
const COUNTS = {
  payments_to_confirm: 2,
  digital_files_to_email: 1,
  orders_to_start: 0,
  new_contact_messages: 3,
  new_custom_requests: 1,
  emails: EMAILS,
};

afterEach(() => vi.restoreAllMocks());

describe("AdminToDoView (walkthrough A2)", () => {
  it("is what /admin opens on", async () => {
    vi.spyOn(apiClient, "get").mockResolvedValue(COUNTS);
    wrap(<AdminIndexPage />);
    expect(await screen.findByRole("heading", { level: 1, name: "To do" })).toBeInTheDocument();
  });

  it("reads the counts once from the to-do endpoint", async () => {
    const get = vi.spyOn(apiClient, "get").mockResolvedValue(COUNTS);
    wrap(<AdminToDoView />);
    await screen.findByText("Payments to confirm");
    expect(get).toHaveBeenCalledWith("/api/v1/admin/to-do");
  });

  it("shows each count, worded with the right plural, linking to its filtered list", async () => {
    vi.spyOn(apiClient, "get").mockResolvedValue(COUNTS);
    wrap(<AdminToDoView />);
    const links = await screen.findAllByRole("link");
    const byTitle = (title: string) => links.find((l) => l.textContent?.includes(title))!;

    expect(byTitle("Payments to confirm")).toHaveAttribute("href", "/admin/payments?awaiting_confirmation=true");
    expect(byTitle("Payments to confirm")).toHaveTextContent("2 transfers to arrange with the customer and confirm.");
    expect(byTitle("Digital files to email")).toHaveAttribute("href", "/admin/stl-deliveries");
    expect(byTitle("Digital files to email")).toHaveTextContent("1 paid file to email");
    expect(byTitle("Orders to start")).toHaveAttribute("href", "/admin/orders?to_start=true");
    expect(byTitle("Orders to start")).toHaveTextContent("Every paid order has been started.");
    expect(byTitle("Unread contact messages")).toHaveAttribute("href", "/admin/contact-messages?status=new");
    expect(byTitle("Unread contact messages")).toHaveTextContent("3 messages nobody has read yet.");
    expect(byTitle("New Bring Your Idea requests")).toHaveAttribute("href", "/admin/custom-requests?status=new");
    expect(within(byTitle("New Bring Your Idea requests")).getByText("1")).toBeInTheDocument();
  });

  it("says when nothing is waiting", async () => {
    vi.spyOn(apiClient, "get").mockResolvedValue({
      payments_to_confirm: 0,
      digital_files_to_email: 0,
      orders_to_start: 0,
      new_contact_messages: 0,
      new_custom_requests: 0,
      emails: EMAILS,
    });
    wrap(<AdminToDoView />);
    expect(await screen.findByText("Nothing is waiting for you right now.")).toBeInTheDocument();
  });

  it("shows the email usage tile, linking to Settings (ADR-058)", async () => {
    vi.spyOn(apiClient, "get").mockResolvedValue(COUNTS);
    wrap(<AdminToDoView />);
    const tile = (await screen.findByText("Emails this month: 312 / 1000 · today: 12 / 100")).closest("a");
    expect(tile).toHaveAttribute("href", "/admin/settings");
    expect(tile).toHaveTextContent("Change the limits in Settings.");
  });

  it.each([
    [{ sent_this_month: 1000, monthly_limit: 1000, sent_today: 5, daily_limit: 100 }, "Emails wait until next month."],
    [{ sent_this_month: 960, monthly_limit: 1000, sent_today: 5, daily_limit: 100 }, "only sign-up, password and urgent payment emails"],
    [{ sent_this_month: 300, monthly_limit: 1000, sent_today: 100, daily_limit: 100 }, "Emails wait until tomorrow."],
  ])("says what a reached limit means for queued emails", async (emails, note) => {
    vi.spyOn(apiClient, "get").mockResolvedValue({ ...COUNTS, emails });
    wrap(<AdminToDoView />);
    expect((await screen.findByText(/^Emails this month:/)).closest("a")).toHaveTextContent(note);
  });

  it("shows a plain error when the counts can't be read", async () => {
    vi.spyOn(apiClient, "get").mockRejectedValue({ kind: "network", message: "x" });
    wrap(<AdminToDoView />);
    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't reach the server");
  });
});
