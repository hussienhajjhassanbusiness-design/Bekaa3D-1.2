import { apiClient } from "@/lib/api/apiClient";
import { adminRequest } from "@/lib/admin/adminRequest";

// Review moderation, /api/v1/admin/reviews (VS-037, backend
// engagement/api/review_admin.py). Admin boundary: non-admin 404.
//   GET  ?cursor&limit(1-100)&hidden&rating(1-5)&product_id&user_id&verified_purchase
//        -> {items, next_cursor}; soft-deleted reviews never appear.
//   POST /{id}/hide | /{id}/restore {reason?<=500} CSRF -> AdminReviewDetail;
//        409 INVALID_STATE_TRANSITION when already hidden / not hidden.
// The reason is kept only in the audit row.

export interface AdminReviewDTO {
  id: string;
  product_id: string;
  product_slug: string | null;
  user_id: string;
  rating: number;
  body: string | null;
  is_verified_purchase: boolean;
  badge_shown: boolean;
  is_hidden: boolean;
  hidden_at: string | null;
  edited: boolean;
  created_at: string;
  updated_at: string;
}

export interface AdminReviewPageDTO {
  items: AdminReviewDTO[];
  next_cursor: string | null;
}

export interface AdminReviewsQueryParams {
  hidden?: boolean;
  rating?: number;
  verified_purchase?: boolean;
  product_id?: string;
  user_id?: string;
  cursor?: string;
  limit?: number;
}

export const MODERATION_REASON_MAX = 500;

const BASE = "/api/v1/admin/reviews";

function listReviews(params: AdminReviewsQueryParams): Promise<AdminReviewPageDTO> {
  const search = new URLSearchParams();
  if (params.hidden !== undefined) search.set("hidden", String(params.hidden));
  if (params.rating !== undefined) search.set("rating", String(params.rating));
  if (params.verified_purchase !== undefined) search.set("verified_purchase", String(params.verified_purchase));
  if (params.product_id) search.set("product_id", params.product_id);
  if (params.user_id) search.set("user_id", params.user_id);
  if (params.cursor) search.set("cursor", params.cursor);
  if (params.limit !== undefined) search.set("limit", String(params.limit));
  const q = search.toString();
  return adminRequest(() => apiClient.get<AdminReviewPageDTO>(q ? `${BASE}?${q}` : BASE));
}

function moderate(id: string, action: "hide" | "restore", reason: string): Promise<AdminReviewDTO> {
  const trimmed = reason.trim();
  return adminRequest(() =>
    apiClient.post<AdminReviewDTO>(
      `${BASE}/${encodeURIComponent(id)}/${action}`,
      trimmed ? { reason: trimmed } : {},
      { csrf: true }
    )
  );
}

export const adminReviewsApi = {
  listReviews,
  hideReview: (id: string, reason = "") => moderate(id, "hide", reason),
  restoreReview: (id: string, reason = "") => moderate(id, "restore", reason),
};

// Under the user-scoped ["admin"] root (cleared on sign-out / user switch).
export const adminReviewKeys = {
  root: ["admin", "reviews"] as const,
  list: (params: AdminReviewsQueryParams) => [...adminReviewKeys.root, "list", params] as const,
};
