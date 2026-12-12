"use client";

import Link from "next/link";
import { Alert } from "@/components/feedback/Alert";
import { LoadingSpinner } from "@/components/feedback/LoadingSpinner";
import { Icon } from "@/components/ui/Icon";
import { describeAdminError } from "@/lib/admin/adminErrorMessages";
import { TODO_ITEMS, describeEmailUsage, useAdminToDo, type EmailUsageDTO } from "@/lib/admin/todo/adminTodoApi";

// /admin: what needs doing, one card per work list, each linking to it (walkthrough A2).
export function AdminToDoView() {
  const { data, isLoading, isError, error } = useAdminToDo();
  const total = data ? TODO_ITEMS.reduce((sum, item) => sum + data[item.key], 0) : 0;

  return (
    <>
      <h1 className="break-words font-headline text-headline-lg text-on-surface">To do</h1>
      <p className="mt-2 max-w-3xl font-body text-body-md text-on-surface-variant">
        {data && total === 0 ? "Nothing is waiting for you right now." : "What is waiting for you, most urgent first."}
      </p>
      {isLoading && <LoadingSpinner />}
      {isError && (
        <div className="mt-4">
          <Alert variant="error" message={describeAdminError(error)} />
        </div>
      )}
      {data && (
        <ul className="mt-6 grid gap-4 tablet:grid-cols-2 desktop:grid-cols-3">
          {TODO_ITEMS.map((item) => {
            const count = data[item.key];
            return (
              <li key={item.key}>
                <Link
                  href={item.href}
                  className={`flex h-full flex-col gap-2 rounded-card border bg-surface-container-lowest p-5 shadow-sm transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 ${
                    count > 0 ? "border-primary/50" : "border-outline-variant/40"
                  }`}
                >
                  <span className="flex items-center justify-between gap-3">
                    <span className="font-headline text-title-sm text-on-surface">{item.title}</span>
                    <span
                      className={`min-w-10 rounded-full px-3 py-1 text-center font-label text-label-sm ${
                        count > 0 ? "bg-primary text-on-primary" : "bg-surface-container text-on-surface-variant"
                      }`}
                    >
                      {count}
                    </span>
                  </span>
                  <span className="text-body-md text-on-surface-variant">
                    {count > 0 ? item.describe(count) : item.empty}
                  </span>
                  <span className="mt-auto inline-flex items-center gap-1 font-label text-label-sm text-primary">
                    Open the list <Icon name="arrow-forward" className="h-4 w-4" />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {data && <EmailUsageTile usage={data.emails} />}
    </>
  );
}

// ADR-058: sends against the limits; it links to Settings, where the limits are changed.
function EmailUsageTile({ usage }: { usage: EmailUsageDTO }) {
  const { line, note } = describeEmailUsage(usage);
  return (
    <Link
      href="/admin/settings"
      className="mt-6 flex flex-col gap-1 rounded-card border border-outline-variant/40 bg-surface-container-lowest p-5 shadow-sm transition-colors hover:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      <span className="font-headline text-title-sm text-on-surface">{line}</span>
      <span className="text-body-md text-on-surface-variant">{note}</span>
    </Link>
  );
}
