import { describe, it, expect } from "vitest";
import { adaptNotification } from "./notificationAdapter";
import type { NotificationReadDTO, NotificationType } from "./notificationTypes";

// Phase 2 auth/account batch — "Specific event comes from payload.event.
// Unknown event must render safely with a generic fallback. Do not crash
// on an unknown payload event." The backend confirms the payload.event
// registry is currently EMPTY (BACKEND-RESPONSE.md P2-5) — every real
// notification today is, by definition, an "unknown event" from this
// adapter's point of view, so the generic-fallback path is the only path
// that matters in production right now.

function dto(overrides: Partial<NotificationReadDTO> = {}): NotificationReadDTO {
  return {
    id: "n1",
    type: "account",
    payload: {},
    read: false,
    created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

describe("adaptNotification", () => {
  it("words the email usage notice (ADR-058) with the counts", () => {
    const result = adaptNotification(
      dto({ payload: { event: "email.quota_warning", threshold_percent: 80, sent: 800, limit: 1000, period: "2026-12" } }),
    );
    expect(result.title).toBe("Email limit nearly used");
    expect(result.body).toContain("800 of 1000 emails");
    expect(result.body).not.toContain("email.quota_warning");
  });

  it("maps id and read straight through", () => {
    const result = adaptNotification(dto({ id: "n2", read: true }));
    expect(result.id).toBe("n2");
    expect(result.isRead).toBe(true);
  });

  it("maps type straight through", () => {
    expect(adaptNotification(dto({ type: "order" })).type).toBe("order");
  });

  it("never crashes on an empty payload, producing a safe generic title/body", () => {
    const result = adaptNotification(dto({ type: "payment", payload: {} }));
    expect(result.title.length).toBeGreaterThan(0);
    expect(result.body.length).toBeGreaterThan(0);
  });

  it("never crashes when payload.event is present but of an unrecognized type (number, object, array)", () => {
    expect(() => adaptNotification(dto({ payload: { event: 42 } }))).not.toThrow();
    expect(() => adaptNotification(dto({ payload: { event: { nested: true } } }))).not.toThrow();
    expect(() => adaptNotification(dto({ payload: { event: ["a", "b"] } }))).not.toThrow();
  });

  it("never crashes when payload itself is missing expected shape (extra/weird keys)", () => {
    expect(() => adaptNotification(dto({ payload: { unexpected: "shape", nested: { a: 1 } } }))).not.toThrow();
  });

  it("produces distinct, non-empty titles for each of the seven current notification types", () => {
    const types: NotificationType[] = ["account", "order", "payment", "refund", "offer", "download", "custom_request"];
    const titles = types.map((type) => adaptNotification(dto({ type })).title);

    for (const title of titles) {
      expect(title.length).toBeGreaterThan(0);
    }
    expect(new Set(titles).size).toBe(types.length);
  });

  it("falls back to a generic, non-empty title for an unrecognized type string, never a crash", () => {
    const result = adaptNotification(dto({ type: "some_future_type_not_yet_in_the_enum" }));
    expect(result.title.length).toBeGreaterThan(0);
  });

  it("never renders payload content unescaped/as HTML — body stays a plain string", () => {
    const result = adaptNotification(dto({ payload: { event: "<script>alert(1)</script>" } }));
    expect(typeof result.body).toBe("string");
  });

  it("labels the current custom_request type (ADR-030) with its own title, not the generic fallback", () => {
    const result = adaptNotification(dto({ type: "custom_request" }));
    expect(result.title).toBe("Custom request");
    expect(result.body).toBe("You have a new custom request notification.");
    expect(result.type).toBe("custom_request");
  });

  it("uses the generic 'Notification' title for an unknown future type, keeping the type string intact", () => {
    const result = adaptNotification(dto({ type: "brand_new_type", payload: { event: "something_new" } }));
    expect(result.title).toBe("Notification");
    expect(result.type).toBe("brand_new_type");
    expect(result.body.length).toBeGreaterThan(0);
  });

  it("never crashes on an unknown future event under a known type", () => {
    const result = adaptNotification(dto({ type: "custom_request", payload: { event: "future_event_x" } }));
    expect(result.title).toBe("Custom request");
    expect(result.body.length).toBeGreaterThan(0);
  });

  it("passes the real created_at through as createdAt (Batch 5 row timestamp)", () => {
    expect(adaptNotification(dto({ created_at: "2026-11-09T08:15:00Z" })).createdAt).toBe("2026-11-09T08:15:00Z");
  });
});

describe("adaptNotification: readable texts per payload.event (notification-contract.md)", () => {
  it.each([
    ["order", { event: "payment.confirmed", order_id: "o", order_number: "B3D-1" }, "Payment confirmed", "We've confirmed the payment for order B3D-1."],
    ["order", { event: "order.placed", order_number: "B3D-1" }, "Order placed", "Order B3D-1 has been placed."],
    [
      "order",
      { event: "order.awaiting_payment", order_number: "B3D-1", total_cents: 2500, currency: "USD" },
      "We'll contact you to arrange payment",
      "We'll contact you by WhatsApp or phone to arrange payment for order B3D-1 ($25.00).",
    ],
    ["order", { event: "order.shipped", order_number: "B3D-1" }, "Order shipped", "Order B3D-1 is on its way."],
    ["order", { event: "order.cancelled", order_number: "B3D-1", order_cancelled: false }, "Order cancelled", "Some items in order B3D-1 were cancelled."],
    ["order", { event: "order.cancelled", order_number: "B3D-1", order_cancelled: true, message: " Colour discontinued " }, "Order cancelled", "Order B3D-1 was cancelled. Reason: Colour discontinued"],
    ["order", { event: "order.cancelled", order_number: "B3D-1", message: null }, "Order cancelled", "Order B3D-1 was cancelled."],
    ["download", { event: "stl.delivered", order_number: "B3D-1", product_name: "Dragon" }, "Digital file sent", "We've emailed you the digital file for “Dragon” (order B3D-1)."],
    ["offer", { event: "offer.rejected", product_name: "Dragon" }, "Offer declined", "Your offer on “Dragon” was declined."],
    ["refund", { event: "refund.cancelled", order_number: "B3D-1", amount_cents: 500, currency: "USD" }, "Refund cancelled", "A refund of $5.00 on order B3D-1 was cancelled."],
    ["custom_request", { event: "custom_request.submitted", project_title: "Lamp" }, "New custom request", "A customer submitted “Lamp”."],
  ])("%s %o", (type, payload, title, body) => {
    const result = adaptNotification(dto({ type, payload }));
    expect(result.title).toBe(title);
    expect(result.body).toBe(body);
  });

  it("never shows a raw event key, for known or unknown events", () => {
    for (const event of ["order.delivered", "offer.expiring_soon", "brand.new_event", "toString", "__proto__"]) {
      const result = adaptNotification(dto({ type: "order", payload: { event } }));
      expect(`${result.title} ${result.body}`).not.toContain(event);
    }
  });

  it("degrades gracefully when the payload lacks the keys an event usually has", () => {
    const result = adaptNotification(dto({ type: "order", payload: { event: "order.ready_for_pickup", order_number: 42 } }));
    expect(result.body).toBe("Your order is ready for pickup.");
    expect(adaptNotification(dto({ type: "offer", payload: { event: "offer.accepted", agreed_amount_cents: "x" } })).body).toBe(
      "The offer on this product was accepted."
    );
  });
});
