import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Browsers request /favicon.ico regardless of the <link rel="icon">; Next
// serves src/app/favicon.ico there. A valid ICO with the usual tab sizes.
describe("favicon.ico", () => {
  it("is an ICO holding 16, 32 and 48 px images", () => {
    const ico = readFileSync(join(__dirname, "favicon.ico"));
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    const count = ico.readUInt16LE(4);
    const sizes = Array.from({ length: count }, (_, i) => ico.readUInt8(6 + i * 16));
    expect(sizes).toEqual([16, 32, 48]);
  });
});
