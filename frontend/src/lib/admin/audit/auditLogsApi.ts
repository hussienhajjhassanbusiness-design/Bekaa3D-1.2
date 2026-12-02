import { apiClient } from "@/lib/api/apiClient";
import { adminRequest } from "@/lib/admin/adminRequest";

// The audit log, /api/v1/admin/audit-logs (read only). Admin boundary:
// non-admin 404.
//   GET  ?cursor&limit(1-100)&actor_user_id&action&entity_type&entity_id
//        &request_id&created_after&created_before -> {items, next_cursor}.
//        created_* carry a UTC offset; *_id filters are UUIDs (else 422).
//   GET  /{id} -> AuditLogRead.

export interface AuditLogDTO {
  id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  actor_user_id: string | null;
  request_id: string | null;
  before_data: Record<string, unknown> | null;
  after_data: Record<string, unknown> | null;
  created_at: string;
}

export interface AuditLogPageDTO {
  items: AuditLogDTO[];
  next_cursor: string | null;
}

export interface AuditLogsQueryParams {
  action?: string;
  entity_type?: string;
  entity_id?: string;
  actor_user_id?: string;
  request_id?: string;
  created_after?: string;
  created_before?: string;
  cursor?: string;
  limit?: number;
}

const BASE = "/api/v1/admin/audit-logs";
const KEYS: readonly (keyof AuditLogsQueryParams)[] = [
  "action",
  "entity_type",
  "entity_id",
  "actor_user_id",
  "request_id",
  "created_after",
  "created_before",
  "cursor",
  "limit",
];

function listAuditLogs(params: AuditLogsQueryParams): Promise<AuditLogPageDTO> {
  const search = new URLSearchParams();
  for (const key of KEYS) {
    const value = params[key];
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const q = search.toString();
  return adminRequest(() => apiClient.get<AuditLogPageDTO>(q ? `${BASE}?${q}` : BASE));
}

function getAuditLog(id: string): Promise<AuditLogDTO> {
  return adminRequest(() => apiClient.get<AuditLogDTO>(`${BASE}/${encodeURIComponent(id)}`));
}

export const auditLogsApi = { listAuditLogs, getAuditLog };

export const auditLogKeys = {
  root: ["admin", "audit-logs"] as const,
  list: (params: AuditLogsQueryParams) => [...auditLogKeys.root, "list", params] as const,
  detail: (id: string) => [...auditLogKeys.root, "detail", id] as const,
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID.test(value.trim());
}

// "order.cancelled" -> "Order cancelled"; the raw key stays visible beside it.
export function describeAuditAction(action: string): string {
  const words = action.replace(/[._]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : action;
}
