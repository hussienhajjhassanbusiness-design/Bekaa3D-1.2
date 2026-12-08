import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { analyticsApi } from "@/lib/admin/analytics/analyticsApi";
import { customRequestsAdminApi } from "@/lib/admin/customRequests/customRequestsAdminApi";
import { ANALYTICS_MESSAGES, AnalyticsView } from "./AnalyticsView";

const stream = (physical_cents: number, stl_cents: number) => ({ physical_cents, stl_cents, total_cents: physical_cents + stl_cents });
const range = { from: "2026-11-03", to: "2026-12-02", timezone: "Asia/Beirut", currency: "USD" };

let spies: Record<string, ReturnType<typeof vi.spyOn>>;

beforeEach(() => {
  spies = {
    overview: vi.spyOn(analyticsApi, "overview").mockResolvedValue({
      ...range,
      net: stream(4200, 380),
      paid_orders: 3,
      buyers: 1,
      new_customers: 2,
      pending_offers: { awaiting_admin: 1, awaiting_customer: 0, accepted: 0, total: 1 },
      stl_lines_awaiting_delivery: 0,
    }),
    revenue: vi.spyOn(analyticsApi, "revenue").mockResolvedValue({
      ...range,
      group_by: "day",
      buckets: [
        { start: "2026-12-01", net: stream(1800, 0) },
        { start: "2026-12-02", net: stream(2400, 380) },
      ],
      totals: { gross: stream(4200, 730), refunded: stream(0, 350), net: stream(4200, 380), paid_orders: 3, paid_lines: 3 },
      unattributed_chargeback_excess_cents: 0,
    }),
    customers: vi.spyOn(analyticsApi, "customers").mockResolvedValue({
      ...range,
      registered_customers: 8,
      new_customers: 2,
      buyers: 1,
      repeat_buyers: 1,
      net_per_buyer_cents: 4580,
    }),
    stlSales: vi.spyOn(analyticsApi, "stlSales").mockResolvedValue({
      ...range,
      stl_lines_awaiting_delivery: 0,
      items: [{ product_id: "p-1", name: "Low-Poly Vase STL", slug: "vase", units: 1, lines: 1, net_cents: 380, awaiting_delivery: 0 }],
    }),
    topRated: vi.spyOn(analyticsApi, "topRated").mockResolvedValue({
      items: [{ product_id: "p-2", name: "Dragon", slug: "dragon", type: "physical", average_rating: "4.50", review_count: 4, is_visible: true }],
    }),
    wishlist: vi.spyOn(analyticsApi, "wishlist").mockResolvedValue({
      total_active: 5,
      most_wishlisted: [{ product_id: "p-3", name: "Knight", slug: "knight", wishlist_count: 3 }],
    }),
    recent: vi.spyOn(analyticsApi, "recentPurchases").mockResolvedValue({
      items: [
        {
          order_id: "o-1",
          order_number: "B3D-RSG4X824",
          user_id: "u-1",
          paid_at: "2026-12-02T19:53:00Z",
          payment_method: "online",
          paid_lines: 1,
          gross: stream(2400, 0),
          refunded_cents: 500,
          net_cents: 1900,
        },
      ],
      next_cursor: null,
    }),
    funnel: vi.spyOn(customRequestsAdminApi, "getFunnel").mockResolvedValue({
      from: "2026-09-03T00:00:00Z",
      to: "2026-12-02T20:00:00Z",
      currency: "USD",
      submitted: 2,
      contacted: 1,
      quoted: 1,
      won: 1,
      lost: 0,
      open: 1,
      quoted_total_cents: 2500,
      won_total_cents: 2500,
    }),
  };
});

afterEach(() => vi.restoreAllMocks());

function renderView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(<AnalyticsView />, { wrapper });
}

describe("AnalyticsView", () => {
  it("shows the server's figures from all eight endpoints", async () => {
    renderView();
    const overview = screen.getByRole("region", { name: "Overview" });
    expect(await within(overview).findByText("$45.80")).toBeInTheDocument();
    expect(within(overview).getByText("Physical $42.00 · Digital files $3.80")).toBeInTheDocument();
    expect(screen.getByText("Showing 2026-11-03 – 2026-12-02 (Asia/Beirut).")).toBeInTheDocument();
    const customers = screen.getByRole("region", { name: "Customers" });
    expect(await within(customers).findByText("$45.80")).toBeInTheDocument();
    expect(await screen.findByRole("list", { name: "Digital file units sold" })).toHaveTextContent("Low-Poly Vase STL");
    expect(screen.getByRole("list", { name: "Requests by stage" })).toHaveTextContent("Submitted2");
    expect(screen.getByText("5 active wishlist entries")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Dragon" })).toHaveAttribute("href", "/shop/dragon");
    expect(await screen.findByRole("link", { name: "B3D-RSG4X824" })).toHaveAttribute("href", "/admin/orders/o-1");
    for (const spy of Object.values(spies)) expect(spy).toHaveBeenCalled();
  });

  it("draws revenue as stacked physical / STL columns with a legend, a tooltip and a table view", async () => {
    const user = userEvent.setup();
    renderView();
    const revenue = screen.getByRole("region", { name: "Revenue" });
    const column = await within(revenue).findByRole("button", { name: "2 Dec: physical $24.00, digital files $3.80" });
    expect(within(revenue).getByRole("list", { name: "Legend" })).toHaveTextContent("PhysicalDigital files");
    fireEvent.mouseEnter(column);
    expect(within(revenue).getByRole("tooltip")).toHaveTextContent("Total: $27.80");
    await user.click(within(revenue).getByRole("button", { name: "Show as table" }));
    expect(within(revenue).getByRole("table")).toHaveTextContent("2026-12-02$24.00$3.80$27.80");
    await user.selectOptions(within(revenue).getByLabelText("Group by"), "month");
    await waitFor(() => expect(spies.revenue).toHaveBeenLastCalledWith({}, "month"));
  });

  it("applies one date range: dates for the reports, full timestamps for the funnel", async () => {
    const user = userEvent.setup();
    renderView();
    await screen.findByText("5 active wishlist entries");
    await user.type(screen.getByLabelText("From"), "2026-11-01");
    await user.type(screen.getByLabelText("To"), "2026-11-30");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    const dates = { from: "2026-11-01", to: "2026-11-30" };
    await waitFor(() => expect(spies.overview).toHaveBeenLastCalledWith(dates));
    expect(spies.customers).toHaveBeenLastCalledWith(dates);
    expect(spies.stlSales).toHaveBeenLastCalledWith(dates);
    expect(spies.revenue).toHaveBeenLastCalledWith(dates, "day");
    const funnel = spies.funnel.mock.calls.at(-1)![0] as { from: string; to: string };
    expect(new Date(funnel.from).getTime()).toBe(new Date(2026, 10, 1).getTime());
    expect(new Date(funnel.to).getTime()).toBe(new Date(2026, 11, 1).getTime());
  });

  it("refuses a reversed range locally and explains a server range refusal", async () => {
    const user = userEvent.setup();
    renderView();
    await user.type(screen.getByLabelText("From"), "2026-11-30");
    await user.type(screen.getByLabelText("To"), "2026-11-01");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByText("Choose an end date on or after the start date.")).toBeInTheDocument();

    spies.overview!.mockRejectedValue({ kind: "http", status: 400, code: "INVALID_DATE_RANGE", message: "x", raw: {} });
    await user.clear(screen.getByLabelText("To"));
    await user.type(screen.getByLabelText("To"), "2026-12-01");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    const overview = screen.getByRole("region", { name: "Overview" });
    expect(await within(overview).findByText(ANALYTICS_MESSAGES.range)).toBeInTheDocument();
  });
});
