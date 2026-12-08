import { describe, it, expect } from "vitest";
import { toProductsQueryParams } from "./shopQueryAdapter";
import type { ShopUrlState } from "./shopUrlState";

const CAT = "3f1c2b4a-5d6e-4f70-8a9b-0c1d2e3f4a5b";
const MAT = "4a5b6c7d-8e9f-4a0b-9c1d-2e3f4a5b6c7d";
const COL = "5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e";

function urlState(overrides: Partial<ShopUrlState> = {}): ShopUrlState {
  return { category: [], material: [], colour: [], type: [], sort: null, q: "", promotion: null, cursor: null, ...overrides };
}

describe("toProductsQueryParams", () => {
  it("maps an empty URL state to empty query params", () => {
    expect(toProductsQueryParams(urlState())).toEqual({});
  });

  it("maps the one selected category value to category_id — never the plural 'category' key", () => {
    const params = toProductsQueryParams(urlState({ category: [CAT] }));
    expect(params).toEqual({ category_id: CAT });
  });

  it("passes a known product type through as `type` and ignores anything else", () => {
    expect(toProductsQueryParams(urlState({ type: ["stl"] }))).toEqual({ type: "stl" });
    expect(toProductsQueryParams(urlState({ type: ["physical"] }))).toEqual({ type: "physical" });
    expect(toProductsQueryParams(urlState({ type: ["digital"] }))).toEqual({});
  });

  it("maps material and colour the same way", () => {
    const params = toProductsQueryParams(urlState({ material: [MAT], colour: [COL] }));
    expect(params).toEqual({ material_id: MAT, colour_id: COL });
  });

  it("passes q through unchanged", () => {
    expect(toProductsQueryParams(urlState({ q: "dragon" }))).toEqual({ q: "dragon" });
  });

  it("passes a recognized sort value through unchanged", () => {
    expect(toProductsQueryParams(urlState({ sort: "-price" }))).toEqual({ sort: "-price" });
  });

  it("omits an unrecognized sort value rather than sending a value the backend would reject", () => {
    expect(toProductsQueryParams(urlState({ sort: "most-downloaded" }))).toEqual({});
  });

  it("passes cursor through unchanged, still opaque", () => {
    expect(toProductsQueryParams(urlState({ cursor: "opaque-token" }))).toEqual({ cursor: "opaque-token" });
  });

  it("combines every set field", () => {
    const params = toProductsQueryParams(
      urlState({ category: [CAT], q: "dragon", sort: "-created_at", cursor: "tok" })
    );
    expect(params).toEqual({ category_id: CAT, q: "dragon", sort: "-created_at", cursor: "tok" });
  });

  it("ignores a category, material, colour or promotion that is not a UUID (the API would answer 422)", () => {
    expect(
      toProductsQueryParams(urlState({ category: ["toys"], material: ["pla"], colour: ["1"], promotion: "x", q: "cat" }))
    ).toEqual({ q: "cat" });
  });

  it("ignores a well-formed category that is not among the live categories once they are known", () => {
    expect(toProductsQueryParams(urlState({ category: [CAT] }), new Set([MAT]))).toEqual({});
    expect(toProductsQueryParams(urlState({ category: [CAT] }), new Set([CAT]))).toEqual({ category_id: CAT });
  });
});
