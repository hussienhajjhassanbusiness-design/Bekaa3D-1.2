"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Alert } from "@/components/feedback/Alert";
import { LoadMore } from "@/components/feedback/LoadMore";
import { Button } from "@/components/forms/Button";
import { AUTH_SESSION_QUERY_KEY } from "@/lib/auth/authSession";
import { useAuth } from "@/lib/auth/AuthProvider";
import { buildLoginRedirectPath } from "@/lib/auth/returnTo";
import { describeReviewError, REVIEW_MESSAGES, useMyReviews, useProductReviews, useReviewWrite } from "@/lib/reviews/useReviews";
import { OwnReview } from "./OwnReview";
import { ReviewForm, ReviewMeta } from "./ReviewParts";

const TEXT_LINK = "inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4";

// VS-036 on the product page: the public list (newest first, cursor pages),
// and the signed-in customer's own review to edit or delete, or the form to
// write one. The badge and the counts are the server's.
export function ProductReviews({ productId, slug }: { productId: string; slug: string }) {
  const { user, isLoading: authLoading } = useAuth();
  const list = useProductReviews(slug);
  const mine = useMyReviews();
  const own = mine.data?.find((review) => review.product_id === productId) ?? null;
  const reviews = (list.data?.pages ?? []).flatMap((page) => page.items).filter((review) => review.id !== own?.id);

  return (
    <section aria-labelledby="product-reviews-heading" className="mt-12 flex flex-col gap-6 border-t border-outline-variant/40 pt-10">
      <h2 id="product-reviews-heading" className="font-headline text-headline-md text-on-surface">
        Reviews
      </h2>

      {authLoading ? null : user === null ? (
        <p className="text-body-md text-on-surface-variant">
          <Link href={buildLoginRedirectPath(`/shop/${slug}`)} className={TEXT_LINK}>
            Sign in to write a review
          </Link>
        </p>
      ) : own ? (
        <div className="rounded-card border border-outline-variant/30 bg-surface-container-low p-5">
          <OwnReview review={own} heading={<h3 className="font-label text-label-caps uppercase text-on-surface">Your review</h3>} />
        </div>
      ) : mine.isSuccess ? (
        <WriteReview productId={productId} verified={user.emailVerified} />
      ) : null}

      {list.isPending ? (
        <p role="status" className="text-body-md text-on-surface-variant">
          Loading reviews…
        </p>
      ) : list.isError ? (
        <div className="flex flex-col items-start gap-3">
          <Alert variant="error" message={REVIEW_MESSAGES.loadFailed} />
          <Button type="button" variant="outline" onClick={() => void list.refetch()}>
            Retry
          </Button>
        </div>
      ) : reviews.length === 0 && !own ? (
        <p className="text-body-md text-on-surface-variant">No reviews yet.</p>
      ) : (
        <>
          <ul className="flex flex-col divide-y divide-outline-variant/30">
            {reviews.map((review) => (
              <li key={review.id} className="flex flex-col gap-2 py-4 first:pt-0">
                <ReviewMeta review={review} />
                {review.body && (
                  <p className="whitespace-pre-line break-words text-body-md text-on-surface">{review.body}</p>
                )}
              </li>
            ))}
          </ul>
          <LoadMore
            hasMore={Boolean(list.hasNextPage)}
            onLoadMore={() => void list.fetchNextPage()}
            isLoading={list.isFetchingNextPage}
          />
        </>
      )}
    </section>
  );
}

function WriteReview({ productId, verified }: { productId: string; verified: boolean }) {
  const queryClient = useQueryClient();
  const write = useReviewWrite();
  const inFlight = useRef(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!verified) {
    return (
      <p className="text-body-md text-on-surface-variant">
        Verify your email address to write a review.{" "}
        <Link href="/verify-email/resend" className={TEXT_LINK}>
          Resend the verification email
        </Link>
      </p>
    );
  }
  if (!open) {
    return (
      <div>
        <Button type="button" variant="outline" onClick={() => setOpen(true)}>
          Write a review
        </Button>
      </div>
    );
  }

  async function submit(values: { rating: number; body: string | null }) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    try {
      await write.mutateAsync({
        kind: "create",
        body: { product_id: productId, rating: values.rating, ...(values.body ? { body: values.body } : {}) },
      });
      setOpen(false);
    } catch (caught) {
      const outcome = describeReviewError(caught);
      if (outcome.refetchAuth) void queryClient.invalidateQueries({ queryKey: AUTH_SESSION_QUERY_KEY });
      setError(outcome.message);
    } finally {
      inFlight.current = false;
    }
  }

  return (
    <div className="rounded-card border border-outline-variant/30 bg-surface-container-low p-5">
      <h3 className="mb-4 font-label text-label-caps uppercase text-on-surface">Write a review</h3>
      <ReviewForm
        submitLabel="Post review"
        busy={write.isPending}
        error={error}
        onCancel={() => {
          setOpen(false);
          setError(null);
        }}
        onSubmit={(values) => void submit(values)}
      />
    </div>
  );
}
