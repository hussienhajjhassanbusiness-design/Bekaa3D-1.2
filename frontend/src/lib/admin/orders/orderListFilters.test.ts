import { describe, expect, it } from "vitest";
import { ORDER_STATUS_OPTIONS, filtersFromUrl } from "./orderListFilters";

describe("order list filters (walkthrough A1)", () => {
  it("offers Awaiting payment as a status", () => {
    expect(ORDER_STATUS_OPTIONS[0]).toEqual(["pending_payment", "Awaiting payment"]);
  });

  it("reads ?status= and ?to_start=true, and drops anything unknown", () => {
    expect(filtersFromUrl(new URLSearchParams("status=pending_payment"))).toEqual({ status: "pending_payment" });
    expect(filtersFromUrl(new URLSearchParams("to_start=true"))).toEqual({ to_start: true });
    expect(filtersFromUrl(new URLSearchParams("status=bogus&to_start=1"))).toEqual({});
  });
});
