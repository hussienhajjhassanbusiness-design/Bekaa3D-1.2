import type { ReactNode } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/apiClient";
import { ordersApi } from "@/lib/orders/ordersApi";
import { detailDTO, pageDTO, stlLineDTO, lineDTO, summaryDTO } from "@/lib/orders/orderFixtures";
import { paidStlCandidates, stlFilesApi, STL_MAX_ORDER_PAGES, type OwnedStlFile } from "@/lib/stl/stlFilesApi";
import { StlFilesList, STL_FILES_MESSAGES } from "./StlFilesList";

vi.mock("@/lib/auth/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "u-1" }, isAuthenticated: true, isLoading: false }),
}));

afterEach(() => vi.restoreAllMocks());

function renderWithQuery(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const A = "0b6f2a52-0000-4000-8000-00000000000a";
const B = "0b6f2a52-0000-4000-8000-00000000000b";

describe("stlFilesApi", () => {
  it("asks the ownership route for one product, by query parameter", async () => {
    const get = vi.spyOn(apiClient, "get").mockResolvedValue({ product_id: "p 1", owned: true });
    await expect(stlFilesApi.ownership("p 1")).resolves.toEqual({ product_id: "p 1", owned: true });
    expect(get).toHaveBeenCalledWith("/api/v1/me/stl-ownership?product_id=p+1");
  });

  it("keeps only paid STL lines, the newest order's line per product", () => {
    const newer = detailDTO({
      id: A,
      order_number: "B3D-NEW",
      placed_at: "2026-11-20T00:00:00Z",
      lines: [
        stlLineDTO({ product_id: "dragon", fulfillment_status: "delivered", fulfilled_at: "2026-11-21T00:00:00Z" }),
        stlLineDTO({ product_id: "unpaid", fulfillment_status: "pending" }),
        stlLineDTO({ product_id: "refunded", fulfillment_status: "refunded" }),
        lineDTO({ product_id: "planter", fulfillment_status: "delivered" }),
      ],
    });
    const older = detailDTO({ id: B, order_number: "B3D-OLD", lines: [stlLineDTO({ product_id: "dragon" })] });
    const files = paidStlCandidates([newer, older]);
    expect(files.map((f) => [f.productId, f.orderNumber, f.status])).toEqual([["dragon", "B3D-NEW", "delivered"]]);
  });

  it("reads only orders that can hold a paid line, and lists what ownership confirms", async () => {
    vi.spyOn(ordersApi, "listMyOrders").mockResolvedValue(
      pageDTO([
        summaryDTO({ id: A, status: "completed" }),
        summaryDTO({ id: B, status: "cancelled" }),
        summaryDTO({ id: "c", status: "pending_payment" }),
      ])
    );
    const getMyOrder = vi.spyOn(ordersApi, "getMyOrder").mockResolvedValue(
      detailDTO({ id: A, lines: [stlLineDTO({ product_id: "owned" }), stlLineDTO({ product_id: "hidden-now" })] })
    );
    vi.spyOn(apiClient, "get").mockImplementation(async (path: string) => ({
      product_id: new URL(path, "http://x").searchParams.get("product_id"),
      owned: path.includes("product_id=owned"),
    }));
    const files = await stlFilesApi.listOwned();
    expect(getMyOrder.mock.calls).toEqual([[A]]);
    expect(files.map((f) => f.productId)).toEqual(["owned"]);
  });

  it("stops following order cursors after the page cap", async () => {
    const list = vi.spyOn(ordersApi, "listMyOrders").mockResolvedValue(pageDTO([], "next"));
    await stlFilesApi.listOwned();
    expect(list).toHaveBeenCalledTimes(STL_MAX_ORDER_PAGES);
  });
});

const file = (overrides: Partial<OwnedStlFile> = {}): OwnedStlFile => ({
  productId: "dragon",
  name: "Dragon STL",
  imageUrl: null,
  status: "delivered",
  deliveredAt: "2026-11-21T10:00:00Z",
  orderId: A,
  orderNumber: "B3D-2026-000123",
  placedAt: "2026-11-20T10:00:00Z",
  ...overrides,
});

describe("StlFilesList", () => {
  it("lists owned files with their delivery state and order link, and no download", async () => {
    vi.spyOn(stlFilesApi, "listOwned").mockResolvedValue([
      file(),
      file({ productId: "vase", name: "Vase STL", status: "awaiting_delivery", deliveredAt: null }),
    ]);
    renderWithQuery(<StlFilesList />);
    const dragon = (await screen.findByText("Dragon STL")).closest("li")!;
    expect(within(dragon).getByText(/Emailed to you on/)).toBeInTheDocument();
    expect(within(dragon).getByRole("link", { name: "B3D-2026-000123" })).toHaveAttribute("href", `/account/orders/${A}`);
    const vase = screen.getByText("Vase STL").closest("li")!;
    expect(within(vase).getByText("Paid. We'll email the file to you soon.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /download/i })).toBeNull();
  });

  it("shows the empty state", async () => {
    vi.spyOn(stlFilesApi, "listOwned").mockResolvedValue([]);
    renderWithQuery(<StlFilesList />);
    expect(await screen.findByText(STL_FILES_MESSAGES.empty)).toBeInTheDocument();
  });

  it("shows a retryable error", async () => {
    vi.spyOn(stlFilesApi, "listOwned").mockRejectedValue({ kind: "http", status: 400, code: "VALIDATION_ERROR", message: "x" });
    renderWithQuery(<StlFilesList />);
    expect(await screen.findByText(STL_FILES_MESSAGES.loadFailed)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("sends an expired session to sign in and back", async () => {
    vi.spyOn(stlFilesApi, "listOwned").mockRejectedValue({ kind: "http", status: 401, code: "AUTH_REQUIRED", message: "x" });
    renderWithQuery(<StlFilesList />);
    expect(await screen.findByText(STL_FILES_MESSAGES.sessionExpired)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toContain("stl-files");
  });
});
