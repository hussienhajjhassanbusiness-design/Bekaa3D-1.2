import { describe, expect, it } from "vitest";
import { readyDateLabel, showsTax } from "./orderFormat";

describe("order wording shared by customer, admin and checkout", () => {
  it("names a pickup date 'Estimated ready for pickup from' and anything else 'Estimated dispatch'", () => {
    expect(readyDateLabel("pickup")).toBe("Estimated ready for pickup from");
    expect(readyDateLabel("delivery")).toBe("Estimated dispatch");
    expect(readyDateLabel(null)).toBe("Estimated dispatch");
  });

  it("shows tax only when the server charged some, in either wire or model shape", () => {
    expect(showsTax({ amountCents: 0 })).toBe(false);
    expect(showsTax({ amount_cents: 0 })).toBe(false);
    expect(showsTax({ amountCents: 1 })).toBe(true);
    expect(showsTax({ amount_cents: 150 })).toBe(true);
  });
});
