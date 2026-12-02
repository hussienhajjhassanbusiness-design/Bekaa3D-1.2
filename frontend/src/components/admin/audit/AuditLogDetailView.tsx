"use client";

import { useQuery } from "@tanstack/react-query";
import { AdminBackLink, AdminRow, AdminSection } from "@/components/admin/adminUi";
import { Alert } from "@/components/feedback/Alert";
import { LoadingSpinner } from "@/components/feedback/LoadingSpinner";
import { describeAdminError } from "@/lib/admin/adminErrorMessages";
import { auditLogKeys, auditLogsApi, describeAuditAction, type AuditLogDTO } from "@/lib/admin/audit/auditLogsApi";
import type { ApiError } from "@/lib/api/ApiError";
import { formatOrderDateTime } from "@/lib/orders/orderFormat";

// /admin/audit-log/[id]: one entry, with its before / after data as the
// server recorded it (shown as formatted JSON, never interpreted).

function DataBlock({ title, data }: { title: string; data: Record<string, unknown> | null }) {
  return (
    <AdminSection title={title}>
      {data === null ? (
        <p className="text-body-md text-on-surface-variant">Nothing recorded.</p>
      ) : (
        <pre className="max-h-[28rem] overflow-auto rounded-control bg-surface-container-low p-4 font-mono text-xs text-on-surface">
          {JSON.stringify(data, null, 2)}
        </pre>
      )}
    </AdminSection>
  );
}

export function AuditLogDetailView({ auditId }: { auditId: string }) {
  const entry = useQuery<AuditLogDTO, ApiError>({
    queryKey: auditLogKeys.detail(auditId),
    queryFn: () => auditLogsApi.getAuditLog(auditId),
  });

  return (
    <article aria-labelledby="audit-heading" className="flex min-w-0 flex-col gap-6 break-words">
      <div>
        <AdminBackLink href="/admin/audit-log">Back to audit log</AdminBackLink>
      </div>
      {entry.isLoading && <LoadingSpinner />}
      {entry.isError && <Alert variant="error" message={describeAdminError(entry.error)} />}
      {entry.data && (
        <>
          <h1 id="audit-heading" className="font-headline text-headline-lg text-on-surface">
            {describeAuditAction(entry.data.action)}
          </h1>
          <AdminSection title="Entry">
            <dl className="flex flex-col gap-2 text-body-md">
              <AdminRow label="When">{formatOrderDateTime(entry.data.created_at)}</AdminRow>
              <AdminRow label="Action" breakAll>
                <code>{entry.data.action}</code>
              </AdminRow>
              <AdminRow label="Entity">{entry.data.entity_type}</AdminRow>
              {entry.data.entity_id && (
                <AdminRow label="Entity ID" breakAll>
                  <code>{entry.data.entity_id}</code>
                </AdminRow>
              )}
              <AdminRow label="Done by" breakAll>
                {entry.data.actor_user_id ? <code>{entry.data.actor_user_id}</code> : "System"}
              </AdminRow>
              {entry.data.request_id && (
                <AdminRow label="Request ID" breakAll>
                  <code>{entry.data.request_id}</code>
                </AdminRow>
              )}
            </dl>
          </AdminSection>
          <div className="grid gap-6 desktop:grid-cols-2">
            <DataBlock title="Before" data={entry.data.before_data} />
            <DataBlock title="After" data={entry.data.after_data} />
          </div>
        </>
      )}
    </article>
  );
}
