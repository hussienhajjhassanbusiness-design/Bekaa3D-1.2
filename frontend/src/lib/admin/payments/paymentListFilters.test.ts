import { describe, expect, it } from "vitest";
import { PROVIDER_OPTIONS, paymentFiltersFromUrl } from "./paymentListFilters";

describe("payment list filters (walkthrough A2, A4)", () => {
  it("offers only Manual transfer and Cash, never the mock provider", () => {
    expect(PROVIDER_OPTIONS.map(([, label]) => label)).toEqual(["Manual transfer", "Cash"]);
    expect(PROVIDER_OPTIONS.map(([value]) => value)).not.toContain("mock");
  });

  it("opens on the transfers to confirm from the To do link, and ignores anything else", () => {
    expect(paymentFiltersFromUrl(new URLSearchParams("awaiting_confirmation=true"))).toEqual({
      awaiting_confirmation: true,
    });
    expect(paymentFiltersFromUrl(new URLSearchParams("awaiting_confirmation=yes&provider=mock"))).toEqual({});
  });
});
