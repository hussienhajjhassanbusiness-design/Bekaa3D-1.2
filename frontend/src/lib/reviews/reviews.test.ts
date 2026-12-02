import { afterEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "@/lib/api/apiClient";
import type { ApiError } from "@/lib/api/ApiError";
import { reviewsApi } from "./reviewsApi";
import { describeReviewError, REVIEW_MESSAGES } from "./useReviews";

afterEach(() => vi.restoreAllMocks());

const http = (status: number, code: string, raw: Record<string, unknown> = {}) =>
  ({ kind: "http", status, code, message: "x", raw: { code, ...raw } }) as ApiError;

describe("reviewsApi", () => {
  it("reads the public list by slug with cursor pages, and the author's list page by page", async () => {
    const get = vi
      .spyOn(apiClient, "get")
      .mockResolvedValueOnce({ items: [], next_cursor: null })
      .mockResolvedValueOnce({ items: [{ id: "r1" }], next_cursor: "c2" })
      .mockResolvedValueOnce({ items: [{ id: "r2" }], next_cursor: null });
    await reviewsApi.listProductReviews("dragon stl", "c1");
    const mine = await reviewsApi.listAllMyReviews();
    expect(get.mock.calls.map((call) => call[0])).toEqual([
      "/api/v1/products/dragon%20stl/reviews?limit=20&cursor=c1",
      "/api/v1/me/reviews?limit=50",
      "/api/v1/me/reviews?limit=50&cursor=c2",
    ]);
    expect(mine.map((review) => review.id)).toEqual(["r1", "r2"]);
  });

  it("writes with CSRF: create, edit and soft delete", async () => {
    const post = vi.spyOn(apiClient, "post").mockResolvedValue({});
    const patch = vi.spyOn(apiClient, "patch").mockResolvedValue({});
    const del = vi.spyOn(apiClient, "del").mockResolvedValue(undefined);
    await reviewsApi.createReview({ product_id: "p1", rating: 5, body: "Great" });
    await reviewsApi.updateReview("r1", { rating: 4, body: null });
    await reviewsApi.deleteReview("r1");
    expect(post).toHaveBeenCalledWith("/api/v1/reviews", { product_id: "p1", rating: 5, body: "Great" }, { csrf: true });
    expect(patch).toHaveBeenCalledWith("/api/v1/reviews/r1", { rating: 4, body: null }, { csrf: true });
    expect(del).toHaveBeenCalledWith("/api/v1/reviews/r1", { csrf: true });
  });
});

describe("describeReviewError", () => {
  it.each([
    [http(409, "REVIEW_ALREADY_EXISTS"), REVIEW_MESSAGES.alreadyExists],
    [http(422, "REVIEW_CONTENT_REJECTED", { reason: "link" }), REVIEW_MESSAGES.link],
    [http(422, "REVIEW_CONTENT_REJECTED", { reason: "profanity" }), REVIEW_MESSAGES.profanity],
    [http(422, "VALIDATION_ERROR"), REVIEW_MESSAGES.invalid],
    [http(404, "NOT_FOUND"), REVIEW_MESSAGES.notFound],
    [http(429, "RATE_LIMITED"), REVIEW_MESSAGES.rateLimited],
    [http(403, "CSRF_INVALID"), REVIEW_MESSAGES.csrf],
    [{ kind: "network", message: "x", raw: undefined } as ApiError, REVIEW_MESSAGES.generic],
  ])("maps %o", (error, message) => {
    expect(describeReviewError(error).message).toBe(message);
  });

  it("flags an unverified account and an expired session", () => {
    expect(describeReviewError(http(403, "EMAIL_VERIFICATION_REQUIRED"))).toMatchObject({ refetchAuth: true });
    expect(describeReviewError(http(401, "AUTH_REQUIRED"))).toMatchObject({ sessionExpired: true });
  });
});
