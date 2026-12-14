import { describe, expect, it } from "vitest";
import { referenceHref, telHref, whatsAppUrl } from "./contactLinks";

describe("contactLinks", () => {
  it("builds wa.me from the E.164 digits without the plus", () => {
    expect(whatsAppUrl("+96171123456")).toBe("https://wa.me/96171123456");
    expect(whatsAppUrl("+961 71 123 456")).toBe("https://wa.me/96171123456");
    expect(whatsAppUrl("")).toBeNull();
  });

  it("builds a tel: link keeping the plus", () => {
    expect(telHref("+96171123456")).toBe("tel:+96171123456");
    expect(telHref("")).toBeNull();
  });

  it("links a reference only when it starts with https://", () => {
    expect(referenceHref("https://whish.money/t/1")).toBe("https://whish.money/t/1");
    for (const text of ["WH-123", "http://whish.money/t/1", "javascript:alert(1)", " https://x.y", "HTTPS://x.y", "https://"]) {
      expect(referenceHref(text)).toBeNull();
    }
  });
});
