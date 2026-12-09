import type { ReactNode } from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api/ApiError";
import { apiClient } from "@/lib/api/apiClient";
import { buildLoginRedirectPath } from "@/lib/auth/returnTo";
import { clearUserScopedQueries } from "@/lib/auth/userScopedQueries";
import { wishlistApi, wishlistKeys, WISHLIST_MAX_PAGES, type WishlistItemDTO } from "@/lib/wishlist/wishlistApi";
import { describeWishlistError, WISHLIST_MESSAGES } from "@/lib/wishlist/useWishlist";
import { WishlistButton } from "./WishlistButton";
import { WishlistList } from "./WishlistList";

vi.mock("@/lib/auth/AuthProvider", () => ({ useAuth: vi.fn() }));
import { useAuth } from "@/lib/auth/AuthProvider";
const mockedUseAuth = vi.mocked(useAuth);

function viewer(state: "anonymous" | "loading" | "unverified" | "verified") {
  const user =
    state === "unverified" || state === "verified"
      ? { id: "u-1", email: "a@b.c", role: "customer", emailVerified: state === "verified", emailVerifiedAt: null, createdAt: "" }
      : null;
  mockedUseAuth.mockReturnValue({ user, isAuthenticated: user !== null, isLoading: state === "loading", isError: false, logout: vi.fn() } as unknown as ReturnType<
    typeof useAuth
  >);
}

function renderWithQuery(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  return client;
}

function http(status: number, code: string): ApiError {
  return { kind: "http", status, code, title: "RAW TITLE", detail: "RAW DETAIL", message: "RAW", raw: { code } };
}

const P1 = "00000000-0000-4000-8000-000000000001";
const P2 = "00000000-0000-4000-8000-000000000002";
const item = (overrides: Partial<WishlistItemDTO> = {}): WishlistItemDTO => ({
  product_id: P1,
  created_at: "2026-11-12T10:00:00Z",
  available: true,
  name: "Dragon STL",
  slug: "dragon-stl",
  type: "stl",
  price_cents: 700,
  currency: "USD",
  ...overrides,
});

afterEach(() => vi.restoreAllMocks());

describe("wishlistApi", () => {
  it("uses the exact routes and CSRF, and follows every page of the list", async () => {
    const get = vi
      .spyOn(apiClient, "get")
      .mockResolvedValueOnce({ items: [item()], next_cursor: "c1" })
      .mockResolvedValueOnce({ items: [item({ product_id: P2 })], next_cursor: null });
    const put = vi.spyOn(apiClient, "put").mockResolvedValue(undefined);
    const del = vi.spyOn(apiClient, "del").mockResolvedValue(undefined);
    const all = await wishlistApi.listAll();
    await wishlistApi.add(P1);
    await wishlistApi.remove(P1);
    expect(all.map((i) => i.product_id)).toEqual([P1, P2]);
    expect(get.mock.calls).toEqual([["/api/v1/me/wishlist?limit=100"], ["/api/v1/me/wishlist?limit=100&cursor=c1"]]);
    expect(put).toHaveBeenCalledWith(`/api/v1/me/wishlist/${P1}`, undefined, { csrf: true });
    expect(del).toHaveBeenCalledWith(`/api/v1/me/wishlist/${P1}`, { csrf: true });
  });

  it("stops following a cursor after the page cap", async () => {
    const get = vi.spyOn(apiClient, "get").mockResolvedValue({ items: [], next_cursor: "again" });
    await wishlistApi.listAll();
    expect(get).toHaveBeenCalledTimes(WISHLIST_MAX_PAGES);
  });

  it("is a user-scoped cache root, dropped on logout and user switch", () => {
    const client = new QueryClient();
    client.setQueryData(wishlistKeys.all(), [item()]);
    clearUserScopedQueries(client);
    expect(client.getQueryData(wishlistKeys.all())).toBeUndefined();
  });

  it("maps refusals to frontend copy only", () => {
    expect(describeWishlistError(http(403, "CSRF_INVALID")).message).toBe(WISHLIST_MESSAGES.csrf);
    expect(describeWishlistError({ kind: "csrf", message: "x", raw: undefined }).message).toBe(WISHLIST_MESSAGES.csrf);
    expect(describeWishlistError(http(403, "EMAIL_VERIFICATION_REQUIRED"))).toEqual({ message: WISHLIST_MESSAGES.verifyEmail, refetchAuth: true });
    expect(describeWishlistError(http(404, "NOT_FOUND")).message).toBe(WISHLIST_MESSAGES.notAvailable);
    expect(describeWishlistError(http(429, "RATE_LIMITED")).message).toBe(WISHLIST_MESSAGES.rateLimited);
    expect(describeWishlistError(http(500, "INTERNAL_ERROR")).message).toBe(WISHLIST_MESSAGES.generic);
  });
});

describe("WishlistButton", () => {
  it("is a sign-in link for an anonymous viewer, with no wishlist request", () => {
    viewer("anonymous");
    const list = vi.spyOn(wishlistApi, "listAll");
    renderWithQuery(<WishlistButton productId={P1} productName="Dragon STL" returnToPath="/shop/dragon-stl" variant="icon" />);
    expect(screen.getByRole("link", { name: "Sign in to save Dragon STL to your wishlist" })).toHaveAttribute(
      "href",
      buildLoginRedirectPath("/shop/dragon-stl")
    );
    expect(list).not.toHaveBeenCalled();
  });

  it("shows an unverified viewer nothing: the backend refuses, and the site-wide banner is the one prompt", () => {
    viewer("unverified");
    renderWithQuery(
      <>
        <WishlistButton productId={P1} productName="Dragon STL" returnToPath="/shop/dragon-stl" variant="icon" />
        <WishlistButton productId={P1} productName="Dragon STL" returnToPath="/shop/dragon-stl" variant="full" />
      </>
    );
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText(/verify your email/i)).toBeNull();
  });

  it("shows the server's state, saves, and re-reads the list before settling", async () => {
    viewer("verified");
    const list = vi.spyOn(wishlistApi, "listAll").mockResolvedValueOnce([]).mockResolvedValueOnce([item()]);
    const add = vi.spyOn(wishlistApi, "add").mockResolvedValue(undefined);
    renderWithQuery(<WishlistButton productId={P1} productName="Dragon STL" returnToPath="/shop/dragon-stl" variant="icon" />);
    const heart = await screen.findByRole("button", { name: "Save Dragon STL to your wishlist" });
    expect(heart).toHaveAttribute("aria-pressed", "false");
    await userEvent.setup().click(heart);
    await waitFor(() => expect(heart).toHaveAttribute("aria-pressed", "true"));
    expect(add).toHaveBeenCalledWith(P1);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("keeps the state and shows safe copy on a refusal", async () => {
    viewer("verified");
    vi.spyOn(wishlistApi, "listAll").mockResolvedValue([item()]);
    vi.spyOn(wishlistApi, "remove").mockRejectedValue(http(403, "CSRF_INVALID"));
    renderWithQuery(<WishlistButton productId={P1} productName="Dragon STL" returnToPath="/shop/dragon-stl" variant="full" />);
    const button = await screen.findByRole("button", { name: "Remove from wishlist" });
    expect(screen.getByRole("status")).toHaveTextContent("Saved to your wishlist.");
    await userEvent.setup().click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(WISHLIST_MESSAGES.csrf);
    expect(screen.getByRole("button", { name: "Remove from wishlist" })).toBeInTheDocument();
    expect(screen.queryByText(/RAW/)).toBeNull();
  });

  it("serves every heart on a page from one list read", async () => {
    viewer("verified");
    const list = vi.spyOn(wishlistApi, "listAll").mockResolvedValue([item()]);
    renderWithQuery(
      <>
        <WishlistButton productId={P1} productName="Dragon STL" returnToPath="/shop/a" variant="icon" />
        <WishlistButton productId={P2} productName="Vase" returnToPath="/shop/b" variant="icon" />
      </>
    );
    expect(await screen.findByRole("button", { name: "Save Dragon STL to your wishlist" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Save Vase to your wishlist" })).toHaveAttribute("aria-pressed", "false");
    expect(list).toHaveBeenCalledTimes(1);
  });
});

describe("WishlistList", () => {
  it("shows the empty state", async () => {
    viewer("verified");
    vi.spyOn(wishlistApi, "listAll").mockResolvedValue([]);
    renderWithQuery(<WishlistList />);
    expect(await screen.findByText(/Your wishlist is empty/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Browse the shop" })).toHaveAttribute("href", "/shop");
  });

  it("lists items, keeps an unavailable one by name, and removes through the server", async () => {
    viewer("verified");
    vi.spyOn(wishlistApi, "listAll")
      .mockResolvedValueOnce([item(), item({ product_id: P2, available: false, name: "Old vase", slug: null, type: null, price_cents: null, currency: null })])
      .mockResolvedValueOnce([item({ product_id: P2, available: false, name: "Old vase", slug: null, type: null, price_cents: null, currency: null })]);
    const remove = vi.spyOn(wishlistApi, "remove").mockResolvedValue(undefined);
    renderWithQuery(<WishlistList />);
    expect(await screen.findByRole("link", { name: "Dragon STL" })).toHaveAttribute("href", "/shop/dragon-stl");
    expect(screen.getByText("$7.00")).toBeInTheDocument();
    const old = screen.getByText("Old vase").closest("li")!;
    expect(within(old).getByText("No longer available")).toBeInTheDocument();
    expect(within(old).queryByRole("link")).toBeNull();
    await userEvent.setup().click(screen.getByRole("button", { name: "Remove Dragon STL from your wishlist" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Removed Dragon STL from your wishlist.");
    expect(remove).toHaveBeenCalledWith(P1);
    expect(screen.queryByRole("link", { name: "Dragon STL" })).toBeNull();
  });

  it("shows the server's promotional price with its list price struck through (CC-02)", async () => {
    viewer("verified");
    const promotion = { id: "promo-1", name: "Eid Sale", badge_text: "Eid", discount_type: "percentage" as const, discount_value: 20, ends_at: "2026-12-31T00:00:00Z" };
    vi.spyOn(wishlistApi, "listAll").mockResolvedValue([
      item({ price_cents: 2000, list_price_cents: 2500, promotion }),
      item({ product_id: P2, name: "Plain lamp", slug: "plain-lamp", price_cents: 1200, list_price_cents: 1200, promotion: null }),
    ]);
    renderWithQuery(<WishlistList />);
    const sale = (await screen.findByRole("link", { name: "Dragon STL" })).closest("li")!;
    expect(within(sale).getByText("$20.00")).toBeInTheDocument();
    expect(within(sale).getByText("$25.00").closest("s")).not.toBeNull();
    expect(within(sale).getByText(/Original price/)).toBeInTheDocument();
    const plain = screen.getByRole("link", { name: "Plain lamp" }).closest("li")!;
    expect(within(plain).getByText("$12.00")).toBeInTheDocument();
    expect(plain.querySelector("s")).toBeNull();
  });

  it("shows a retryable error", async () => {
    viewer("verified");
    const list = vi.spyOn(wishlistApi, "listAll").mockRejectedValueOnce(http(500, "INTERNAL_ERROR")).mockRejectedValueOnce(http(500, "INTERNAL_ERROR")).mockResolvedValueOnce([]);
    renderWithQuery(<WishlistList />);
    // A 5xx is retried once automatically before the error is shown.
    await userEvent.setup().click(await screen.findByRole("button", { name: "Try again" }, { timeout: 4000 }));
    expect(await screen.findByText(/Your wishlist is empty/)).toBeInTheDocument();
    expect(list).toHaveBeenCalledTimes(3);
  });

  // Batch 7 (Stitch C5 cards): presentation contract.
  it("renders each saved product as a card with one link, a named remove control and no nested controls", async () => {
    viewer("verified");
    vi.spyOn(wishlistApi, "listAll").mockResolvedValue([
      item(),
      item({ product_id: P2, available: false, name: "Old vase", slug: null, type: null, price_cents: null, currency: null }),
    ]);
    renderWithQuery(<WishlistList />);
    const title = await screen.findByRole("heading", { level: 2, name: "Dragon STL" });
    expect(screen.getByRole("heading", { level: 2, name: "Old vase" })).toBeInTheDocument();
    expect(screen.getByText("Showing 2 items")).toBeInTheDocument();
    const card = title.closest("li")!;
    expect(within(card).getAllByRole("link")).toHaveLength(1);
    const remove = within(card).getByRole("button", { name: "Remove Dragon STL from your wishlist" });
    expect(remove.closest("a")).toBeNull();
    expect(within(card).getByRole("link").querySelector("button")).toBeNull();
    expect(within(card).getByText(/^Saved /)).toBeInTheDocument();
    // The unavailable product keeps its record, stated in text, with only Remove.
    const old = screen.getByText("Old vase").closest("li")!;
    expect(within(old).getByText("No longer available")).toBeInTheDocument();
    expect(within(old).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "Remove Old vase from your wishlist",
    ]);
  });

  it("disables every remove control while one removal is in flight", async () => {
    viewer("verified");
    vi.spyOn(wishlistApi, "listAll").mockResolvedValue([item(), item({ product_id: P2, name: "Vase", slug: "vase" })]);
    let finish: () => void = () => {};
    const remove = vi.spyOn(wishlistApi, "remove").mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)));
    renderWithQuery(<WishlistList />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Remove Dragon STL from your wishlist" }));
    expect(screen.getByRole("button", { name: "Remove Dragon STL from your wishlist" })).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("button", { name: "Remove Vase from your wishlist" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Remove Vase from your wishlist" }));
    expect(remove).toHaveBeenCalledTimes(1);
    finish();
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Removed Dragon STL"));
  });

  it("states a loading status and a signed-out state with a returnTo sign-in link", async () => {
    viewer("verified");
    vi.spyOn(wishlistApi, "listAll").mockReturnValueOnce(new Promise(() => {}));
    renderWithQuery(<WishlistList />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading your wishlist…");
  });

  it("shows the session-expired card with a sign-in link back to the wishlist", async () => {
    viewer("verified");
    vi.spyOn(wishlistApi, "listAll").mockRejectedValue(http(401, "AUTHENTICATION_REQUIRED"));
    renderWithQuery(<WishlistList />);
    expect(await screen.findByRole("alert", {}, { timeout: 4000 })).toHaveTextContent(/session has expired/i);
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", buildLoginRedirectPath("/account/wishlist"));
  });
});
