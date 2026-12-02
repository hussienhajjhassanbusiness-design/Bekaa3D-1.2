import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiError } from "@/lib/api/ApiError";
import { readProblemString } from "@/lib/api/problemExtensions";
import { useAuth } from "@/lib/auth/AuthProvider";
import { productsKeys } from "@/lib/catalog/productsApi";
import { reviewKeys, reviewsApi, type MyReviewDTO, type ReviewCreateDTO, type ReviewUpdateDTO } from "./reviewsApi";

export function useProductReviews(slug: string) {
  return useInfiniteQuery({
    queryKey: reviewKeys.product(slug),
    queryFn: ({ pageParam }: { pageParam: string | undefined }) => reviewsApi.listProductReviews(slug, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.next_cursor ?? undefined,
    retry: false,
  });
}

export function useMyReviews() {
  const { user } = useAuth();
  return useQuery<MyReviewDTO[], ApiError>({
    queryKey: reviewKeys.mine(),
    queryFn: () => reviewsApi.listAllMyReviews(),
    enabled: Boolean(user),
    retry: false,
  });
}

export type ReviewWrite =
  | { kind: "create"; body: ReviewCreateDTO }
  | { kind: "update"; reviewId: string; body: ReviewUpdateDTO }
  | { kind: "delete"; reviewId: string };

// Every write changes the public list, the author's list and the product's
// average_rating / review_count, so all three are re-read.
export function useReviewWrite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (write: ReviewWrite): Promise<unknown> => {
      if (write.kind === "create") return reviewsApi.createReview(write.body);
      if (write.kind === "update") return reviewsApi.updateReview(write.reviewId, write.body);
      return reviewsApi.deleteReview(write.reviewId);
    },
    retry: false,
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: reviewKeys.root }),
        queryClient.invalidateQueries({ queryKey: reviewKeys.mineRoot }),
        queryClient.invalidateQueries({ queryKey: productsKeys.root }),
      ]),
  });
}

export const REVIEW_MESSAGES = {
  generic: "We couldn't save your review. Please try again.",
  deleteFailed: "We couldn't delete your review. Please try again.",
  csrf: "Unable to verify your session. Please refresh the page and try again.",
  verifyEmail: "Verify your email address to write a review.",
  sessionExpired: "Your session has expired. Please sign in again.",
  notFound: "This review or product is no longer available.",
  alreadyExists: "You've already reviewed this product. Edit or delete your review instead.",
  link: "Reviews can't contain links or web addresses. Check for a missing space after a full stop, or leave out file names.",
  profanity: "Please remove the offensive language from your review.",
  invalid: "Check your rating and review text, then try again.",
  rateLimited: "Too many review changes. Please wait a while and try again.",
  loadFailed: "We couldn't load the reviews. Please try again.",
  ratingRequired: "Choose a rating from 1 to 5 stars.",
} as const;

export interface ReviewErrorOutcome {
  message: string;
  refetchAuth: boolean;
  sessionExpired: boolean;
}

export function describeReviewError(error: unknown, fallback: string = REVIEW_MESSAGES.generic): ReviewErrorOutcome {
  const outcome = (message: string, extra: Partial<ReviewErrorOutcome> = {}): ReviewErrorOutcome => ({
    message,
    refetchAuth: false,
    sessionExpired: false,
    ...extra,
  });
  const e = error as ApiError | undefined;
  if (e?.kind === "csrf") return outcome(REVIEW_MESSAGES.csrf);
  if (e?.kind !== "http") return outcome(fallback);
  switch (`${e.status} ${e.code ?? ""}`) {
    case "403 CSRF_INVALID":
      return outcome(REVIEW_MESSAGES.csrf);
    case "403 EMAIL_VERIFICATION_REQUIRED":
      return outcome(REVIEW_MESSAGES.verifyEmail, { refetchAuth: true });
    case "401 AUTH_REQUIRED":
      return outcome(REVIEW_MESSAGES.sessionExpired, { sessionExpired: true });
    case "404 NOT_FOUND":
      return outcome(REVIEW_MESSAGES.notFound);
    case "409 REVIEW_ALREADY_EXISTS":
      return outcome(REVIEW_MESSAGES.alreadyExists);
    case "422 REVIEW_CONTENT_REJECTED":
      return outcome(readProblemString(e, "reason") === "profanity" ? REVIEW_MESSAGES.profanity : REVIEW_MESSAGES.link);
    case "422 VALIDATION_ERROR":
      return outcome(REVIEW_MESSAGES.invalid);
    case "429 RATE_LIMITED":
      return outcome(REVIEW_MESSAGES.rateLimited);
    default:
      return outcome(fallback);
  }
}
