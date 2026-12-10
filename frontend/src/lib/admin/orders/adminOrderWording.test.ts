import { describe, expect, it } from "vitest";
import {
  adminPaymentMethodLabel,
  describeHistoryActor,
  describePaymentProvider,
  noPaymentText,
} from "./adminOrderPresentation";

describe("admin order wording (walkthrough A4, A5, A8, A9)", () => {
  it("names providers Manual transfer and Cash; mock is a test payment, never 'mock'", () => {
    expect(describePaymentProvider("manual")).toBe("Manual transfer");
    expect(describePaymentProvider("cash")).toBe("Cash");
    expect(describePaymentProvider("mock")).not.toMatch(/mock/i);
  });

  it("uses one payment-method label that matches the provider name", () => {
    expect(adminPaymentMethodLabel("online")).toBe(describePaymentProvider("manual"));
    expect(adminPaymentMethodLabel("cash")).toBe("Cash");
  });

  it("names who acted: the system, the customer, or the admin by email", () => {
    expect(describeHistoryActor(null, null, "c-1")).toBe("System");
    expect(describeHistoryActor("c-1", "c@x.io", "c-1")).toBe("Customer");
    expect(describeHistoryActor("a-1", "owner@bekaa3d.com", "c-1")).toBe("owner@bekaa3d.com");
    expect(describeHistoryActor("a-1", undefined)).toBe("An administrator");
  });

  it("says a cancelled order owes nothing", () => {
    expect(noPaymentText("cancelled")).toBe("No payment due (cancelled)");
    expect(noPaymentText("in_progress")).toBe("No payment recorded yet.");
  });
});
