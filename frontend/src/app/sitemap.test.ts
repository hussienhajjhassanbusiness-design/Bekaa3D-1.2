import { describe, it, expect, vi, beforeEach } from "vitest";
import sitemap from "./sitemap";
import { serverApiGet } from "@/lib/catalog/serverCatalog";

vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "bekaa3d.com" }) }));
vi.mock("@/lib/catalog/serverCatalog", () => ({ serverApiGet: vi.fn() }));
const mockedGet = vi.mocked(serverApiGet);

beforeEach(() => {
  mockedGet.mockReset();
  vi.stubEnv("SITE_URL", "https://bekaa3d.com");
});

describe("sitemap.xml", () => {
  it("lists the public pages and every listed product, following the cursor", async () => {
    mockedGet
      .mockResolvedValueOnce({ items: [{ slug: "moon-lamp" }], next_cursor: "c2" })
      .mockResolvedValueOnce({ items: [{ slug: "dragon" }], next_cursor: null });

    const urls = (await sitemap()).map((entry) => entry.url);

    expect(urls).toEqual([
      "https://bekaa3d.com",
      "https://bekaa3d.com/shop",
      "https://bekaa3d.com/about",
      "https://bekaa3d.com/bring-your-idea",
      "https://bekaa3d.com/contact",
      "https://bekaa3d.com/privacy",
      "https://bekaa3d.com/terms",
      "https://bekaa3d.com/shop/moon-lamp",
      "https://bekaa3d.com/shop/dragon",
    ]);
    expect(mockedGet.mock.calls.map(([path]) => path)).toEqual([
      "/api/v1/products?limit=100",
      "/api/v1/products?limit=100&cursor=c2",
    ]);
    expect(urls.some((url) => /\/(admin|account|cart|checkout)/.test(url))).toBe(false);
  });

  it("still lists the public pages when the API cannot be reached", async () => {
    mockedGet.mockResolvedValue(null);
    expect(await sitemap()).toHaveLength(7);
  });
});
