import { MAIN_COUNTRY_FOR_DIAL_CODE, PHONE_COUNTRY_DIAL_CODES } from "./phoneCountryData";

// ADR-038 d24: every phone input picks a country (Lebanon by default) and
// sends `+<code> <national number>`. The server validates and stores E.164;
// these helpers only split and join what the field shows.

export const DEFAULT_PHONE_COUNTRY = "LB";
const LEBANON_DIAL_CODE = "961";
// Longest national number E.164 allows (14 digits) plus room for separators.
export const PHONE_NATIONAL_MAX = 20;

export interface PhoneCountry {
  iso: string;
  dialCode: string;
  name: string;
  flag: string;
}

export interface PhoneParts {
  country: string;
  national: string;
}

const DIAL_CODES = new Set(Object.values(PHONE_COUNTRY_DIAL_CODES));

export function dialCodeFor(iso: string): string {
  return PHONE_COUNTRY_DIAL_CODES[iso] ?? LEBANON_DIAL_CODE;
}

export function flagFor(iso: string): string {
  return String.fromCodePoint(...[...iso].map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 65));
}

let displayNames: Intl.DisplayNames | null | undefined;

export function countryName(iso: string): string {
  if (displayNames === undefined) {
    try {
      displayNames = new Intl.DisplayNames(["en"], { type: "region" });
    } catch {
      displayNames = null;
    }
  }
  try {
    return displayNames?.of(iso) ?? iso;
  } catch {
    return iso;
  }
}

let cachedCountries: readonly PhoneCountry[] | null = null;

// Lebanon first (the default and most customers), then A to Z by name.
export function phoneCountries(): readonly PhoneCountry[] {
  if (cachedCountries) return cachedCountries;
  const all = Object.entries(PHONE_COUNTRY_DIAL_CODES).map(([iso, dialCode]) => ({
    iso,
    dialCode,
    name: countryName(iso),
    flag: flagFor(iso),
  }));
  all.sort((a, b) => {
    if (a.iso === DEFAULT_PHONE_COUNTRY) return -1;
    if (b.iso === DEFAULT_PHONE_COUNTRY) return 1;
    return a.name.localeCompare(b.name, "en");
  });
  cachedCountries = all;
  return all;
}

export function filterPhoneCountries(countries: readonly PhoneCountry[], query: string): readonly PhoneCountry[] {
  const text = query.trim().toLowerCase();
  if (text === "") return countries;
  const digits = text.replace(/[^0-9]/g, "");
  const wordy = /[a-z]/.test(text);
  return countries.filter(
    (country) =>
      (wordy && (country.name.toLowerCase().includes(text) || country.iso.toLowerCase() === text)) ||
      (!wordy && digits !== "" && country.dialCode.startsWith(digits))
  );
}

function countryForDialCode(code: string, current: string): string {
  if (dialCodeFor(current) === code) return current;
  return (
    MAIN_COUNTRY_FOR_DIAL_CODE[code] ??
    Object.keys(PHONE_COUNTRY_DIAL_CODES).find((iso) => PHONE_COUNTRY_DIAL_CODES[iso] === code) ??
    current
  );
}

function dropLeadingDigits(text: string, count: number): string {
  let seen = 0;
  let index = 0;
  while (index < text.length && seen < count) {
    if (/[0-9]/.test(text.charAt(index))) seen += 1;
    index += 1;
  }
  return text.slice(index).replace(/^[\s.)-]+/, "");
}

// `+33 6 12…` or `0033 6 12…` names its own country; null when it names none
// (no `+`/`00`, or a code no country uses).
export function detectCountry(text: string, current: string = DEFAULT_PHONE_COUNTRY): PhoneParts | null {
  const trimmed = text.trim();
  const prefix = trimmed.startsWith("+") ? 1 : trimmed.startsWith("00") ? 2 : 0;
  if (prefix === 0) return null;
  const rest = trimmed.slice(prefix);
  const digits = rest.replace(/[^0-9]/g, "");
  for (let length = 3; length >= 1; length -= 1) {
    const code = digits.slice(0, length);
    if (code.length === length && DIAL_CODES.has(code)) {
      return { country: countryForDialCode(code, current), national: dropLeadingDigits(rest, length) };
    }
  }
  return null;
}

export function splitPhone(value: string, current: string = DEFAULT_PHONE_COUNTRY): PhoneParts {
  return detectCountry(value, current) ?? { country: current, national: value.trim() };
}

export function joinPhone(parts: PhoneParts): string {
  const national = parts.national.trim();
  return national === "" ? "" : `+${dialCodeFor(parts.country)} ${national}`;
}
