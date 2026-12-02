"use client";

import { ACCOUNT_CARD, AccountErrorCard, AccountListSkeleton, AccountSessionCard } from "@/components/account/accountUi";
import { EmptyState } from "@/components/feedback/EmptyState";
import { buildLoginRedirectPath } from "@/lib/auth/returnTo";
import { useProduct } from "@/lib/catalog/useProduct";
import { REVIEW_MESSAGES, useMyReviews } from "@/lib/reviews/useReviews";
import { OwnReview } from "./OwnReview";

// GET /me/reviews: live reviews, hidden ones included, newest first. Each can
// be edited or deleted, even after its product was hidden or deleted.
export function MyReviewsList() {
  const query = useMyReviews();

  if (query.isPending) return <AccountListSkeleton label="Loading your reviews…" />;
  if (query.isError) {
    if (query.error.kind === "http" && query.error.status === 401) {
      return (
        <AccountSessionCard
          message="Your session has expired. Please sign in again to see your reviews."
          href={buildLoginRedirectPath("/account/reviews")}
        />
      );
    }
    return <AccountErrorCard message={REVIEW_MESSAGES.loadFailed} onRetry={() => void query.refetch()} />;
  }

  if (query.data.length === 0) {
    return (
      <div className={ACCOUNT_CARD}>
        <EmptyState
          icon="star"
          message="You haven't reviewed any products yet."
          actionLabel="Browse the shop"
          actionHref="/shop"
        />
      </div>
    );
  }

  return (
    <ul className="flex flex-col gap-4">
      {query.data.map((review) => (
        <li key={review.id} className={`${ACCOUNT_CARD} p-5 tablet:p-6`}>
          <OwnReview
            review={review}
            showProductLink
            heading={<ReviewedProduct slug={review.product_slug} />}
          />
        </li>
      ))}
    </ul>
  );
}

// The review carries only the slug; the name comes from the public product
// read (cached). A deleted or hidden product has none to show.
function ReviewedProduct({ slug }: { slug: string | null }) {
  if (!slug) return <ProductHeading name={null} />;
  return <LoadedProductHeading slug={slug} />;
}

function LoadedProductHeading({ slug }: { slug: string }) {
  const product = useProduct(slug);
  if (product.isPending) return <ProductHeading name="" />;
  return <ProductHeading name={product.data?.name ?? null} />;
}

function ProductHeading({ name }: { name: string | null }) {
  return (
    <h2 className="min-h-6 break-words font-headline text-title-sm text-on-surface">
      {name ?? "A product that's no longer available"}
    </h2>
  );
}
