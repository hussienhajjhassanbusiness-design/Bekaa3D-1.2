import { QueryClient, HydrationBoundary, dehydrate } from "@tanstack/react-query";
import { ProductDetailView } from "@/components/catalog/ProductDetailView";
import { seedProductDetail } from "@/lib/catalog/serverCatalog";

export const dynamic = "force-dynamic";

// FVS-014 — `/shop/:slug`. The server fetches the product so the HTML holds
// it; a miss (404, API down) leaves the browser fetch and its not-found state.
export default async function ShopProductPage({ params }: PageProps<"/shop/[slug]">) {
  const { slug } = await params;
  const queryClient = new QueryClient();
  await seedProductDetail(queryClient, slug);
  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <ProductDetailView slug={slug} />
    </HydrationBoundary>
  );
}
