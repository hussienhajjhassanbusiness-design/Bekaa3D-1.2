"use client";

import Link from "next/link";
import { Alert } from "@/components/feedback/Alert";
import { Button, buttonLinkClassName } from "@/components/forms/Button";
import { FIELD_ERROR_CLASSES, FieldErrorIcon } from "@/components/forms/fieldStyles";
import type { PendingImageSelection, PendingUploadState } from "@/lib/admin/products/pendingImages";

export interface PendingImageUploadListProps {
  selection: PendingImageSelection;
  uploads: Readonly<Record<string, PendingUploadState>>;
  isUploading: boolean;
  isFinishing: boolean;
  finishError: string | null;
  onRetry: (ids: readonly string[]) => void;
  onFinish: () => void;
  productHref: string;
}

const STATUS_TEXT = { waiting: "Waiting", uploading: "Uploading", done: "Uploaded", failed: "Failed" } as const;

// The product already exists here: a failed file only waits for a retry, and
// "Continue" keeps what uploaded and opens the product.
export function PendingImageUploadList({
  selection,
  uploads,
  isUploading,
  isFinishing,
  finishError,
  onRetry,
  onFinish,
  productHref,
}: PendingImageUploadListProps) {
  const failedIds = selection.items.filter((item) => uploads[item.id]?.status === "failed").map((item) => item.id);
  const busy = isUploading || isFinishing;
  const done = selection.items.filter((item) => uploads[item.id]?.status === "done").length;

  return (
    <section
      aria-labelledby="pending-uploads-heading"
      className="flex flex-col gap-4 rounded-card border border-outline-variant/40 bg-surface-container-lowest p-5 shadow-sm tablet:p-6"
    >
      <h2 id="pending-uploads-heading" className="font-headline text-headline-md text-on-surface">
        Uploading images
      </h2>
      <p role="status" aria-live="polite" className="font-body text-body-md text-on-surface-variant">
        {done} of {selection.items.length} uploaded{isFinishing ? " · saving order and cover…" : ""}
      </p>
      {failedIds.length > 0 && !busy && (
        <Alert
          variant="error"
          message={`${failedIds.length === 1 ? "1 image" : `${failedIds.length} images`} didn't upload. The product is saved; retry, or continue without ${failedIds.length === 1 ? "it" : "them"}.`}
        />
      )}
      {finishError && <Alert variant="error" message={`Couldn't save the image order and cover: ${finishError}`} />}
      <ol className="flex flex-col gap-2">
        {selection.items.map((item) => {
          const state = uploads[item.id] ?? { status: "waiting" as const, progress: 0 };
          return (
            <li
              key={item.id}
              className="flex flex-wrap items-center gap-3 rounded-control border border-outline-variant bg-surface-container-lowest p-3"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- a local blob: preview */}
              <img src={item.previewUrl} alt="" className="h-12 w-12 shrink-0 rounded-control object-cover" />
              <div className="min-w-0 flex-1">
                <p className="break-all font-body text-body-md font-semibold text-on-surface">
                  {item.file.name}
                  {item.id === selection.coverId ? " (cover)" : ""}
                </p>
                <p className="font-label text-label-sm uppercase text-on-surface-variant">{STATUS_TEXT[state.status]}</p>
                {state.status === "uploading" && (
                  <progress
                    value={state.progress}
                    max={100}
                    aria-label={`Uploading ${item.file.name}`}
                    className="mt-2 h-1 w-full overflow-hidden rounded-full accent-primary"
                  />
                )}
                {state.status === "failed" && (
                  <p role="alert" className={FIELD_ERROR_CLASSES}>
                    <FieldErrorIcon />
                    <span className="min-w-0 break-words">{state.error}</span>
                  </p>
                )}
              </div>
              {state.status === "failed" && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-11"
                  aria-label={`Retry ${item.file.name}`}
                  disabled={busy}
                  onClick={() => onRetry([item.id])}
                >
                  Retry
                </Button>
              )}
            </li>
          );
        })}
      </ol>
      {(failedIds.length > 0 || finishError) && (
        <div className="flex flex-wrap justify-end gap-2">
          {failedIds.length > 1 && (
            <Button type="button" variant="outline" disabled={busy} onClick={() => onRetry(failedIds)}>
              Retry all failed
            </Button>
          )}
          {finishError && (
            <Link href={productHref} className={buttonLinkClassName("outline")}>
              Open the product
            </Link>
          )}
          <Button type="button" disabled={busy} isLoading={isFinishing} onClick={onFinish}>
            {failedIds.length > 0 ? "Continue without failed images" : "Try again"}
          </Button>
        </div>
      )}
    </section>
  );
}
