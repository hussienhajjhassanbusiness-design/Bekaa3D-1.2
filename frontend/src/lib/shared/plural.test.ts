import { describe, expect, it } from "vitest";
import { plural } from "./plural";

describe("plural", () => {
  it("uses the singular for exactly one", () => {
    expect(plural(1, "review")).toBe("1 review");
  });

  it("uses the plural for zero and for many", () => {
    expect(plural(0, "review")).toBe("0 reviews");
    expect(plural(3, "review")).toBe("3 reviews");
  });

  it("takes an irregular plural", () => {
    expect(plural(2, "wishlist entry", "wishlist entries")).toBe("2 wishlist entries");
    expect(plural(1, "wishlist entry", "wishlist entries")).toBe("1 wishlist entry");
  });
});
