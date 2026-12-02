import { apiClient } from "@/lib/api/apiClient";
import { adminRequest } from "@/lib/admin/adminRequest";

// Admin analytics, /api/v1/admin/analytics/* (VS-040, SRS 27.1). Read only.
// from/to here are inclusive Beirut DATES (YYYY-MM-DD; default the last 30
// days); a bad range is 400 INVALID_DATE_RANGE (to before from, over 366
// days). The Bring Your Idea funnel is the exception: full timestamps with a
// UTC offset, `to` exclusive (customRequestsAdminApi.getFunnel).
// Money is integer cents in the response's `currency`.

export interface StreamCents {
  physical_cents: number;
  stl_cents: number;
  total_cents: number;
}

export interface AnalyticsOverviewDTO {
  from: string;
  to: string;
  timezone: string;
  currency: string;
  net: StreamCents;
  paid_orders: number;
  buyers: number;
  new_customers: number;
  pending_offers: { awaiting_admin: number; awaiting_customer: number; accepted: number; total: number };
  stl_lines_awaiting_delivery: number;
}

export type RevenueGroupBy = "day" | "week" | "month";

export interface RevenueAnalyticsDTO {
  from: string;
  to: string;
  timezone: string;
  currency: string;
  group_by: RevenueGroupBy;
  buckets: { start: string; net: StreamCents }[];
  totals: { gross: StreamCents; refunded: StreamCents; net: StreamCents; paid_orders: number; paid_lines: number };
  unattributed_chargeback_excess_cents: number;
}

export interface CustomerAnalyticsDTO {
  from: string;
  to: string;
  timezone: string;
  currency: string;
  registered_customers: number;
  new_customers: number;
  buyers: number;
  repeat_buyers: number;
  net_per_buyer_cents: number | null;
}

export interface StlSalesDTO {
  from: string;
  to: string;
  timezone: string;
  currency: string;
  stl_lines_awaiting_delivery: number;
  items: {
    product_id: string;
    name: string;
    slug: string | null;
    units: number;
    lines: number;
    net_cents: number;
    awaiting_delivery: number;
  }[];
}

export interface TopRatedProductsDTO {
  items: {
    product_id: string;
    name: string;
    slug: string;
    type: "physical" | "stl";
    average_rating: string;
    review_count: number;
    is_visible: boolean;
  }[];
}

export interface WishlistAnalyticsDTO {
  total_active: number;
  most_wishlisted: { product_id: string; name: string; slug: string; wishlist_count: number }[];
}

export interface RecentPurchaseDTO {
  order_id: string;
  order_number: string;
  user_id: string;
  paid_at: string;
  payment_method: "online" | "cash";
  paid_lines: number;
  gross: StreamCents;
  refunded_cents: number;
  net_cents: number;
}

export interface RecentPurchasePageDTO {
  items: RecentPurchaseDTO[];
  next_cursor: string | null;
}

export interface DateRangeParams {
  from?: string;
  to?: string;
}

const BASE = "/api/v1/admin/analytics";

function get<T>(path: string, params: Record<string, string | number | undefined>): Promise<T> {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const q = search.toString();
  return adminRequest(() => apiClient.get<T>(q ? `${BASE}${path}?${q}` : `${BASE}${path}`));
}

export const analyticsApi = {
  overview: (range: DateRangeParams) => get<AnalyticsOverviewDTO>("/overview", { ...range }),
  revenue: (range: DateRangeParams, groupBy: RevenueGroupBy) =>
    get<RevenueAnalyticsDTO>("/revenue", { ...range, group_by: groupBy }),
  customers: (range: DateRangeParams) => get<CustomerAnalyticsDTO>("/customers", { ...range }),
  stlSales: (range: DateRangeParams, limit = 10) => get<StlSalesDTO>("/stl-sales", { ...range, limit }),
  topRated: (minReviews: number, limit = 10) =>
    get<TopRatedProductsDTO>("/top-rated-products", { min_reviews: minReviews, limit }),
  wishlist: (limit = 10) => get<WishlistAnalyticsDTO>("/wishlist", { limit }),
  recentPurchases: (cursor?: string, limit = 20) =>
    get<RecentPurchasePageDTO>("/recent-purchases", { cursor, limit }),
};

export const analyticsKeys = {
  root: ["admin", "analytics"] as const,
  overview: (r: DateRangeParams) => [...analyticsKeys.root, "overview", r] as const,
  revenue: (r: DateRangeParams, g: RevenueGroupBy) => [...analyticsKeys.root, "revenue", r, g] as const,
  customers: (r: DateRangeParams) => [...analyticsKeys.root, "customers", r] as const,
  stlSales: (r: DateRangeParams) => [...analyticsKeys.root, "stl-sales", r] as const,
  topRated: (minReviews: number) => [...analyticsKeys.root, "top-rated", minReviews] as const,
  wishlist: () => [...analyticsKeys.root, "wishlist"] as const,
  recentPurchases: (cursor?: string) => [...analyticsKeys.root, "recent-purchases", cursor ?? null] as const,
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SPAN_DAYS = 366;

// A courtesy check before asking the server, which decides (400 INVALID_DATE_RANGE).
export function checkDateRange(from: string, to: string): string | null {
  if ((from && !DATE.test(from)) || (to && !DATE.test(to))) return "Enter full dates.";
  if (from && to) {
    if (to < from) return "Choose an end date on or after the start date.";
    const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
    if (days + 1 > MAX_SPAN_DAYS) return `Choose a range of at most ${MAX_SPAN_DAYS} days.`;
  }
  return null;
}

export function formatCents(cents: number, currency: string): string {
  return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(cents / 100);
}
