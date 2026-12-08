import { describe, it, expect, vi, afterEach } from "vitest";
import robots from "./robots";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "bekaa3d.com", "x-forwarded-proto": "https" }) }));

afterEach(() => vi.unstubAllEnvs());

describe("robots.txt", () => {
  it("allows the storefront, keeps private and form-flow pages out, and names the sitemap", async () => {
    vi.stubEnv("SITE_URL", "https://bekaa3d.com/");
    const result = await robots();
    expect(result.sitemap).toBe("https://bekaa3d.com/sitemap.xml");
    const rule = Array.isArray(result.rules) ? result.rules[0]! : result.rules;
    expect(rule).toMatchObject({ userAgent: "*", allow: "/" });
    expect(rule.disallow).toEqual(expect.arrayContaining(["/admin", "/account", "/cart", "/checkout", "/api/"]));
    expect(rule.disallow).not.toContain("/shop");
  });

  it("falls back to the request's own origin without SITE_URL", async () => {
    vi.stubEnv("SITE_URL", "");
    expect((await robots()).sitemap).toBe("https://bekaa3d.com/sitemap.xml");
  });
});
