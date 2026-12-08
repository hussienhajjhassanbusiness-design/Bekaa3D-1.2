import { headers } from "next/headers";

// The public origin for robots.txt and sitemap.xml: SITE_URL at runtime
// (docker-compose.prod.yml), else the origin the request arrived on.
export async function siteUrl(): Promise<string> {
  const configured = process.env.SITE_URL?.replace(/\/+$/, "");
  if (configured) {
    return configured;
  }
  const incoming = await headers();
  const host = incoming.get("x-forwarded-host") ?? incoming.get("host") ?? "localhost:3000";
  const proto = incoming.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}
