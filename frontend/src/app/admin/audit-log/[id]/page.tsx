"use client";

import { useParams } from "next/navigation";
import { AuditLogDetailView } from "@/components/admin/audit/AuditLogDetailView";

// /admin/audit-log/[id] (GET /api/v1/admin/audit-logs/{id}).
export default function AdminAuditLogEntryPage() {
  const params = useParams<{ id: string }>();
  return <AuditLogDetailView auditId={params.id} />;
}
