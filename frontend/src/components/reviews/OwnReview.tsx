"use client";

import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ConfirmDialog } from "@/components/feedback/ConfirmDialog";
import { Alert } from "@/components/feedback/Alert";
import { Button } from "@/components/forms/Button";
import { AUTH_SESSION_QUERY_KEY } from "@/lib/auth/authSession";
import type { MyReviewDTO } from "@/lib/reviews/reviewsApi";
import { describeReviewError, REVIEW_MESSAGES, useReviewWrite } from "@/lib/reviews/useReviews";
import { ReviewForm, ReviewMeta } from "./ReviewParts";

// The signed-in author's own review with edit and delete. A hidden review
// can still be edited and stays hidden (VS-037).
export function OwnReview({
  review,
  heading,
  showProductLink = false,
}: {
  review: MyReviewDTO;
  heading?: ReactNode;
  showProductLink?: boolean;
}) {
  const queryClient = useQueryClient();
  const write = useReviewWrite();
  const inFlight = useRef(false);
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>, fallback: string, after: () => void) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    try {
      await action();
      after();
    } catch (caught) {
      const outcome = describeReviewError(caught, fallback);
      if (outcome.refetchAuth) void queryClient.invalidateQueries({ queryKey: AUTH_SESSION_QUERY_KEY });
      setError(outcome.message);
    } finally {
      inFlight.current = false;
    }
  }

  const busy = write.isPending;

  return (
    <article className="flex flex-col gap-3">
      {heading}
      {review.is_hidden && (
        <Alert
          variant="info"
          message="This review has been hidden by our team, so it isn't shown on the product page. You can still edit or delete it."
        />
      )}
      {editing ? (
        <ReviewForm
          initial={{ rating: review.rating, body: review.body ?? "" }}
          submitLabel="Save review"
          busy={busy}
          error={error}
          onCancel={() => {
            setEditing(false);
            setError(null);
          }}
          onSubmit={(values) =>
            void run(
              () => write.mutateAsync({ kind: "update", reviewId: review.id, body: values }),
              REVIEW_MESSAGES.generic,
              () => setEditing(false)
            )
          }
        />
      ) : (
        <>
          <ReviewMeta review={review} />
          {review.body && <p className="whitespace-pre-line break-words text-body-md text-on-surface">{review.body}</p>}
          {error && <Alert variant="error" message={error} />}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" size="sm" onClick={() => setEditing(true)} disabled={busy}>
              Edit
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(true)} disabled={busy}>
              Delete
            </Button>
            {showProductLink && review.product_slug && (
              <Link href={`/shop/${encodeURIComponent(review.product_slug)}`} className="text-sm font-semibold text-primary underline underline-offset-4">
                View product
              </Link>
            )}
          </div>
        </>
      )}
      <ConfirmDialog
        open={confirming}
        title="Delete your review?"
        description="Your review and rating will be removed from this product. You can write a new one later."
        confirmLabel="Delete review"
        isDestructive
        isConfirming={busy}
        onCancel={() => setConfirming(false)}
        onConfirm={() =>
          void run(
            () => write.mutateAsync({ kind: "delete", reviewId: review.id }),
            REVIEW_MESSAGES.deleteFailed,
            () => setConfirming(false)
          ).finally(() => setConfirming(false))
        }
      />
    </article>
  );
}
