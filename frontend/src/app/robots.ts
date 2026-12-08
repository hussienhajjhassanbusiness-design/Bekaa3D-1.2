import type { MetadataRoute } from "next";
import { siteUrl } from "@/lib/seo/siteUrl";

export const dynamic = "force-dynamic";

// Private, per-user and form-flow pages are not for search results.
const DISALLOWED_PATHS = [
  "/admin",
  "/account",
  "/cart",
  "/checkout",
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/verify-email",
  "/api/",
];

export default async function robots(): Promise<MetadataRoute.Robots> {
  const origin = await siteUrl();
  return {
    rules: { userAgent: "*", allow: "/", disallow: DISALLOWED_PATHS },
    sitemap: `${origin}/sitemap.xml`,
  };
}
