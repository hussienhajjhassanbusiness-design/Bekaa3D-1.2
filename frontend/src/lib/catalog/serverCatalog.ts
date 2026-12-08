import { headers } from "next/headers";
import type { QueryClient } from "@tanstack/react-query";
import { buildProductsSearchParams, productsKeys } from "./productsApi";
import { referenceDataKeys } from "./referenceDataApi";
import type { ProductDetail, ProductPage, ProductsQueryParams } from "./productTypes";

// Server-side reads of the public catalogue, so the first HTML already holds
// products (TanStack Query hydration). Any failure returns null and the page
// falls back to the browser fetch it always did. API_INTERNAL_URL is server-only.
const SERVER_FETCH_TIMEOUT_MS = 2500;

export function internalApiOrigin(): string | null {
  return process.env.API_INTERNAL_URL || null;
}

export async function serverApiGet<T>(path: string): Promise<T | null> {
  const origin = internalApiOrigin();
  if (!origin) {
    return null;
  }
  // The API rate-limits public reads per client IP: pass the visitor's on, so
  // every visitor does not share the frontend container's allowance.
  const forwardedFor = (await headers()).get("x-forwarded-for");
  try {
    const response = await fetch(`${origin}${path}`, {
      cache: "no-store",
      headers: forwardedFor ? { "X-Forwarded-For": forwardedFor } : undefined,
      signal: AbortSignal.timeout(SERVER_FETCH_TIMEOUT_MS),
    });
    return response.ok ? ((await response.json()) as T) : null;
  } catch {
    return null;
  }
}

export async function seedProductList(queryClient: QueryClient, params: ProductsQueryParams): Promise<void> {
  const search = buildProductsSearchParams(params).toString();
  const page = await serverApiGet<ProductPage>(search ? `/api/v1/products?${search}` : "/api/v1/products");
  if (page) {
    queryClient.setQueryData(productsKeys.list(params), { pages: [page], pageParams: [params.cursor] });
  }
}

export async function seedProductDetail(queryClient: QueryClient, slug: string): Promise<void> {
  // encodeURIComponent keeps "." and "..", which the URL would resolve to another route.
  if (slug === "" || slug === "." || slug === "..") {
    return;
  }
  const product = await serverApiGet<ProductDetail>(`/api/v1/products/${encodeURIComponent(slug)}`);
  if (product) {
    queryClient.setQueryData(productsKeys.detail(slug), product);
  }
}

const REFERENCE_PATHS = { categories: "/api/v1/categories", materials: "/api/v1/materials", colours: "/api/v1/colours" };

export async function seedReferenceData(
  queryClient: QueryClient,
  kind: keyof typeof REFERENCE_PATHS
): Promise<void> {
  const page = await serverApiGet<{ items: unknown[] }>(REFERENCE_PATHS[kind]);
  if (page) {
    queryClient.setQueryData(referenceDataKeys[kind](), page.items);
  }
}
