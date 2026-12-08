import { describe, expect, it } from "vitest";
import { formatHoldPeriod, FULFILLMENT_COPY, PAYMENT_COPY, transferHoldSentence } from "./checkoutCopy";

describe("transfer hold wording", () => {
  it("names the transfer channels as the owner asked", () => {
    expect(PAYMENT_COPY.onlineLabel).toBe("Pay by transfer (Whish or OMT) — we'll contact you.");
  });

  it("says whole days in days and anything else in hours", () => {
    expect(formatHoldPeriod(604800)).toBe("7 days");
    expect(formatHoldPeriod(86400)).toBe("1 day");
    expect(formatHoldPeriod(90000)).toBe("25 hours");
    expect(formatHoldPeriod(3600)).toBe("1 hour");
  });

  it("says nothing for a missing or nonsensical value rather than inventing one", () => {
    expect(formatHoldPeriod(undefined)).toBeNull();
    expect(formatHoldPeriod(0)).toBeNull();
    expect(formatHoldPeriod(Number.NaN)).toBeNull();
    expect(transferHoldSentence(undefined)).toBeNull();
  });

  it("builds the customer sentence", () => {
    expect(transferHoldSentence(604800)).toBe("We hold your order for 7 days.");
  });
});

describe("digital file delivery promise at checkout (ADR-056 d5)", () => {
  it("matches the product page: within 24 hours of confirmed payment", () => {
    expect(FULFILLMENT_COPY.digitalOnly).toMatch(/within 24 hours after your payment is confirmed/);
    expect(FULFILLMENT_COPY.mixedDigital).toMatch(/within 24 hours after your payment is confirmed/);
  });
});
