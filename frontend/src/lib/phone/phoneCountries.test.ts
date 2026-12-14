import { describe, expect, it } from "vitest";
import { PHONE_COUNTRY_DIAL_CODES } from "./phoneCountryData";
import {
  DEFAULT_PHONE_COUNTRY,
  detectCountry,
  filterPhoneCountries,
  joinPhone,
  phoneCountries,
  splitPhone,
} from "./phoneCountries";

describe("phoneCountries", () => {
  it("lists every country the backend validates, Lebanon first", () => {
    const countries = phoneCountries();
    expect(countries).toHaveLength(Object.keys(PHONE_COUNTRY_DIAL_CODES).length);
    expect(countries.length).toBeGreaterThan(240);
    expect(countries[0]).toMatchObject({ iso: "LB", dialCode: "961", name: "Lebanon" });
    expect(DEFAULT_PHONE_COUNTRY).toBe("LB");
    expect(new Set(countries.map((c) => c.iso)).size).toBe(countries.length);
  });

  it("searches by name, ISO code or dial code", () => {
    const all = phoneCountries();
    expect(filterPhoneCountries(all, "fran").map((c) => c.iso)).toContain("FR");
    expect(filterPhoneCountries(all, "ae").map((c) => c.iso)).toContain("AE");
    expect(filterPhoneCountries(all, "+961").map((c) => c.iso)).toEqual(["LB"]);
    expect(filterPhoneCountries(all, "44").map((c) => c.iso)).toEqual(expect.arrayContaining(["GB", "GG", "IM", "JE"]));
    expect(filterPhoneCountries(all, "zzzz")).toEqual([]);
    expect(filterPhoneCountries(all, "  ")).toBe(all);
  });
});

describe("splitPhone / joinPhone", () => {
  it("joins the picked country's code to the typed national number", () => {
    expect(joinPhone({ country: "LB", national: " 03 123 456 " })).toBe("+961 03 123 456");
    expect(joinPhone({ country: "FR", national: "6 12 34 56 78" })).toBe("+33 6 12 34 56 78");
    expect(joinPhone({ country: "FR", national: "   " })).toBe("");
  });

  it("splits a stored E.164 number back into country and national number", () => {
    expect(splitPhone("+9613123456")).toEqual({ country: "LB", national: "3123456" });
    expect(splitPhone("+33612345678")).toEqual({ country: "FR", national: "612345678" });
    expect(splitPhone("+447911123456")).toEqual({ country: "GB", national: "7911123456" });
    expect(splitPhone("+12025550143")).toEqual({ country: "US", national: "2025550143" });
    expect(splitPhone("")).toEqual({ country: "LB", national: "" });
  });

  it("keeps a picked country that shares its calling code", () => {
    expect(splitPhone("+1 416 555 0123", "CA")).toEqual({ country: "CA", national: "416 555 0123" });
  });

  it("round-trips: what it joins, it splits the same way", () => {
    for (const parts of [
      { country: "LB", national: "71 123 456" },
      { country: "AE", national: "50 123 4567" },
      { country: "DE", national: "1512 3456789" },
    ]) {
      expect(splitPhone(joinPhone(parts))).toEqual(parts);
    }
  });

  it("reads a pasted international number, with + or 00, and nothing else", () => {
    expect(detectCountry("+33 6 12 34 56 78", "LB")).toEqual({ country: "FR", national: "6 12 34 56 78" });
    expect(detectCountry("0044 7911 123456", "LB")).toEqual({ country: "GB", national: "7911 123456" });
    expect(detectCountry("+961-3-123456", "FR")).toEqual({ country: "LB", national: "3-123456" });
    expect(detectCountry("03 123 456", "LB")).toBeNull();
    expect(detectCountry("+", "LB")).toBeNull();
    expect(detectCountry("+999", "LB")).toBeNull();
  });
});
