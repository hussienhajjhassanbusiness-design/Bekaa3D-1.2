"use client";

import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/apiClient";
import type { ApiError } from "@/lib/api/ApiError";
import { adminRequest } from "@/lib/admin/adminRequest";
import { plural } from "@/lib/shared/plural";

// GET /api/v1/admin/to-do (ADR-057): one count per admin work list.
export interface AdminToDoDTO {
  payments_to_confirm: number;
  digital_files_to_email: number;
  orders_to_start: number;
  new_contact_messages: number;
  new_custom_requests: number;
}

export const adminTodoKeys = { root: ["admin", "to-do"] as const };

export function useAdminToDo() {
  return useQuery<AdminToDoDTO, ApiError>({
    queryKey: adminTodoKeys.root,
    queryFn: () => adminRequest(() => apiClient.get<AdminToDoDTO>("/api/v1/admin/to-do")),
  });
}

export interface ToDoItem {
  key: keyof AdminToDoDTO;
  title: string;
  // The sentence for a count above zero, and for none.
  describe: (count: number) => string;
  empty: string;
  href: string;
}

// Each item links to the list its count was taken from, already filtered.
export const TODO_ITEMS: readonly ToDoItem[] = [
  {
    key: "payments_to_confirm",
    title: "Payments to confirm",
    describe: (n) => `${plural(n, "transfer")} to arrange with the customer and confirm.`,
    empty: "No transfer is waiting for you.",
    href: "/admin/payments?awaiting_confirmation=true",
  },
  {
    key: "digital_files_to_email",
    title: "Digital files to email",
    describe: (n) => `${plural(n, "paid file")} to email to the customer.`,
    empty: "No digital file is waiting to be emailed.",
    href: "/admin/stl-deliveries",
  },
  {
    key: "orders_to_start",
    title: "Orders to start",
    describe: (n) => `${plural(n, "paid order")} with items not started yet.`,
    empty: "Every paid order has been started.",
    href: "/admin/orders?to_start=true",
  },
  {
    key: "new_contact_messages",
    title: "Unread contact messages",
    describe: (n) => `${plural(n, "message")} nobody has read yet.`,
    empty: "No unread messages.",
    href: "/admin/contact-messages?status=new",
  },
  {
    key: "new_custom_requests",
    title: "New Bring Your Idea requests",
    describe: (n) => `${plural(n, "request")} not contacted yet.`,
    empty: "No new requests.",
    href: "/admin/custom-requests?status=new",
  },
];
