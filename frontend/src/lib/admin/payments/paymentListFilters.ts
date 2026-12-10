import type { AdminPaymentsQueryParams } from "./adminPaymentTypes";

// The admin Payments page's filters, and the one a link may open it with
// (?awaiting_confirmation=true; the "To do" page, ADR-057).
export type AdminPaymentListFilters = Pick<
  AdminPaymentsQueryParams,
  "status" | "provider" | "late_captured" | "awaiting_confirmation"
>;

// Production has only these two providers (ADR-049); `mock` is never offered.
export const PROVIDER_OPTIONS = [
  ["manual", "Manual transfer"],
  ["cash", "Cash"],
] as const;

export function paymentFiltersFromUrl(params: Pick<URLSearchParams, "get">): AdminPaymentListFilters {
  return params.get("awaiting_confirmation") === "true" ? { awaiting_confirmation: true } : {};
}
