import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { productsKeys } from "./productsApi";
import { referenceDataKeys } from "./referenceDataApi";
import { seedProductDetail, seedProductList, seedReferenceData, serverApiGet } from "./serverCatalog";

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }),
}));

const PAGE = { items: [{ id: "p1", slug: "dragon" }], next_cursor: null };
const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubEnv("API_INTERNAL_URL", "http://api:8000");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function ok(body: unknown) {
  return { ok: true, json: async () => body } as Response;
}

describe("serverCatalog", () => {
  it("reads the internal API, uncached, passing the visitor's IP on for its per-IP limit", async () => {
    fetchMock.mockResolvedValue(ok(PAGE));

    await expect(serverApiGet("/api/v1/products")).resolves.toEqual(PAGE);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://api:8000/api/v1/products");
    expect(init).toMatchObject({ cache: "no-store", headers: { "X-Forwarded-For": "203.0.113.7" } });
  });

  it("fetches nothing without API_INTERNAL_URL, so the browser fetch stays the only one", async () => {
    vi.stubEnv("API_INTERNAL_URL", "");
    await expect(serverApiGet("/api/v1/products")).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["an error status", () => fetchMock.mockResolvedValue({ ok: false, json: async () => ({}) } as Response)],
    ["a network failure", () => fetchMock.mockRejectedValue(new Error("down"))],
  ])("seeds nothing on %s", async (_label, arrange) => {
    arrange();
    const queryClient = new QueryClient();
    await seedProductList(queryClient, { featured: true, limit: 8 });
    await seedProductDetail(queryClient, "dragon");
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
  });

  it("seeds the same query keys the client hooks read", async () => {
    const queryClient = new QueryClient();
    fetchMock.mockResolvedValueOnce(ok(PAGE));
    await seedProductList(queryClient, { featured: true, limit: 8 });
    expect(fetchMock.mock.calls[0]![0]).toBe("http://api:8000/api/v1/products?featured=true&limit=8");
    expect(queryClient.getQueryData(productsKeys.list({ limit: 8, featured: true }))).toEqual({
      pages: [PAGE],
      pageParams: [undefined],
    });

    fetchMock.mockResolvedValueOnce(ok({ id: "p1", slug: "dragon" }));
    await seedProductDetail(queryClient, "dragon");
    expect(queryClient.getQueryData(productsKeys.detail("dragon"))).toEqual({ id: "p1", slug: "dragon" });

    fetchMock.mockResolvedValueOnce(ok({ items: [{ id: "c1", name: "Toys", slug: "toys" }] }));
    await seedReferenceData(queryClient, "categories");
    expect(queryClient.getQueryData(referenceDataKeys.categories())).toEqual([{ id: "c1", name: "Toys", slug: "toys" }]);
  });

  it.each([".", ".."])("never fetches a dot-segment slug (%s), which would resolve to another route", async (slug) => {
    const queryClient = new QueryClient();
    await seedProductDetail(queryClient, slug);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
