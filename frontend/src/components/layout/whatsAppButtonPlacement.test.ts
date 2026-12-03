import { describe, it, expect, vi } from "vitest";
import { isFormPage } from "./GlobalWhatsAppButton";

vi.mock("./useAdminChrome", () => ({ useAdminChrome: () => false }));

describe("isFormPage (no floating WhatsApp button)", () => {
  it.each(["/checkout", "/checkout/return", "/register", "/contact", "/bring-your-idea"])("is true on %s", (path) => {
    expect(isFormPage(path)).toBe(true);
  });

  it.each(["/", "/shop", "/shop/moon-lamp", "/cart", "/login", "/account/orders", "/contact-us", "/registered"])(
    "is false on %s",
    (path) => {
      expect(isFormPage(path)).toBe(false);
    }
  );

  it("is false while the route is not known yet", () => {
    expect(isFormPage(null)).toBe(false);
  });
});
