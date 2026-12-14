import { describe, expect, it } from "vitest";
import {
  GOOGLE_ERROR_MESSAGES,
  googleErrorMessage,
  googleReauthHref,
  googleStartHref,
} from "./googleErrors";

describe("googleErrorMessage", () => {
  it("has a plain-words sentence for every code the API can send", () => {
    for (const code of [
      "google_cancelled",
      "google_unverified_email",
      "google_admin_not_allowed",
      "google_account_disabled",
      "google_other_account_linked",
      "google_expired",
      "google_rate_limited",
      "google_unavailable",
      "google_failed",
      "google_reauth_mismatch",
    ]) {
      expect(googleErrorMessage(code), code).toBe(GOOGLE_ERROR_MESSAGES[code]);
      expect(googleErrorMessage(code), code).toMatch(/\w+ \w+ \w+/);
    }
  });

  it("never turns an unknown or hostile value into text", () => {
    for (const value of [null, undefined, "", "other", "constructor", "__proto__", "toString", "<b>x</b>"]) {
      expect(googleErrorMessage(value)).toBeNull();
    }
  });

  it("tells an administrator, in words, to use their password and authenticator", () => {
    expect(googleErrorMessage("google_admin_not_allowed")).toMatch(/password and authenticator code/);
  });
});

describe("googleStartHref / googleReauthHref", () => {
  it("is a link to our own API, with a safe return path only", () => {
    expect(googleStartHref()).toBe("/api/v1/auth/google/start");
    expect(googleStartHref("/")).toBe("/api/v1/auth/google/start");
    expect(googleStartHref("/shop?page=2")).toBe("/api/v1/auth/google/start?returnTo=%2Fshop%3Fpage%3D2");
    expect(googleReauthHref("/account/profile")).toBe("/api/v1/auth/google/reauth?returnTo=%2Faccount%2Fprofile");
  });

  it.each(["//evil.example", "https://evil.example", "/\\evil.example", "javascript:alert(1)", ""])(
    "falls back to the home page for %j",
    (value) => {
      expect(googleStartHref(value)).toBe("/api/v1/auth/google/start");
      expect(googleReauthHref(value)).toBe("/api/v1/auth/google/reauth");
    }
  );
});
