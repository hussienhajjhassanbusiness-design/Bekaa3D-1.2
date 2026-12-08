import { describe, expect, it, vi } from "vitest";

const redirect = vi.fn();
vi.mock("next/navigation", () => ({ redirect: (path: string) => redirect(path) }));

describe("/account", () => {
  it("lands on Orders", async () => {
    const { default: AccountIndexPage } = await import("./page");
    AccountIndexPage();
    expect(redirect).toHaveBeenCalledWith("/account/orders");
  });
});
