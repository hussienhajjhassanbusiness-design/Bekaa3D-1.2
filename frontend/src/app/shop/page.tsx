import { QueryClient, HydrationBoundary, dehydrate } from "@tanstack/react-query";
import { ShopView } from "@/components/catalog/ShopView";
import { parseShopUrlState } from "@/lib/catalog/shopUrlState";
import { toProductsQueryParams } from "@/lib/catalog/shopQueryAdapter";
import { seedProductList, seedReferenceData } from "@/lib/catalog/serverCatalog";

export const dynamic = "force-dynamic";

function toUrlSearchParams(raw: Record<string, string | string[] | undefined>): URLSearchParams {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) search.append(key, item);
  }
  return search;
}

// FVS-013 — `/shop`. The server fetches the first page for the URL's filters
// with the same params ShopView derives, so the HTML holds the products.
// Rendered per request, so ShopView's useSearchParams needs no Suspense boundary.
export default async function ShopPage({ searchParams }: PageProps<"/shop">) {
  const params = toProductsQueryParams(parseShopUrlState(toUrlSearchParams(await searchParams)));
  const queryClient = new QueryClient();
  await Promise.all([
    seedProductList(queryClient, params),
    seedReferenceData(queryClient, "categories"),
    seedReferenceData(queryClient, "materials"),
    seedReferenceData(queryClient, "colours"),
  ]);
  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <ShopView />
    </HydrationBoundary>
  );
}
