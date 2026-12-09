import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/apiClient";
import { ShopView } from "./ShopView";

// Phase 6D: the wishlist heart needs the auth context; it has its own tests
// (src/components/wishlist), so it is stubbed out of these card tests.
vi.mock("@/components/wishlist/WishlistButton", () => ({ WishlistButton: () => null }));

const mockPush = vi.fn();
let mockSearchParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mockPush }),
  usePathname: () => "/shop",
  useSearchParams: () => mockSearchParams,
}));

function renderShopView() {
  const queryClient = new QueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <ShopView />
    </QueryClientProvider>
  );
}

function mockApi() {
  vi.spyOn(apiClient, "get").mockImplementation(async (path: unknown) => {
    const p = path as string;
    if (p.startsWith("/api/v1/categories")) return { items: [{ id: "cat-1", name: "Toys", slug: "toys" }] };
    if (p.startsWith("/api/v1/materials")) return { items: [{ id: "mat-1", name: "PLA" }] };
    if (p.startsWith("/api/v1/colours")) return { items: [{ id: "col-1", name: "Red" }] };
    if (p.startsWith("/api/v1/search/suggestions")) {
      return { items: [{ id: "p1", name: "Articulated Dragon", slug: "dragon", type: "physical" }] };
    }
    if (p.startsWith("/api/v1/products")) {
      return {
        items: [
          {
            id: "p1",
            type: "physical",
            name: "Articulated Dragon",
            slug: "dragon",
            cover_image: null,
            price: { amount_cents: 1800, currency: "USD" },
            category: { id: "cat-1", name: "Toys", slug: "toys" },
            material: { id: "mat-1", name: "PLA" },
            colour: { id: "col-1", name: "Red" },
            is_available: true,
            purchase_mode: "both",
            average_rating: 0,
            review_count: 0,
            is_featured: false,
          },
        ],
        next_cursor: p.includes("cursor=token-1") ? "token-2" : p.includes("cursor=") ? null : "token-1",
      };
    }
    throw new Error(`unexpected path in test: ${p}`);
  });
}

beforeEach(() => {
  mockSearchParams = new URLSearchParams();
  mockPush.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ShopView", () => {
  it("renders facet groups built from live category/material/colour data, not hardcoded", async () => {
    mockApi();
    renderShopView();

    expect(await screen.findByRole("checkbox", { name: "Toys" })).toBeInTheDocument();
    expect(await screen.findByRole("checkbox", { name: "PLA" })).toBeInTheDocument();
    expect(await screen.findByRole("checkbox", { name: "Red" })).toBeInTheDocument();
  });

  it("renders the product grid from the real list response", async () => {
    mockApi();
    renderShopView();

    expect(await screen.findByRole("link", { name: /Articulated Dragon/ })).toBeInTheDocument();
  });

  it("checking a category facet pushes category=<id> to the URL (not category_id — that's the API adapter's job)", async () => {
    mockApi();
    renderShopView();

    const checkbox = await screen.findByRole("checkbox", { name: "Toys" });
    await userEvent.click(checkbox);

    await waitFor(() => expect(mockPush).toHaveBeenCalled());
    const [pushedUrl] = mockPush.mock.calls[0]!;
    expect(pushedUrl).toBe("/shop?category=cat-1");
  });

  it("unchecking the currently selected facet clears it", async () => {
    mockSearchParams = new URLSearchParams("category=cat-1");
    mockApi();
    renderShopView();

    const checkbox = await screen.findByRole("checkbox", { name: "Toys" });
    expect(checkbox).toBeChecked();

    await userEvent.click(checkbox);
    await waitFor(() => expect(mockPush).toHaveBeenCalled());
    expect(mockPush).toHaveBeenCalledWith("/shop?");
  });

  it("shows a removable applied-filter chip for an active facet", async () => {
    mockSearchParams = new URLSearchParams("category=cat-1");
    mockApi();
    renderShopView();

    expect(await screen.findByRole("button", { name: /remove toys filter/i })).toBeInTheDocument();
  });

  it("changing sort pushes the new sort value to the URL", async () => {
    mockApi();
    renderShopView();

    const select = await screen.findByLabelText(/sort by/i);
    await userEvent.selectOptions(select, "-price");

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/shop?sort=-price"));
  });

  it("submitting a search commits q to the URL", async () => {
    mockApi();
    renderShopView();

    const searchInput = await screen.findByLabelText(/search products/i);
    await userEvent.type(searchInput, "dragon");
    await userEvent.keyboard("{Enter}");

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/shop?q=dragon"));
  });

  it("clicking Load more fetches the next page and appends it to the grid", async () => {
    mockApi();
    renderShopView();

    await screen.findByRole("link", { name: /Articulated Dragon/ });
    const loadMoreButton = await screen.findByRole("button", { name: /load more/i });
    await userEvent.click(loadMoreButton);

    await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/shop?cursor=token-2"));
  });

  it("shows the empty state when the product list is empty", async () => {
    vi.spyOn(apiClient, "get").mockImplementation(async (path: unknown) => {
      const p = path as string;
      if (p.startsWith("/api/v1/products")) return { items: [], next_cursor: null };
      return { items: [] };
    });
    renderShopView();

    expect(await screen.findByText(/no products match your filters/i)).toBeInTheDocument();
  });

  describe("Batch 3 layout: heading, toolbar and the filter drawer", () => {
    type ChangeListener = (event: { matches: boolean }) => void;
    let mediaListeners: ChangeListener[] = [];

    beforeEach(() => {
      mediaListeners = [];
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: (_type: string, listener: ChangeListener) => mediaListeners.push(listener),
        removeEventListener: (_type: string, listener: ChangeListener) => {
          mediaListeners = mediaListeners.filter((l) => l !== listener);
        },
      })) as unknown as typeof window.matchMedia;
    });

    it("renders one h1 and a labelled search field inside the page header", async () => {
      mockApi();
      renderShopView();

      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(screen.getByRole("heading", { level: 1, name: "Shop" })).toBeInTheDocument();
      expect(screen.getByRole("searchbox", { name: "Search products" })).toBeInTheDocument();
      await screen.findByRole("link", { name: /Articulated Dragon/ });
    });

    it("reports how many products are shown in a status region once loaded (cursor paging has no total)", async () => {
      mockApi();
      renderShopView();

      await screen.findByRole("link", { name: /Articulated Dragon/ });
      expect(screen.getByText(/products? shown/).closest("[role=status]")).toHaveTextContent("1 product shown, more available");
    });

    it("the Filters button opens a labelled modal drawer holding the same live filters, and moves focus into it", async () => {
      mockApi();
      renderShopView();
      const trigger = screen.getByRole("button", { name: /^Filters/ });
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(trigger).toHaveAttribute("aria-haspopup", "dialog");

      await userEvent.click(trigger);

      const drawer = screen.getByRole("dialog", { name: "Filters" });
      expect(drawer).toHaveAttribute("aria-modal", "true");
      expect(trigger).toHaveAttribute("aria-expanded", "true");
      expect(within(drawer).getByRole("button", { name: "Close filters" })).toHaveFocus();
      expect(await within(drawer).findByRole("checkbox", { name: "Toys" })).toBeInTheDocument();
      expect(document.documentElement.style.overflow).toBe("hidden");
    });

    it("ticking a filter in the drawer uses the same handler (pushes the URL) and keeps the drawer open", async () => {
      mockApi();
      renderShopView();
      await userEvent.click(screen.getByRole("button", { name: /^Filters/ }));
      const drawer = screen.getByRole("dialog", { name: "Filters" });

      await userEvent.click(await within(drawer).findByRole("checkbox", { name: "Toys" }));

      expect(mockPush).toHaveBeenCalledWith("/shop?category=cat-1");
      expect(screen.getByRole("dialog", { name: "Filters" })).toBeInTheDocument();
    });

    it("closing and reopening the drawer never resets the filters: they come from the URL", async () => {
      mockSearchParams = new URLSearchParams("category=cat-1");
      mockApi();
      renderShopView();
      // The count is derived from the live options, so it appears once the
      // category list has loaded.
      const trigger = await screen.findByRole("button", { name: "Filters, 1 active" });

      await userEvent.click(trigger);
      expect(await within(screen.getByRole("dialog")).findByRole("checkbox", { name: "Toys" })).toBeChecked();
      await userEvent.click(screen.getByRole("button", { name: "Close filters" }));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();

      await userEvent.click(trigger);
      expect(within(screen.getByRole("dialog")).getByRole("checkbox", { name: "Toys" })).toBeChecked();
      expect(mockPush).not.toHaveBeenCalled();
    });

    it("Escape and Show results both close the drawer and return focus to the trigger", async () => {
      mockApi();
      renderShopView();
      const trigger = screen.getByRole("button", { name: /^Filters/ });

      await userEvent.click(trigger);
      await userEvent.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
      expect(document.documentElement.style.overflow).toBe("");

      await userEvent.click(trigger);
      await userEvent.click(screen.getByRole("button", { name: "Show results" }));
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    });

    it("Clear filters inside the drawer clears every facet through the same handler", async () => {
      mockSearchParams = new URLSearchParams("category=cat-1&material=mat-1");
      mockApi();
      renderShopView();
      await userEvent.click(screen.getByRole("button", { name: /^Filters/ }));
      const drawer = screen.getByRole("dialog");

      await userEvent.click(await within(drawer).findByRole("button", { name: "Clear filters" }));

      expect(mockPush).toHaveBeenCalledWith("/shop?");
    });

    it("the drawer closes itself when the viewport grows to the desktop aside breakpoint", async () => {
      mockApi();
      renderShopView();
      await userEvent.click(screen.getByRole("button", { name: /^Filters/ }));

      act(() => mediaListeners.forEach((listener) => listener({ matches: true })));

      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });
  });
});

describe("ShopView product type filter: All / Physical / Digital file", () => {
  const productCalls = () =>
    vi
      .mocked(apiClient.get)
      .mock.calls.map(([path]) => String(path))
      .filter((path) => path.startsWith("/api/v1/products"));

  it("offers three radio options in order, with All chosen when the URL has no type", async () => {
    mockApi();
    renderShopView();

    const group = await screen.findByRole("group", { name: "Product type" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map((radio) => radio.closest("label")?.textContent)).toEqual(["All", "Physical", "Digital file"]);
    expect(within(group).getByRole("radio", { name: "All" })).toBeChecked();
    expect(within(group).queryByRole("checkbox")).not.toBeInTheDocument();
    // All is the default, not a filter: no chip, and the API is asked for every type.
    expect(screen.queryByRole("button", { name: /Remove All filter/ })).not.toBeInTheDocument();
    await waitFor(() => expect(productCalls().length).toBeGreaterThan(0));
    expect(productCalls().every((path) => !path.includes("type="))).toBe(true);
  });

  it.each([
    ["Physical", "/shop?type=physical"],
    ["Digital file", "/shop?type=stl"],
  ])("choosing %s pushes %s", async (label, url) => {
    mockApi();
    renderShopView();
    await userEvent.click(await screen.findByRole("radio", { name: label }));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith(url));
  });

  it("asks the API for the chosen type and shows it as an applied filter", async () => {
    mockSearchParams = new URLSearchParams("type=physical");
    mockApi();
    renderShopView();

    expect(await screen.findByRole("radio", { name: "Physical" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "All" })).not.toBeChecked();
    expect(screen.getAllByRole("button", { name: "Remove Physical filter" }).length).toBeGreaterThan(0);
    await waitFor(() => expect(productCalls().some((path) => path.includes("type=physical"))).toBe(true));
  });

  it("choosing All drops ?type= and keeps search, category, material, color and sort; paging restarts", async () => {
    mockSearchParams = new URLSearchParams(
      "q=dragon&category=cat-1&material=mat-1&colour=col-1&type=stl&sort=-price&cursor=token-1"
    );
    mockApi();
    renderShopView();

    expect(await screen.findByRole("radio", { name: "Digital file" })).toBeChecked();
    await userEvent.click(screen.getByRole("radio", { name: "All" }));

    expect(mockPush).toHaveBeenCalledTimes(1);
    const pushed = new URLSearchParams(String(mockPush.mock.calls[0]?.[0]).split("?")[1]);
    expect(Object.fromEntries(pushed)).toEqual({
      q: "dragon",
      category: "cat-1",
      material: "mat-1",
      colour: "col-1",
      sort: "-price",
    });
  });

  it("switching type keeps the other filters and clears the cursor", async () => {
    mockSearchParams = new URLSearchParams("q=dragon&category=cat-1&type=physical&cursor=token-1");
    mockApi();
    renderShopView();

    await userEvent.click(await screen.findByRole("radio", { name: "Digital file" }));
    const pushed = new URLSearchParams(String(mockPush.mock.calls[0]?.[0]).split("?")[1]);
    expect(Object.fromEntries(pushed)).toEqual({ q: "dragon", category: "cat-1", type: "stl" });
  });

  it("sends the type with search, every facet and sort, and keeps it when loading more", async () => {
    const [cat, mat, col] = [
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
      "33333333-3333-4333-8333-333333333333",
    ];
    mockSearchParams = new URLSearchParams(
      `q=dragon&category=${cat}&material=${mat}&colour=${col}&type=stl&sort=-price`
    );
    mockApi();
    const products = vi.mocked(apiClient.get).getMockImplementation()!;
    vi.mocked(apiClient.get).mockImplementation(async (path: unknown, ...rest: unknown[]) =>
      String(path).startsWith("/api/v1/categories") ? { items: [{ id: cat, name: "Toys", slug: "toys" }] } : products(path as string, ...(rest as []))
    );
    renderShopView();

    const wanted = { q: "dragon", category_id: cat, material_id: mat, colour_id: col, type: "stl", sort: "-price" };
    await waitFor(() =>
      expect(productCalls().map((path) => Object.fromEntries(new URLSearchParams(path.split("?")[1])))).toContainEqual(wanted)
    );

    await userEvent.click(await screen.findByRole("button", { name: /load more/i }));
    await waitFor(() => expect(productCalls().some((path) => path.includes("cursor=token-1") && path.includes("type=stl"))).toBe(true));
    const pushed = new URLSearchParams(String(mockPush.mock.lastCall?.[0]).split("?")[1]);
    expect(Object.fromEntries(pushed)).toEqual({
      q: "dragon",
      category: cat,
      material: mat,
      colour: col,
      type: "stl",
      sort: "-price",
      cursor: "token-2",
    });
  });

  it("removing the applied type chip goes back to All", async () => {
    mockSearchParams = new URLSearchParams("type=physical&q=lamp");
    mockApi();
    renderShopView();

    await userEvent.click((await screen.findAllByRole("button", { name: "Remove Physical filter" }))[0]!);
    expect(mockPush).toHaveBeenCalledWith("/shop?q=lamp");
  });

  it("treats an unknown ?type= as All and never sends it to the API", async () => {
    mockSearchParams = new URLSearchParams("type=bogus");
    mockApi();
    renderShopView();

    expect(await screen.findByRole("radio", { name: "All" })).toBeChecked();
    await waitFor(() => expect(productCalls().length).toBeGreaterThan(0));
    expect(productCalls().every((path) => !path.includes("type="))).toBe(true);
  });

  it("works the same in the phone drawer, which shows the same choice as the aside", async () => {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    mockSearchParams = new URLSearchParams("type=stl");
    mockApi();
    renderShopView();
    await userEvent.click(screen.getByRole("button", { name: /^Filters/ }));
    const drawer = screen.getByRole("dialog", { name: "Filters" });

    const drawerGroup = within(drawer).getByRole("group", { name: "Product type" });
    expect(within(drawerGroup).getByRole("radio", { name: "Digital file" })).toBeChecked();
    // Both panels are mounted; each keeps its own radio group, so neither steals the other's choice.
    for (const radio of screen.getAllByRole("radio", { name: "Digital file" })) expect(radio).toBeChecked();
    const names = new Set(screen.getAllByRole("radio").map((radio) => radio.getAttribute("name")));
    expect(names.size).toBe(2);

    await userEvent.click(within(drawerGroup).getByRole("radio", { name: "Physical" }));
    expect(mockPush).toHaveBeenCalledWith("/shop?type=physical");
    expect(screen.getByRole("dialog", { name: "Filters" })).toBeInTheDocument();
  });
});
