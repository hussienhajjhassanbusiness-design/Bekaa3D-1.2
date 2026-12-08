import type { MetadataRoute } from "next";
import { serverApiGet } from "@/lib/catalog/serverCatalog";
import type { ProductPage } from "@/lib/catalog/productTypes";
import { siteUrl } from "@/lib/seo/siteUrl";

export const dynamic = "force-dynamic";

// /privacy and /terms are noindex while their text is a placeholder, so not listed.
const PUBLIC_PATHS = ["/", "/shop", "/about", "/bring-your-idea", "/contact"];
const PAGE_SIZE = 100;
// A ceiling so one sitemap request can never walk an unbounded catalogue.
const MAX_PAGES = 20;

async function productSlugs(): Promise<string[]> {
  const slugs: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
    const result: ProductPage | null = await serverApiGet<ProductPage>(`/api/v1/products?limit=${PAGE_SIZE}${query}`);
    if (!result) break;
    slugs.push(...result.items.map((item) => item.slug));
    cursor = result.next_cursor;
    if (!cursor) break;
  }
  return slugs;
}

// The public pages plus every product the storefront lists (hidden or
// deleted products are not in /api/v1/products, so they never appear here).
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const origin = await siteUrl();
  const slugs = await productSlugs();
  return [
    ...PUBLIC_PATHS.map((path) => ({ url: `${origin}${path === "/" ? "" : path}` })),
    ...slugs.map((slug) => ({ url: `${origin}/shop/${encodeURIComponent(slug)}` })),
  ];
}
