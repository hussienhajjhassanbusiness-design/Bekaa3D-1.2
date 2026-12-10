// #SHARED-ACCOUNT-NAVIGATION
//
// The single registry every /account/* page's nav link comes from.
// Future account slices (Orders, Offers, Wishlist, Reviews, Addresses)
// add themselves here as their own routes land — never as a
// disabled/dead placeholder ahead of time. "My STL files" (FE-07) lists
// ownership only: ADR-019 removed STL downloads permanently. AccountLayout renders exactly this list; it has no
// second, hand-maintained copy.
import type { IconName } from "@/components/ui/Icon";

export interface AccountNavItem {
  label: string;
  href: string;
  // Decorative glyph (Batch 5); the label is always the accessible name.
  icon: IconName;
}

export const ACCOUNT_NAV_ITEMS: readonly AccountNavItem[] = [
  { label: "Orders", href: "/account/orders", icon: "shopping-bag" },
  { label: "Profile", href: "/account/profile", icon: "person" },
  { label: "Offers", href: "/account/offers", icon: "sell" },
  { label: "Wishlist", href: "/account/wishlist", icon: "favorite" },
  { label: "My digital files", href: "/account/stl-files", icon: "deployed-code" },
  { label: "Reviews", href: "/account/reviews", icon: "star" },
  { label: "Addresses", href: "/account/addresses", icon: "location-on" },
  { label: "Notifications", href: "/account/notifications", icon: "notifications" },
];
