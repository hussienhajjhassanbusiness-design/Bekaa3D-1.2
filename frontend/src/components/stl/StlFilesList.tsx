"use client";

import Link from "next/link";
import {
  ACCOUNT_CARD,
  ACCOUNT_TEXT_LINK,
  AccountErrorCard,
  AccountListSkeleton,
  AccountSessionCard,
  AccountThumb,
} from "@/components/account/accountUi";
import { EmptyState } from "@/components/feedback/EmptyState";
import { buildLoginRedirectPath } from "@/lib/auth/returnTo";
import { formatOrderDate } from "@/lib/orders/orderFormat";
import type { OwnedStlFile } from "@/lib/stl/stlFilesApi";
import { useOwnedStlFiles } from "@/lib/stl/useStlFiles";

export const STL_FILES_MESSAGES = {
  loadFailed: "We couldn't load your digital files. Please try again.",
  sessionExpired: "Your session has expired. Please sign in again to see your digital files.",
  empty: "You don't own any digital files yet. Files you buy are listed here once paid.",
} as const;

// #FVS-STL-FILES (FE-07) — /account/stl-files: the STL files the customer
// owns (paid, not refunded, confirmed by GET /me/stl-ownership). Ownership
// only: there are no downloads, the team emails every file (ADR-019).
export function StlFilesList() {
  const query = useOwnedStlFiles();

  if (query.isPending) return <AccountListSkeleton label="Loading your digital files…" />;
  if (query.isError) {
    if (query.error.kind === "http" && query.error.status === 401) {
      return (
        <AccountSessionCard message={STL_FILES_MESSAGES.sessionExpired} href={buildLoginRedirectPath("/account/stl-files")} />
      );
    }
    return <AccountErrorCard message={STL_FILES_MESSAGES.loadFailed} onRetry={() => void query.refetch()} />;
  }

  const files = query.data;
  if (files.length === 0) {
    return (
      <div className={ACCOUNT_CARD}>
        <EmptyState icon="deployed-code" message={STL_FILES_MESSAGES.empty} actionLabel="Browse digital files" actionHref="/shop" />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-body-md text-on-surface-variant">
        We email each file to the address on your account. Nothing is downloaded from this page.
      </p>
      <ul className={`${ACCOUNT_CARD} divide-y divide-outline-variant/30`}>
        {files.map((file) => (
          <StlFileRow key={file.productId} file={file} />
        ))}
      </ul>
    </div>
  );
}

function StlFileRow({ file }: { file: OwnedStlFile }) {
  const delivered = file.status === "delivered";
  return (
    <li className="flex items-start gap-4 p-5 tablet:p-6">
      <AccountThumb src={file.imageUrl} fallbackIcon="deployed-code" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h2 className="break-words font-headline text-title-sm text-on-surface">{file.name}</h2>
        <p className="text-body-md text-on-surface">
          {delivered
            ? file.deliveredAt
              ? `Emailed to you on ${formatOrderDate(file.deliveredAt)}`
              : "Emailed to you"
            : "Paid. We'll email the file to you soon."}
        </p>
        <p className="text-label-sm text-on-surface-variant">
          Order{" "}
          <Link href={`/account/orders/${encodeURIComponent(file.orderId)}`} className={ACCOUNT_TEXT_LINK}>
            {file.orderNumber}
          </Link>
          , placed {formatOrderDate(file.placedAt)}
        </p>
      </div>
    </li>
  );
}
