import { AdminToDoView } from "@/components/admin/todo/AdminToDoView";

// /admin opens on what needs doing (walkthrough A2). Auth/role protection
// is owned by src/app/admin/layout.tsx (AdminShell/AdminGuard).
export default function AdminIndexPage() {
  return <AdminToDoView />;
}
