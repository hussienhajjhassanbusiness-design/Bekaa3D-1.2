"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AdminTable, type AdminTableColumn } from "@/components/admin/AdminTable";
import { ADMIN_LINK_CLASSES } from "@/components/admin/adminUi";
import { AdminActionDialog } from "@/components/admin/orders/AdminActionDialog";
import { StatusBadge } from "@/components/admin/StatusBadge";
import { Alert } from "@/components/feedback/Alert";
import { Button } from "@/components/forms/Button";
import { SelectField } from "@/components/forms/SelectField";
import { TextAreaField } from "@/components/forms/TextAreaField";
import { describeAdminError } from "@/lib/admin/adminErrorMessages";
import {
  adminReviewKeys,
  adminReviewsApi,
  MODERATION_REASON_MAX,
  type AdminReviewDTO,
  type AdminReviewPageDTO,
  type AdminReviewsQueryParams,
} from "@/lib/admin/reviews/adminReviewsApi";
import { useCursorPagination } from "@/lib/admin/useCursorPagination";
import type { ApiError } from "@/lib/api/ApiError";
import { formatOrderDateTime } from "@/lib/orders/orderFormat";

// /admin/reviews: every review, hidden or not, newest first (server order).
// Hiding takes a review off the storefront and out of the product's rating;
// restoring puts it back. Filters are exactly the backend's query.

type Visibility = "all" | "visible" | "hidden";
type Verified = "all" | "yes" | "no";

export const REVIEW_MODERATION_MESSAGES = {
  conflictHidden: "This review is already hidden. The list has been refreshed.",
  conflictVisible: "This review is already visible. The list has been refreshed.",
  reasonTooLong: `Keep the reason to ${MODERATION_REASON_MAX} characters.`,
};

function moderationError(error: unknown, action: "hide" | "restore"): string {
  const e = error as ApiError;
  if (e?.kind === "http" && e.status === 409) {
    return action === "hide" ? REVIEW_MODERATION_MESSAGES.conflictHidden : REVIEW_MODERATION_MESSAGES.conflictVisible;
  }
  return describeAdminError(error);
}

function Rating({ value }: { value: number }) {
  return (
    <span className="whitespace-nowrap" aria-label={`Rated ${value} out of 5`}>
      <span aria-hidden="true" className="text-warning">
        {"★".repeat(value)}
      </span>
      <span aria-hidden="true" className="text-outline-variant">
        {"★".repeat(5 - value)}
      </span>
    </span>
  );
}

const COLUMNS: readonly AdminTableColumn<AdminReviewDTO>[] = [
  {
    header: "Product",
    render: (row) =>
      row.product_slug ? (
        <Link href={`/shop/${row.product_slug}`} className={ADMIN_LINK_CLASSES}>
          {row.product_slug}
        </Link>
      ) : (
        <span className="text-on-surface-variant">Product no longer listed</span>
      ),
  },
  { header: "Rating", render: (row) => <Rating value={row.rating} /> },
  {
    header: "Review",
    render: (row) => (
      <span className="block max-w-md">
        {row.body ? (
          <span className="line-clamp-3 break-words">{row.body}</span>
        ) : (
          <span className="text-on-surface-variant">Rating only</span>
        )}
        <span className="mt-1 flex flex-wrap gap-2">
          {row.is_verified_purchase && <StatusBadge label="Verified buyer" tone="positive" />}
          {row.edited && <StatusBadge label="Edited" tone="neutral" />}
        </span>
      </span>
    ),
  },
  {
    header: "Status",
    render: (row) =>
      row.is_hidden ? (
        <span className="flex flex-col items-start gap-1">
          <StatusBadge label="Hidden" tone="negative" />
          {row.hidden_at && <span className="text-xs text-on-surface-variant">{formatOrderDateTime(row.hidden_at)}</span>}
        </span>
      ) : (
        <StatusBadge label="Visible" tone="positive" />
      ),
  },
  { header: "Written", render: (row) => formatOrderDateTime(row.created_at) },
];

export function AdminReviewsView() {
  const queryClient = useQueryClient();
  const [visibility, setVisibility] = useState<Visibility>("all");
  const [rating, setRating] = useState("");
  const [verified, setVerified] = useState<Verified>("all");
  const [target, setTarget] = useState<{ review: AdminReviewDTO; action: "hide" | "restore" } | null>(null);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | null>(null);
  const pagination = useCursorPagination(JSON.stringify({ visibility, rating, verified }));

  const query: AdminReviewsQueryParams = {
    ...(visibility !== "all" ? { hidden: visibility === "hidden" } : {}),
    ...(rating ? { rating: Number(rating) } : {}),
    ...(verified !== "all" ? { verified_purchase: verified === "yes" } : {}),
    ...(pagination.cursor ? { cursor: pagination.cursor } : {}),
  };
  const list = useQuery<AdminReviewPageDTO, ApiError>({
    queryKey: adminReviewKeys.list(query),
    queryFn: () => adminReviewsApi.listReviews(query),
  });

  const moderate = useMutation({
    mutationFn: ({ review, action }: { review: AdminReviewDTO; action: "hide" | "restore" }) =>
      action === "hide" ? adminReviewsApi.hideReview(review.id, reason) : adminReviewsApi.restoreReview(review.id, reason),
    onSuccess: (_updated, { action }) => {
      setNotice(action === "hide" ? "Review hidden. It no longer counts towards the product's rating." : "Review restored.");
      close();
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: adminReviewKeys.root });
    },
  });

  function open(review: AdminReviewDTO, action: "hide" | "restore") {
    moderate.reset();
    setReason("");
    setReasonError(undefined);
    setNotice(null);
    setTarget({ review, action });
  }

  function close() {
    setTarget(null);
  }

  function confirm() {
    if (!target || moderate.isPending) return;
    if (reason.trim().length > MODERATION_REASON_MAX) {
      setReasonError(REVIEW_MODERATION_MESSAGES.reasonTooLong);
      return;
    }
    moderate.mutate(target);
  }

  const hiding = target?.action === "hide";

  return (
    <>
      <h1 className="break-words font-headline text-headline-lg text-on-surface">Reviews</h1>
      <p className="mt-2 max-w-3xl font-body text-body-md text-on-surface-variant">
        Every customer review, newest first. Hiding a review takes it off the shop and out of the product&apos;s rating;
        restoring puts it back. The customer can still see and edit their own review.
      </p>
      <div className="mt-6 grid gap-4 rounded-card border border-outline-variant/40 bg-surface-container-lowest p-4 shadow-sm tablet:grid-cols-3 tablet:p-6">
        <SelectField label="Status" value={visibility} onChange={(e) => setVisibility(e.target.value as Visibility)}>
          <option value="all">Any status</option>
          <option value="visible">Visible</option>
          <option value="hidden">Hidden</option>
        </SelectField>
        <SelectField label="Rating" value={rating} onChange={(e) => setRating(e.target.value)}>
          <option value="">Any rating</option>
          {[5, 4, 3, 2, 1].map((value) => (
            <option key={value} value={String(value)}>
              {value} {value === 1 ? "star" : "stars"}
            </option>
          ))}
        </SelectField>
        <SelectField label="Verified buyer" value={verified} onChange={(e) => setVerified(e.target.value as Verified)}>
          <option value="all">Anyone</option>
          <option value="yes">Verified buyers only</option>
          <option value="no">Not verified</option>
        </SelectField>
      </div>
      {notice && (
        <div className="mt-4">
          <Alert variant="success" message={notice} />
        </div>
      )}
      {list.isError && (
        <div className="mt-4">
          <Alert variant="error" message={describeAdminError(list.error)} />
        </div>
      )}
      <div className="mt-6">
        <AdminTable
          columns={COLUMNS}
          rows={list.data?.items ?? []}
          getRowKey={(row) => row.id}
          isLoading={list.isLoading}
          emptyMessage="No reviews match these filters."
          hasPrevious={pagination.hasPrevious}
          hasNext={list.data?.next_cursor != null}
          onPrevious={pagination.goPrevious}
          onNext={() => {
            if (list.data?.next_cursor) pagination.goNext(list.data.next_cursor);
          }}
          rowActions={(row) =>
            row.is_hidden ? (
              <Button type="button" variant="secondary" onClick={() => open(row, "restore")}>
                Restore
              </Button>
            ) : (
              <Button type="button" variant="destructive" onClick={() => open(row, "hide")}>
                Hide
              </Button>
            )
          }
        />
      </div>
      <AdminActionDialog
        open={target !== null}
        title={hiding ? "Hide this review?" : "Restore this review?"}
        description={
          <p>
            {hiding
              ? "It disappears from the shop and stops counting towards the product's rating. You can restore it later."
              : "It shows on the shop again and counts towards the product's rating."}
          </p>
        }
        confirmLabel={hiding ? "Hide review" : "Restore review"}
        destructive={hiding}
        pending={moderate.isPending}
        error={moderate.isError && target ? moderationError(moderate.error, target.action) : null}
        onConfirm={confirm}
        onClose={close}
      >
        <TextAreaField
          label="Reason (optional)"
          hint="Kept in the audit log only. The customer doesn't see it."
          rows={3}
          maxLength={MODERATION_REASON_MAX}
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            setReasonError(undefined);
          }}
          error={reasonError}
        />
      </AdminActionDialog>
    </>
  );
}
