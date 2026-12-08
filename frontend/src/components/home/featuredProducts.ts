import type { ProductsQueryParams } from "@/lib/catalog/productTypes";

// Shared by the server prefetch (app/page.tsx) and the client section, so both use one query key.
export const FEATURED_PRODUCTS_PARAMS: ProductsQueryParams = { featured: true, limit: 8 };
