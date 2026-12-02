"use client";

import { useId, useState, type FormEvent } from "react";
import { Alert } from "@/components/feedback/Alert";
import { Button } from "@/components/forms/Button";
import { TextAreaField } from "@/components/forms/TextAreaField";
import { Icon } from "@/components/ui/Icon";
import { MAX_REVIEW_BODY, type PublicReviewDTO } from "@/lib/reviews/reviewsApi";
import { REVIEW_MESSAGES } from "@/lib/reviews/useReviews";

const RATINGS = [1, 2, 3, 4, 5] as const;

export function Stars({ rating }: { rating: number }) {
  return (
    <span className="inline-flex items-center gap-0.5">
      <span className="sr-only">{`Rated ${rating} out of 5`}</span>
      {RATINGS.map((value) => (
        <Icon
          key={value}
          name="star"
          aria-hidden="true"
          fill={value <= rating ? "currentColor" : "none"}
          strokeWidth={1.5}
          className={`h-4 w-4 ${value <= rating ? "text-warning" : "text-outline-variant"}`}
        />
      ))}
    </span>
  );
}

function formatReviewDate(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium" }).format(date);
}

// No author is ever exposed (VS-036): "Verified buyer" or "Customer".
export function ReviewMeta({ review }: { review: PublicReviewDTO }) {
  const date = formatReviewDate(review.created_at);
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-on-surface-variant">
      <Stars rating={review.rating} />
      <span className="inline-flex items-center gap-1 font-semibold text-on-surface">
        {review.is_verified_purchase && <Icon name="verified" className="h-4 w-4 text-primary" />}
        {review.is_verified_purchase ? "Verified buyer" : "Customer"}
      </span>
      {date && <time dateTime={review.created_at}>{date}</time>}
      {review.edited && <span>(edited)</span>}
    </p>
  );
}

export interface ReviewFormValues {
  rating: number | null;
  body: string;
}

export interface ReviewFormProps {
  initial?: ReviewFormValues;
  submitLabel: string;
  busy: boolean;
  error: string | null;
  onSubmit: (values: { rating: number; body: string | null }) => void;
  onCancel?: () => void;
}

export function ReviewForm({ initial, submitLabel, busy, error, onSubmit, onCancel }: ReviewFormProps) {
  const legendId = useId();
  const [rating, setRating] = useState<number | null>(initial?.rating ?? null);
  const [body, setBody] = useState(initial?.body ?? "");
  const [ratingError, setRatingError] = useState<string | null>(null);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (rating === null) {
      setRatingError(REVIEW_MESSAGES.ratingRequired);
      return;
    }
    const trimmed = body.trim();
    onSubmit({ rating, body: trimmed === "" ? null : trimmed });
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="flex flex-col gap-4">
      {error && <Alert variant="error" message={error} />}
      <fieldset aria-labelledby={legendId} className="flex flex-col gap-2">
        <legend id={legendId} className="font-label text-label-caps uppercase text-on-surface">
          Your rating
        </legend>
        <div className="flex flex-wrap gap-2">
          {RATINGS.map((value) => (
            <label
              key={value}
              className={`inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-control border px-3 text-body-md has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-primary ${
                rating === value ? "border-primary bg-secondary-container/50" : "border-outline-variant"
              }`}
            >
              <input
                type="radio"
                name="rating"
                value={value}
                checked={rating === value}
                onChange={() => {
                  setRating(value);
                  setRatingError(null);
                }}
                disabled={busy}
                className="sr-only"
              />
              <Icon name="star" aria-hidden="true" fill="currentColor" strokeWidth={1} className="h-4 w-4 text-warning" />
              {value === 1 ? "1 star" : `${value} stars`}
            </label>
          ))}
        </div>
        {ratingError && (
          <p role="alert" className="text-sm text-error">
            {ratingError}
          </p>
        )}
      </fieldset>
      <TextAreaField
        label="Your review (optional)"
        hint="No links or web addresses."
        rows={4}
        maxLength={MAX_REVIEW_BODY}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        disabled={busy}
      />
      <div className="flex flex-wrap gap-3">
        <Button type="submit" isLoading={busy} disabled={busy}>
          {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
        )}
      </div>
    </form>
  );
}
