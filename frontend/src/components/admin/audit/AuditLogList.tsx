"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { AdminTable, type AdminTableColumn } from "@/components/admin/AdminTable";
import { ADMIN_LINK_CLASSES } from "@/components/admin/adminUi";
import { Alert } from "@/components/feedback/Alert";
import { Button } from "@/components/forms/Button";
import { TextField } from "@/components/forms/TextField";
import { describeAdminError } from "@/lib/admin/adminErrorMessages";
import {
  auditLogKeys,
  auditLogsApi,
  describeAuditAction,
  isUuid,
  type AuditLogDTO,
  type AuditLogPageDTO,
  type AuditLogsQueryParams,
} from "@/lib/admin/audit/auditLogsApi";
import { dayEndExclusive, dayStart } from "@/lib/admin/dateRange";
import { useCursorPagination } from "@/lib/admin/useCursorPagination";
import type { ApiError } from "@/lib/api/ApiError";
import { formatOrderDateTime } from "@/lib/orders/orderFormat";

// /admin/audit-log: who did what, newest first. Filters are exactly the
// backend's; they apply on "Filter" so typing doesn't fire a request per key.

interface Filters {
  action: string;
  entityType: string;
  entityId: string;
  actorUserId: string;
  requestId: string;
  from: string;
  to: string;
}

const EMPTY: Filters = { action: "", entityType: "", entityId: "", actorUserId: "", requestId: "", from: "", to: "" };

export const AUDIT_MESSAGES = {
  uuid: "Enter a full ID (a UUID), or leave it empty.",
  range: "Choose an end date on or after the start date.",
};

const COLUMNS: readonly AdminTableColumn<AuditLogDTO>[] = [
  {
    header: "When",
    render: (row) => (
      <Link href={`/admin/audit-log/${row.id}`} className={ADMIN_LINK_CLASSES}>
        {formatOrderDateTime(row.created_at)}
      </Link>
    ),
  },
  {
    header: "Action",
    render: (row) => (
      <span className="flex flex-col">
        <span>{describeAuditAction(row.action)}</span>
        <code className="text-xs text-on-surface-variant">{row.action}</code>
      </span>
    ),
  },
  {
    header: "Entity",
    render: (row) => (
      <span className="flex flex-col">
        <span>{row.entity_type}</span>
        {row.entity_id && <code className="break-all text-xs text-on-surface-variant">{row.entity_id}</code>}
      </span>
    ),
  },
  {
    header: "By",
    render: (row) =>
      row.actor_user_id ? (
        <span className="flex flex-col">
          <span>User</span>
          <code className="break-all text-xs text-on-surface-variant">{row.actor_user_id}</code>
        </span>
      ) : (
        <span className="text-on-surface-variant">System</span>
      ),
  },
];

function toQuery(f: Filters): AuditLogsQueryParams {
  return {
    ...(f.action.trim() ? { action: f.action.trim() } : {}),
    ...(f.entityType.trim() ? { entity_type: f.entityType.trim() } : {}),
    ...(f.entityId.trim() ? { entity_id: f.entityId.trim() } : {}),
    ...(f.actorUserId.trim() ? { actor_user_id: f.actorUserId.trim() } : {}),
    ...(f.requestId.trim() ? { request_id: f.requestId.trim() } : {}),
    ...(dayStart(f.from) ? { created_after: dayStart(f.from) } : {}),
    ...(dayEndExclusive(f.to) ? { created_before: dayEndExclusive(f.to) } : {}),
  };
}

export function AuditLogList() {
  const [draft, setDraft] = useState<Filters>(EMPTY);
  const [applied, setApplied] = useState<Filters>(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<keyof Filters, string>>>({});
  const pagination = useCursorPagination(JSON.stringify(applied));
  const query: AuditLogsQueryParams = {
    ...toQuery(applied),
    ...(pagination.cursor ? { cursor: pagination.cursor } : {}),
  };
  const list = useQuery<AuditLogPageDTO, ApiError>({
    queryKey: auditLogKeys.list(query),
    queryFn: () => auditLogsApi.listAuditLogs(query),
  });

  function set(key: keyof Filters, value: string) {
    setDraft((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
  }

  function apply(event: FormEvent) {
    event.preventDefault();
    const next: typeof errors = {};
    for (const key of ["entityId", "actorUserId"] as const) {
      if (draft[key].trim() && !isUuid(draft[key])) next[key] = AUDIT_MESSAGES.uuid;
    }
    if (draft.from && draft.to && draft.to < draft.from) next.to = AUDIT_MESSAGES.range;
    setErrors(next);
    if (Object.keys(next).length === 0) setApplied(draft);
  }

  return (
    <>
      <h1 className="break-words font-headline text-headline-lg text-on-surface">Audit log</h1>
      <p className="mt-2 max-w-3xl font-body text-body-md text-on-surface-variant">
        Every recorded change and sensitive read, newest first. Open an entry to see what changed.
      </p>
      <form
        noValidate
        onSubmit={apply}
        className="mt-6 grid gap-4 rounded-card border border-outline-variant/40 bg-surface-container-lowest p-4 shadow-sm tablet:grid-cols-2 tablet:p-6 desktop:grid-cols-3"
      >
        <TextField
          label="Action"
          hint="Exact key, e.g. order.cancelled"
          mono
          value={draft.action}
          onChange={(e) => set("action", e.target.value)}
        />
        <TextField
          label="Entity type"
          hint="Exact type, e.g. order"
          mono
          value={draft.entityType}
          onChange={(e) => set("entityType", e.target.value)}
        />
        <TextField
          label="Entity ID"
          mono
          value={draft.entityId}
          onChange={(e) => set("entityId", e.target.value)}
          error={errors.entityId}
        />
        <TextField
          label="Done by (user ID)"
          mono
          value={draft.actorUserId}
          onChange={(e) => set("actorUserId", e.target.value)}
          error={errors.actorUserId}
        />
        <TextField label="Request ID" mono value={draft.requestId} onChange={(e) => set("requestId", e.target.value)} />
        <div className="grid grid-cols-2 gap-3">
          <TextField label="From" type="date" value={draft.from} onChange={(e) => set("from", e.target.value)} />
          <TextField label="To" type="date" value={draft.to} onChange={(e) => set("to", e.target.value)} error={errors.to} />
        </div>
        <div className="flex flex-wrap gap-2 tablet:col-span-2 desktop:col-span-3">
          <Button type="submit">Filter</Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setDraft(EMPTY);
              setApplied(EMPTY);
              setErrors({});
            }}
          >
            Clear filters
          </Button>
        </div>
      </form>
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
          emptyMessage="No audit entries match these filters."
          hasPrevious={pagination.hasPrevious}
          hasNext={list.data?.next_cursor != null}
          onPrevious={pagination.goPrevious}
          onNext={() => {
            if (list.data?.next_cursor) pagination.goNext(list.data.next_cursor);
          }}
        />
      </div>
    </>
  );
}
