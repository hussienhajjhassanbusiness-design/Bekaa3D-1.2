import type { AdminOrdersQueryParams } from "./adminOrderTypes";

// The admin Orders page's filters, and the ones a link may open it with
// (?status=, ?to_start=true; the "To do" page, ADR-057).

export const ORDER_STATUS_OPTIONS = [
  ["pending_payment", "Awaiting payment"],
  ["in_progress", "In progress"],
  ["completed", "Completed"],
  ["partially_refunded", "Partially refunded"],
  ["refunded", "Refunded"],
  ["cancelled", "Cancelled"],
] as const;

export type AdminOrderListFilters = Pick<
  AdminOrdersQueryParams,
  "status" | "fulfillment_method" | "payment_method" | "payment_due" | "to_start"
>;

const STATUS_VALUES: readonly string[] = ORDER_STATUS_OPTIONS.map(([value]) => value);

export function filtersFromUrl(params: Pick<URLSearchParams, "get">): AdminOrderListFilters {
  const filters: AdminOrderListFilters = {};
  const status = params.get("status");
  if (status && STATUS_VALUES.includes(status)) filters.status = status as AdminOrderListFilters["status"];
  if (params.get("to_start") === "true") filters.to_start = true;
  return filters;
}
