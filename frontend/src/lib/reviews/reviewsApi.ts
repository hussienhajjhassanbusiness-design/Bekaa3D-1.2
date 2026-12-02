import { apiClient } from "@/lib/api/apiClient";
import { authenticatedRequest } from "@/lib/auth/authenticatedRequest";

// VS-036 (BACKEND-RESPONSE "Reviews and the Verified Purchase badge";
// openapi.json ReviewPage, MyReviewPage, ReviewCreate, ReviewUpdate). There is
// no author field: the UI says "Customer" or "Verified buyer".

export interface PublicReviewDTO {
  id: string;
  rating: number;
  body: string | null;
  is_verified_purchase: boolean;
  created_at: string;
  edited: boolean;
}

export interface MyReviewDTO extends PublicReviewDTO {
  product_id: string;
  // Null once the product is deleted; the review can still be edited.
  product_slug: string | null;
  is_hidden: boolean;
}

export interface ReviewPageDTO<T> {
  items: T[];
  next_cursor: string | null;
}

export interface ReviewCreateDTO {
  product_id: string;
  rating: number;
  body?: string | null;
}

// At least one field; `body: null` clears the text.
export interface ReviewUpdateDTO {
  rating?: number;
  body?: string | null;
}

export const REVIEW_PAGE_SIZE = 20;
export const MY_REVIEWS_PAGE_SIZE = 50;
export const MY_REVIEWS_MAX_PAGES = 20;
export const MAX_REVIEW_BODY = 2000;

function listProductReviews(slug: string, cursor?: string): Promise<ReviewPageDTO<PublicReviewDTO>> {
  const search = new URLSearchParams({ limit: String(REVIEW_PAGE_SIZE) });
  if (cursor) search.set("cursor", cursor);
  return apiClient.get(`/api/v1/products/${encodeURIComponent(slug)}/reviews?${search.toString()}`);
}

function listMyReviewsPage(cursor?: string): Promise<ReviewPageDTO<MyReviewDTO>> {
  const search = new URLSearchParams({ limit: String(MY_REVIEWS_PAGE_SIZE) });
  if (cursor) search.set("cursor", cursor);
  return authenticatedRequest(() => apiClient.get(`/api/v1/me/reviews?${search.toString()}`));
}

// One live review per product, so the whole list stays small; bounded anyway.
async function listAllMyReviews(): Promise<MyReviewDTO[]> {
  const items: MyReviewDTO[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MY_REVIEWS_MAX_PAGES; page++) {
    const result = await listMyReviewsPage(cursor);
    items.push(...result.items);
    if (!result.next_cursor) break;
    cursor = result.next_cursor;
  }
  return items;
}

function createReview(body: ReviewCreateDTO): Promise<PublicReviewDTO> {
  return authenticatedRequest(() => apiClient.post<PublicReviewDTO>("/api/v1/reviews", body, { csrf: true }));
}

function updateReview(reviewId: string, body: ReviewUpdateDTO): Promise<PublicReviewDTO> {
  return authenticatedRequest(() =>
    apiClient.patch<PublicReviewDTO>(`/api/v1/reviews/${encodeURIComponent(reviewId)}`, body, { csrf: true })
  );
}

function deleteReview(reviewId: string): Promise<void> {
  return authenticatedRequest(() =>
    apiClient.del<void>(`/api/v1/reviews/${encodeURIComponent(reviewId)}`, { csrf: true })
  );
}

export const reviewsApi = {
  listProductReviews,
  listMyReviewsPage,
  listAllMyReviews,
  createReview,
  updateReview,
  deleteReview,
};

export const reviewKeys = {
  root: ["reviews"] as const,
  product: (slug: string) => [...reviewKeys.root, "product", slug] as const,
  // User-scoped: cleared on sign-out (userScopedQueries.ts).
  mineRoot: ["my-reviews"] as const,
  mine: () => [...reviewKeys.mineRoot, "all"] as const,
};
