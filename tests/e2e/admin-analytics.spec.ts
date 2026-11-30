import { expect, test } from "@playwright/test";

import { cleanupQaAdmins, createAdminSession, type AdminLogin } from "../support/admin";

/**
 * Admin dashboard analytics and Excel downloads: the dashboard renders every section with a date filter,
 * the Orders page shows its totals and date presets, and the dashboard, products and orders downloads
 * are real .xlsx files.
 *
 * Needs the dev stack (migrated + seeded database). Skipped unless E2E_ADMIN_FLOW=1:
 *
 *     DATABASE_URL=... E2E_ADMIN_FLOW=1 pnpm e2e tests/e2e/admin-analytics.spec.ts --project=chromium-desktop
 */

test.describe("gating", () => {
  test("the downloads need a session", async ({ request }) => {
    for (const url of ["/admin/dashboard/export", "/admin/products/export", "/admin/orders/export"]) {
      const res = await request.get(url, { maxRedirects: 0 });
      expect(res.headers()["content-type"] ?? "").not.toContain("spreadsheetml");
    }
  });
});

test.describe("dashboard analytics", () => {
  test.skip(!process.env.E2E_ADMIN_FLOW, "needs the dev stack and E2E_ADMIN_FLOW=1");
  test.describe.configure({ mode: "serial" });
  let admin: AdminLogin;

  test.beforeAll(async ({ browser }, info) => {
    admin = await createAdminSession(browser, info.project.use.baseURL ?? "http://localhost:3000");
  });
  test.afterAll(async () => {
    if (admin) await cleanupQaAdmins([admin.email]);
  });

  test("dashboard, orders and products show the new analytics and downloads", async ({ browser }, info) => {
    const context = await browser.newContext({ storageState: admin.storageState, baseURL: info.project.use.baseURL });
    const page = await context.newPage();
    await page.emulateMedia({ reducedMotion: "reduce" });

    await page.goto("/admin?from=2026-01-01&to=2026-01-31");
    await expect(page.getByLabel("From")).toHaveValue("2026-01-01");
    for (const heading of ["Live view", "Sales", "Orders", "Acquisition", "Behaviour", "Customers", "Finances", "Inventory", "Marketing"]) {
      await expect(page.getByRole("heading", { level: 2, name: heading, exact: true })).toBeVisible();
    }
    for (const card of ["Total sales", "Sales by channel", "Online store sessions", "Sessions by device type", "Top landing pages"]) {
      await expect(page.getByRole("region", { name: card, exact: true })).toBeVisible();
    }
    if (process.env.E2E_SHOTS) {
      await page.goto("/admin");
      await page.waitForTimeout(1500);
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/dashboard.png`, fullPage: true });
    }

    const xlsx = async (url: string) => {
      const res = await page.request.get(url);
      expect(res.status()).toBe(200);
      expect(res.headers()["content-type"]).toContain("spreadsheetml");
      const body = await res.body();
      expect(body.subarray(0, 2).toString()).toBe("PK");
      return body;
    };
    await xlsx("/admin/dashboard/export?from=2026-01-01&to=2026-01-31");
    await xlsx("/admin/products/export");
    await xlsx("/admin/orders/export?from=2026-01-01&to=2026-01-31");

    await page.goto("/admin/orders");
    await expect(page.getByText("Total sales done")).toBeVisible();
    await expect(page.getByText("Revenue generated")).toBeVisible();
    await page.getByRole("link", { name: "Last 7 days" }).click();
    await expect(page).toHaveURL(/from=\d{4}-\d{2}-\d{2}/);
    await expect(page.getByRole("link", { name: "Download Excel" })).toHaveAttribute("href", /\/admin\/orders\/export\?.*from=/);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/orders.png`, fullPage: true });

    await page.goto("/admin/products");
    await expect(page.getByRole("link", { name: "Download Excel" })).toHaveAttribute("href", /\/admin\/products\/export/);
    await context.close();
  });
});
