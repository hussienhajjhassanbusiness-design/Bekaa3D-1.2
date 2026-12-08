import { test, expect, type Page, type Route } from "@playwright/test";
import { E2E_ORIGIN } from "./support/origin";

// Admin → New product → physical, through the real form. The fake API answers
// like the backend (docs/products.md): 422 per empty physical-required field.

const CSRF = "e2e-csrf-value";
const ADMIN = {
  id: "admin-1",
  email: "admin@example.com",
  role: "admin",
  email_verified: true,
  email_verified_at: "2025-01-01T00:00:00Z",
  created_at: "2024-01-01T00:00:00Z",
};
const STAMP = "2026-11-01T00:00:00Z";

function referenceValue(id: string, name: string) {
  return { id, name, slug: name.toLowerCase(), is_active: true, deleted_at: null, created_at: STAMP, updated_at: STAMP };
}

async function install(page: Page): Promise<{ posts: Record<string, unknown>[] }> {
  const posts: Record<string, unknown>[] = [];
  let created: Record<string, unknown> | null = null;
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

  await page.context().addCookies([{ name: "csrf_token", value: CSRF, url: E2E_ORIGIN }]);
  await page.route(/\/api\/v1\/me$/, (r) => json(r, ADMIN));
  await page.route(/\/api\/v1\/(me\/)?notifications(\?.*)?$/, (r) => json(r, { items: [], next_cursor: null }));
  await page.route(/\/api\/v1\/admin\/categories(\?.*)?$/, (r) =>
    json(r, { items: [referenceValue("cat-1", "Home Decor")], next_cursor: null })
  );
  await page.route(/\/api\/v1\/admin\/materials(\?.*)?$/, (r) =>
    json(r, { items: [referenceValue("mat-1", "PLA")], next_cursor: null })
  );
  await page.route(/\/api\/v1\/admin\/colours(\?.*)?$/, (r) =>
    json(r, { items: [referenceValue("col-1", "Red")], next_cursor: null })
  );
  await page.route(/\/api\/v1\/admin\/products$/, (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    posts.push(body);
    const missing = ["production_lead_time_days", "batch_size", "max_quantity_per_line"].filter((f) => body[f] == null);
    if (missing.length > 0) {
      const errors = missing.map((f) => ({ loc: ["body", f], msg: "is required on a physical product", type: "value_error" }));
      return json(route, { status: 422, code: "VALIDATION_ERROR", title: "Product is not valid", errors }, 422);
    }
    created = {
      ...body,
      id: "prod-1",
      accepted_payment_methods: "online_or_cash",
      average_rating: 0,
      review_count: 0,
      wishlist_count: 0,
      version: 1,
      deleted_at: null,
      created_at: STAMP,
      updated_at: STAMP,
      images: [],
    };
    return json(route, created, 201);
  });
  await page.route(/\/api\/v1\/admin\/products\/prod-1$/, (r) => json(r, created));
  return { posts };
}

test("an administrator creates a physical product through the form", async ({ page }) => {
  const fake = await install(page);
  await page.goto("/admin/products/new");

  await page.getByLabel("Name").fill("Moon Lamp");
  await page.getByLabel("Slug").fill("moon-lamp");
  await page.getByLabel("Category").selectOption({ label: "Home Decor" });
  await page.getByLabel(/^Price/).fill("18.50");
  await page.getByLabel("Material").selectOption({ label: "PLA" });
  await page.getByLabel("Production lead time (days)").fill("3");

  // The two still-empty fields are the ones flagged; the filled lead time is not.
  await page.getByRole("button", { name: "Create product" }).click();
  await expect(page.getByLabel("Batch size")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByLabel("Max quantity per order line")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByLabel("Production lead time (days)")).not.toHaveAttribute("aria-invalid", "true");
  expect(fake.posts).toHaveLength(0);

  await page.getByLabel("Batch size").fill("2");
  await page.getByLabel("Max quantity per order line").fill("5");
  await page.getByRole("button", { name: "Create product" }).click();

  await expect(page).toHaveURL(/\/admin\/products\/prod-1\/edit$/);
  expect(fake.posts).toHaveLength(1);
  expect(fake.posts[0]).toMatchObject({
    type: "physical",
    category_id: "cat-1",
    name: "Moon Lamp",
    slug: "moon-lamp",
    price: { amount_cents: 1850, currency: "USD" },
    material_id: "mat-1",
    purchase_mode: "online_only",
    production_lead_time_days: 3,
    batch_size: 2,
    max_quantity_per_line: 5,
  });
});
