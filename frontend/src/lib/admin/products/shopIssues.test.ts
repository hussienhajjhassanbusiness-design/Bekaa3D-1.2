import { describe, expect, it } from "vitest";
import { productShopIssues, type ShopContext } from "./shopIssues";
import type { RawAdminProductDetail } from "./productAdminTypes";

function product(over: Partial<RawAdminProductDetail> = {}): RawAdminProductDetail {
  return {
    id: "p1",
    type: "physical",
    category_id: "c1",
    name: "Vase",
    slug: "vase",
    price: { amount_cents: 1000, currency: "USD" },
    description: null,
    seo_title: null,
    seo_description: null,
    og_image_url: null,
    video_url: null,
    is_visible: true,
    is_featured: false,
    is_available: true,
    material_id: null,
    colour_id: null,
    dimensions: null,
    weight_grams: null,
    production_lead_time_days: null,
    batch_size: null,
    max_quantity_per_line: null,
    purchase_mode: "online_only",
    version: 1,
    average_rating: 0,
    review_count: 0,
    wishlist_count: 0,
    deleted_at: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    images: [],
    ...over,
  };
}

const LIVE: ShopContext = { category: { isArchived: false, isActive: true }, whatsappNumber: "+96170123456" };
const labels = (p: RawAdminProductDetail, ctx: ShopContext = LIVE) => productShopIssues(p, ctx).map((i) => i.label);

describe("productShopIssues", () => {
  it("finds nothing wrong with a visible, available product in a live category", () => {
    expect(labels(product())).toEqual([]);
  });

  it("names a hidden and an archived product", () => {
    expect(labels(product({ is_visible: false }))).toEqual(["Hidden"]);
    expect(labels(product({ deleted_at: "2026-12-02T00:00:00Z" }))).toEqual(["Archived"]);
  });

  it("names the category's state, archived before disabled", () => {
    expect(labels(product(), { ...LIVE, category: { isArchived: false, isActive: false } })).toEqual([
      "Category disabled",
    ]);
    expect(labels(product(), { ...LIVE, category: { isArchived: true, isActive: false } })).toEqual([
      "Category archived",
    ]);
  });

  it("says when a listed product can't be bought", () => {
    expect(labels(product({ is_available: false }))).toEqual(["Marked unavailable: can't be bought"]);
  });

  it("flags WhatsApp-only without a number, and only then", () => {
    const whatsapp = product({ purchase_mode: "whatsapp_only" });
    expect(labels(whatsapp, { ...LIVE, whatsappNumber: null })).toEqual([
      "WhatsApp only, but no WhatsApp number is set",
    ]);
    expect(labels(whatsapp)).toEqual([]);
    expect(labels(product({ purchase_mode: "both" }), { ...LIVE, whatsappNumber: null })).toEqual([]);
  });

  it("lists every reason at once", () => {
    expect(
      labels(product({ is_visible: false, is_available: false }), { ...LIVE, category: { isArchived: true } })
    ).toEqual(["Hidden", "Category archived", "Marked unavailable: can't be bought"]);
  });
});
