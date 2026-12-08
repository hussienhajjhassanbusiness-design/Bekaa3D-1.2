import { describe, it, expect, vi, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, HydrationBoundary, dehydrate } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { apiClient } from "@/lib/api/apiClient";
import { productsKeys } from "./productsApi";
import { useProducts } from "./useProducts";
import { useProduct } from "./useProduct";

afterEach(() => vi.restoreAllMocks());

// What a server-rendered page hands over (serverCatalog.ts): already-fetched data.
function hydratedWrapper() {
  const server = new QueryClient();
  server.setQueryData(productsKeys.list({ featured: true, limit: 8 }), {
    pages: [{ items: [], next_cursor: null }],
    pageParams: [undefined],
  });
  server.setQueryData(productsKeys.detail("dragon"), { slug: "dragon" });
  const state = dehydrate(server);
  const client = new QueryClient();
  function HydratedWrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>
        <HydrationBoundary state={state}>{children}</HydrationBoundary>
      </QueryClientProvider>
    );
  }
  return HydratedWrapper;
}

describe("catalogue hooks after server rendering", () => {
  it("use the server's data without a second read against the per-IP limit", async () => {
    const get = vi.spyOn(apiClient, "get").mockResolvedValue({ items: [], next_cursor: null });
    const wrapper = hydratedWrapper();

    const list = renderHook(() => useProducts({ featured: true, limit: 8 }), { wrapper });
    const detail = renderHook(() => useProduct("dragon"), { wrapper });

    await waitFor(() => expect(list.result.current.isSuccess).toBe(true));
    expect(detail.result.current.data).toEqual({ slug: "dragon" });
    expect(get).not.toHaveBeenCalled();
  });
});
