import { describe, expect, it } from "vitest";
import { SETTING_COPY } from "./settingCopy";

// Every registry key the backend serves (src/app/platform/domain/settings_registry.py),
// but the hero image, which has its own uploader.
const REGISTRY_KEYS = [
  "accepting_orders",
  "offer_response_window",
  "offer_checkout_window",
  "offer_rejection_cooldown",
  "minimum_offer_percentage",
  "checkout_hold_period",
  "manual_payment_hold_period",
  "unverified_account_purge_period",
  "cash_payment_enabled",
  "cash_max_open_orders",
  "manual_max_open_orders",
  "cash_max_order_total",
  "email_monthly_limit",
  "email_daily_limit",
  "email_warn_percent",
  "pickup_address",
  "pickup_hours",
  "whatsapp_number",
  "security_token_retention_period",
  "session_retention_period",
  "custom_request_attachment_retention",
];

describe("SETTING_COPY", () => {
  it("words every setting the server has", () => {
    expect(Object.keys(SETTING_COPY).sort()).toEqual([...REGISTRY_KEYS].sort());
  });

  it.each(Object.entries(SETTING_COPY))("%s reads as plain words", (_key, copy) => {
    const text = `${copy.label} ${copy.description}`;
    // No error codes, HTTP statuses, ADR numbers, number-format jargon or snake_case names.
    expect(text).not.toMatch(/\b[A-Z]{2,}_[A-Z_]+\b|\b[45]\d\d\b|ADR-\d|E\.164|\b[a-z]+_[a-z_]+\b|seconds/);
    expect(copy.description.length).toBeGreaterThan(0);
  });
});
