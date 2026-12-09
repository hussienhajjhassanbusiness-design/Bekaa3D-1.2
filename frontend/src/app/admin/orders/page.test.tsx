import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import AdminOrdersPage from "./page";
import { adminOrdersApi } from "@/lib/admin/orders/adminOrdersApi";
import { adminSummaryDTO } from "@/lib/admin/orders/adminOrderFixtures";
import { pickDate } from "@/test/pickDate";

let search = new URLSearchParams();
vi.mock("next/navigation", () => ({ useSearchParams: () => search }));

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <AdminOrdersPage />
    </QueryClientProvider>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  search = new URLSearchParams();
});

describe("/admin/orders", () => {
  it("folds the filters behind a Filters button on phones that counts the active ones", async () => {
    vi.spyOn(adminOrdersApi, "listOrders").mockResolvedValue({ items: [], next_cursor: null });
    renderPage();
    const user = userEvent.setup();
    const toggle = screen.getByRole("button", { name: "Filters" });
    const panel = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(panel).toHaveClass("hidden", "tablet:grid");

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(panel).not.toHaveClass("hidden");
    await user.selectOptions(screen.getByLabelText("Payment"), "cash");
    expect(screen.getByRole("button", { name: "Filters (1)" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Filters (1)" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Filters (1)" })).toHaveFocus();
  });

  it("lists the queue with server-backed fields and a link to each order", async () => {
    vi.spyOn(adminOrdersApi, "listOrders").mockResolvedValue({ items: [adminSummaryDTO()], next_cursor: null });
    renderPage();
    const link = await screen.findByRole("link", { name: "B3D-ADMIN001" });
    expect(link).toHaveAttribute("href", "/admin/orders/3c1a7e2b-5f2d-4c1e-9a4b-1d2e3f4a5b6c");
    expect(screen.getByText("rana@example.com")).toBeInTheDocument();
    expect(screen.getByText(/Cash due/, { selector: "span" })).toHaveTextContent("$36.00");
  });

  it("sends exactly the backend's filters, Awaiting payment first among the statuses", async () => {
    const user = userEvent.setup();
    const spy = vi.spyOn(adminOrdersApi, "listOrders").mockResolvedValue({ items: [], next_cursor: null });
    renderPage();
    await screen.findByText("No orders match these filters.");
    const status = screen.getByLabelText("Status") as HTMLSelectElement;
    expect(Array.from(status.options).map((o) => o.text)[1]).toBe("Awaiting payment");
    await user.selectOptions(status, "pending_payment");
    await waitFor(() => expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ status: "pending_payment" })));
    await user.selectOptions(status, "in_progress");
    await user.selectOptions(screen.getByLabelText("Fulfillment"), "pickup");
    await user.selectOptions(screen.getByLabelText("Payment"), "cash");
    await user.selectOptions(screen.getByLabelText("Cash due"), "true");
    await user.selectOptions(screen.getByLabelText("Work"), "true");
    await waitFor(() =>
      expect(spy).toHaveBeenLastCalledWith({
        status: "in_progress",
        fulfillment_method: "pickup",
        payment_method: "cash",
        payment_due: true,
        to_start: true,
        order_number: undefined,
        cursor: undefined,
      })
    );
  });

  it("names the payment method once, as Manual transfer or Cash", async () => {
    vi.spyOn(adminOrdersApi, "listOrders").mockResolvedValue({
      items: [
        adminSummaryDTO({ id: "a", order_number: "B3D-ONLINE01", payment_method: "online", payment_due: false, amount_due: null }),
        adminSummaryDTO({
          id: "b",
          order_number: "B3D-CANCEL01",
          status: "cancelled",
          payment_due: false,
          amount_due: null,
        }),
      ],
      next_cursor: null,
    });
    renderPage();
    await screen.findByRole("link", { name: "B3D-ONLINE01" });
    expect(screen.getAllByText("Manual transfer").length).toBeGreaterThan(0);
    expect(screen.getByText("No payment due (cancelled)")).toBeInTheDocument();
    const payment = screen.getByLabelText("Payment") as HTMLSelectElement;
    expect(Array.from(payment.options).map((o) => o.text)).toEqual(["Any", "Cash", "Manual transfer"]);
  });

  it("opens pre-filtered from the To do page's link", async () => {
    search = new URLSearchParams({ to_start: "true" });
    const spy = vi.spyOn(adminOrdersApi, "listOrders").mockResolvedValue({ items: [], next_cursor: null });
    renderPage();
    await screen.findByText("No orders match these filters.");
    expect(spy.mock.calls[0]![0]).toMatchObject({ to_start: true });
    expect(screen.getByLabelText("Work")).toHaveValue("true");
  });

  it("adds ?customer_id from the URL and the placed-date range as aware instants", async () => {
    const customer = "7c1a7e2b-5f2d-4c1e-9a4b-1d2e3f4a5b6c";
    search = new URLSearchParams({ customer_id: customer });
    const spy = vi.spyOn(adminOrdersApi, "listOrders").mockResolvedValue({ items: [], next_cursor: null });
    renderPage();
    expect(await screen.findByText(/Showing one customer/)).toBeInTheDocument();
    pickDate("Placed from", "2026-11-01");
    pickDate("Placed to", "2026-11-10");
    await waitFor(() =>
      expect(spy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          customer_id: customer,
          placed_after: new Date(2026, 10, 1).toISOString(),
          placed_before: new Date(2026, 10, 11).toISOString(),
        })
      )
    );
  });

  it("ignores a malformed customer_id", async () => {
    search = new URLSearchParams({ customer_id: "not-a-uuid" });
    const spy = vi.spyOn(adminOrdersApi, "listOrders").mockResolvedValue({ items: [], next_cursor: null });
    renderPage();
    await screen.findByText("No orders match these filters.");
    expect(spy.mock.calls[0]![0]).not.toHaveProperty("customer_id");
  });

  describe("order number search (backend: exact, case-sensitive order_number match)", () => {
    it("labels the field and says the full number is needed, never promising partial search", async () => {
      vi.spyOn(adminOrdersApi, "listOrders").mockResolvedValue({ items: [], next_cursor: null });
      renderPage();
      const input = await screen.findByRole("textbox", { name: "Order number" });
      expect(input).toHaveAttribute("placeholder", "B3D-XXXXXXXX");
      expect(input).toHaveAttribute("maxlength", "40");
      expect(input).toHaveAccessibleDescription("Enter the full order number. Partial numbers don't match.");
    });

    it("sends the typed number as order_number, trimmed and upper-cased", async () => {
      const user = userEvent.setup();
      const spy = vi
        .spyOn(adminOrdersApi, "listOrders")
        .mockResolvedValue({ items: [adminSummaryDTO()], next_cursor: null });
      renderPage();
      await user.type(await screen.findByRole("textbox", { name: "Order number" }), " b3d-admin001 ");
      await waitFor(() =>
        expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ order_number: "B3D-ADMIN001" }))
      );
      expect(screen.getByRole("textbox", { name: "Order number" })).toHaveValue(" b3d-admin001 ");
    });

    it("shows a specific empty message when no order has that exact number", async () => {
      const user = userEvent.setup();
      vi.spyOn(adminOrdersApi, "listOrders").mockResolvedValue({ items: [], next_cursor: null });
      renderPage();
      await user.type(await screen.findByRole("textbox", { name: "Order number" }), "B3D-7NJV");
      expect(
        await screen.findByText("No order has the number B3D-7NJV. Check that you entered the full order number.")
      ).toBeInTheDocument();
    });

    it("clearing the field (or whitespace only) removes the filter and restores the generic empty copy", async () => {
      const user = userEvent.setup();
      const spy = vi.spyOn(adminOrdersApi, "listOrders").mockResolvedValue({ items: [], next_cursor: null });
      renderPage();
      const input = await screen.findByRole("textbox", { name: "Order number" });
      await user.type(input, "B3D-ADMIN001");
      await waitFor(() =>
        expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ order_number: "B3D-ADMIN001" }))
      );
      await user.clear(input);
      await user.type(input, "   ");
      await waitFor(() => expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ order_number: undefined })));
      expect(await screen.findByText("No orders match these filters.")).toBeInTheDocument();
    });
  });

  it("shows safe copy on failure", async () => {
    vi.spyOn(adminOrdersApi, "listOrders").mockRejectedValue({ kind: "network", message: "RAW", raw: null });
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent("We couldn't reach the server. Please try again.");
  });
});
