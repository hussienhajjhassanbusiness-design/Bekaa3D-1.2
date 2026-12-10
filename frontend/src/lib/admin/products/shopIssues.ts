import type { StatusBadgeTone } from "@/components/admin/StatusBadge";
import type { RawAdminProductDetail } from "./productAdminTypes";

// Why a product is not in the shop, or is listed but can't be bought
// (walkthrough A7). The listing rule is the storefront's own (SRS 6.5,
// catalog/infrastructure/visibility.py): not archived, visible, and its
// category neither archived nor disabled.
export interface ShopIssue {
  label: string;
  tone: StatusBadgeTone;
}

export interface ShopContext {
  // Undefined while the categories are still loading.
  category?: { isArchived: boolean; isActive?: boolean };
  // The WhatsApp number setting; null when none is set.
  whatsappNumber: string | null;
}

export function productShopIssues(product: RawAdminProductDetail, context: ShopContext): ShopIssue[] {
  const issues: ShopIssue[] = [];
  if (product.deleted_at !== null) issues.push({ label: "Archived", tone: "neutral" });
  if (!product.is_visible) issues.push({ label: "Hidden", tone: "neutral" });
  if (context.category?.isArchived) issues.push({ label: "Category archived", tone: "warning" });
  else if (context.category?.isActive === false) issues.push({ label: "Category disabled", tone: "warning" });
  if (!product.is_available) issues.push({ label: "Marked unavailable: can't be bought", tone: "warning" });
  if (product.purchase_mode === "whatsapp_only" && !context.whatsappNumber) {
    issues.push({ label: "WhatsApp only, but no WhatsApp number is set", tone: "negative" });
  }
  return issues;
}
