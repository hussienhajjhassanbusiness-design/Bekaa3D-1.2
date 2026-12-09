// #SHARED-ADMIN-NAVIGATION
//
// The single registry every /admin/* page's nav link comes from —
// mirrors src/components/account/accountNavItems.ts's pattern. Lists
// only the BUILT, authoritative admin areas (AGENTS.md Phase 3 scope):
// settings, customers, reference data, products, (phase 5H) orders and the
// STL delivery queue, (phase 5I) payments and refunds, and (phase 6A) cash
// blocks, (phase 6B) the contact queue and the Bring Your Idea pipeline, and
// (phase 6C) the offer queue. Deliberately
// excludes STL asset versions / entitlement grants /
// shipping zones (removed by ADR-019/ADR-024): no nav entry for them
// exists, not even disabled.
//
// Redesign Batch 9: grouped under mono section labels for the Stitch admin
// sidebar (COMPONENT-SPECS §40), each with a local decorative icon. The
// walkthrough added "To do" (/admin) first and moved Products beside Orders.
import type { IconName } from "@/components/ui/Icon";

export interface AdminNavItem {
  label: string;
  href: string;
  icon: IconName;
}

export interface AdminNavGroup {
  label: string;
  items: readonly AdminNavItem[];
}

export const ADMIN_NAV_GROUPS: readonly AdminNavGroup[] = [
  {
    label: "Overview",
    items: [{ label: "To do", href: "/admin", icon: "check-circle" }],
  },
  {
    label: "Fulfilment",
    items: [
      { label: "Orders", href: "/admin/orders", icon: "receipt-long" },
      // Next to Orders: the two are used together (walkthrough A6).
      { label: "Products", href: "/admin/products", icon: "storefront" },
      { label: "Digital file deliveries", href: "/admin/stl-deliveries", icon: "mail" },
      { label: "Offers", href: "/admin/offers", icon: "sell" },
    ],
  },
  {
    label: "Money",
    items: [
      { label: "Payments", href: "/admin/payments", icon: "payments" },
      { label: "Refunds", href: "/admin/refunds", icon: "undo" },
      { label: "Cash blocks", href: "/admin/cash-blocks", icon: "block" },
    ],
  },
  {
    label: "Enquiries",
    items: [
      { label: "Contact messages", href: "/admin/contact-messages", icon: "notifications" },
      { label: "Bring Your Idea", href: "/admin/custom-requests", icon: "lightbulb" },
      { label: "Reviews", href: "/admin/reviews", icon: "star" },
    ],
  },
  {
    label: "Insights",
    items: [
      { label: "Analytics", href: "/admin/analytics", icon: "bar-chart" },
      { label: "Audit log", href: "/admin/audit-log", icon: "history" },
    ],
  },
  {
    label: "Store",
    items: [
      // Seasonal promotions (store-wide price campaigns) — deliberately NOT
      // under Offers, which is customer negotiation.
      { label: "Promotions", href: "/admin/promotions", icon: "percent" },
      { label: "Settings", href: "/admin/settings", icon: "settings" },
      { label: "Customers", href: "/admin/customers", icon: "group" },
    ],
  },
  {
    label: "Catalogue",
    items: [
      { label: "Categories", href: "/admin/categories", icon: "category" },
      { label: "Materials", href: "/admin/materials", icon: "layers" },
      { label: "Colors", href: "/admin/colours", icon: "palette" },
    ],
  },
];

export const ADMIN_NAV_ITEMS: readonly AdminNavItem[] = ADMIN_NAV_GROUPS.flatMap((group) => group.items);

export function isAdminNavItemActive(item: AdminNavItem, pathname: string | null): boolean {
  // "/admin" (To do) is a prefix of every admin path: it is active only on itself.
  if (item.href === "/admin") return pathname === "/admin" || pathname === "/admin/";
  return pathname === item.href || (pathname?.startsWith(`${item.href}/`) ?? false);
}
