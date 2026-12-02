"use client";

import { AuditLogList } from "@/components/admin/audit/AuditLogList";

// /admin/audit-log (GET /api/v1/admin/audit-logs).
export default function AdminAuditLogPage() {
  return <AuditLogList />;
}
