import { afterEach, describe, expect, it } from "vitest";
import { savePendingReturnTo, takePendingReturnTo } from "./pendingReturnTo";

afterEach(() => window.localStorage.clear());

describe("pending returnTo", () => {
  it("keeps a safe path until it is taken once", () => {
    savePendingReturnTo("/shop/dragon");
    expect(takePendingReturnTo()).toBe("/shop/dragon");
    expect(takePendingReturnTo()).toBeNull();
  });

  it("never stores or returns an unsafe or empty destination", () => {
    savePendingReturnTo("https://evil.example");
    expect(takePendingReturnTo()).toBeNull();
    savePendingReturnTo("/");
    expect(takePendingReturnTo()).toBeNull();
    window.localStorage.setItem("bekaa3d.pendingReturnTo", "//evil.example");
    expect(takePendingReturnTo()).toBeNull();
  });

  it("a later sign-up without a destination clears an older one", () => {
    savePendingReturnTo("/shop/dragon");
    savePendingReturnTo(null);
    expect(takePendingReturnTo()).toBeNull();
  });
});
