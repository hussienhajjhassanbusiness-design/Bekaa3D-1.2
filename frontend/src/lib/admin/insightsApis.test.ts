import { afterEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "@/lib/api/apiClient";
import { analyticsApi, checkDateRange, formatCents } from "./analytics/analyticsApi";
import { auditLogsApi, describeAuditAction, isUuid } from "./audit/auditLogsApi";
import { adminReviewsApi } from "./reviews/adminReviewsApi";

afterEach(() => vi.restoreAllMocks());

const getPaths = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((call) => call[0]);

describe("adminReviewsApi", () => {
  it("sends exactly the backend's filters", async () => {
    const get = vi.spyOn(apiClient, "get").mockResolvedValue({ items: [], next_cursor: null });
    await adminReviewsApi.listReviews({});
    await adminReviewsApi.listReviews({ hidden: false, rating: 2, verified_purchase: true, cursor: "c1" });
    expect(getPaths(get)).toEqual([
      "/api/v1/admin/reviews",
      "/api/v1/admin/reviews?hidden=false&rating=2&verified_purchase=true&cursor=c1",
    ]);
  });

  it("hides and restores with CSRF; a blank reason is left out, a reason is trimmed", async () => {
    const post = vi.spyOn(apiClient, "post").mockResolvedValue({});
    await adminReviewsApi.hideReview("r 1", "  spam link  ");
    await adminReviewsApi.restoreReview("r1", "   ");
    expect(post).toHaveBeenNthCalledWith(1, "/api/v1/admin/reviews/r%201/hide", { reason: "spam link" }, { csrf: true });
    expect(post).toHaveBeenNthCalledWith(2, "/api/v1/admin/reviews/r1/restore", {}, { csrf: true });
  });
});

describe("auditLogsApi", () => {
  it("lists with only the filters given, and reads one entry", async () => {
    const get = vi.spyOn(apiClient, "get").mockResolvedValue({ items: [], next_cursor: null });
    await auditLogsApi.listAuditLogs({ action: "order.cancelled", entity_type: "", created_after: "2026-12-01T00:00:00.000Z" });
    await auditLogsApi.getAuditLog("a-1");
    expect(getPaths(get)).toEqual([
      "/api/v1/admin/audit-logs?action=order.cancelled&created_after=2026-12-01T00%3A00%3A00.000Z",
      "/api/v1/admin/audit-logs/a-1",
    ]);
  });

  it("names actions in words and checks UUIDs", () => {
    expect(describeAuditAction("custom_request.notes_updated")).toBe("Custom request notes updated");
    expect(isUuid("3d4204de-66ce-4603-bdea-335793a77ff9")).toBe(true);
    expect(isUuid("3d4204de")).toBe(false);
  });
});

describe("analyticsApi", () => {
  it("calls all seven dated and undated reports with the right parameters", async () => {
    const get = vi.spyOn(apiClient, "get").mockResolvedValue({});
    const range = { from: "2026-11-01", to: "2026-11-30" };
    await analyticsApi.overview(range);
    await analyticsApi.revenue(range, "week");
    await analyticsApi.customers({});
    await analyticsApi.stlSales(range);
    await analyticsApi.topRated(5);
    await analyticsApi.wishlist();
    await analyticsApi.recentPurchases("c2");
    expect(getPaths(get)).toEqual([
      "/api/v1/admin/analytics/overview?from=2026-11-01&to=2026-11-30",
      "/api/v1/admin/analytics/revenue?from=2026-11-01&to=2026-11-30&group_by=week",
      "/api/v1/admin/analytics/customers",
      "/api/v1/admin/analytics/stl-sales?from=2026-11-01&to=2026-11-30&limit=10",
      "/api/v1/admin/analytics/top-rated-products?min_reviews=5&limit=10",
      "/api/v1/admin/analytics/wishlist?limit=10",
      "/api/v1/admin/analytics/recent-purchases?cursor=c2&limit=20",
    ]);
  });

  it("checks a date range before asking the server", () => {
    expect(checkDateRange("", "")).toBeNull();
    expect(checkDateRange("2026-11-01", "2026-11-30")).toBeNull();
    expect(checkDateRange("2026-11-30", "2026-11-01")).toMatch(/end date on or after/);
    expect(checkDateRange("2025-01-01", "2026-01-02")).toMatch(/at most 366 days/);
    expect(checkDateRange("2025-01-01", "2025-12-31")).toBeNull();
    expect(formatCents(123456, "USD")).toBe("$1,234.56");
  });
});
