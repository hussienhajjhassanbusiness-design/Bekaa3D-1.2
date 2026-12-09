import { describe, expect, it } from "vitest";
import { ADMIN_NAV_GROUPS, ADMIN_NAV_ITEMS, isAdminNavItemActive } from "./adminNavItems";

const item = (label: string) => ADMIN_NAV_ITEMS.find((i) => i.label === label)!;

describe("admin navigation", () => {
  it("opens on To do and keeps Products beside Orders", () => {
    expect(ADMIN_NAV_ITEMS[0]).toMatchObject({ label: "To do", href: "/admin" });
    const fulfilment = ADMIN_NAV_GROUPS.find((g) => g.label === "Fulfilment")!;
    expect(fulfilment.items.map((i) => i.label).slice(0, 2)).toEqual(["Orders", "Products"]);
  });

  it("marks To do active on /admin only, never on every admin page", () => {
    expect(isAdminNavItemActive(item("To do"), "/admin")).toBe(true);
    expect(isAdminNavItemActive(item("To do"), "/admin/orders")).toBe(false);
    expect(isAdminNavItemActive(item("Orders"), "/admin/orders/123")).toBe(true);
  });
});
