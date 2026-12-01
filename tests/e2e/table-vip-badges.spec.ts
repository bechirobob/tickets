import { expect, test } from "./analytics-fixture";

test.use({ serviceWorkers: "block" });

test("table badges and standalone VIP admissions stay distinct at checkout", async ({ page, baseURL }) => {
  test.skip(process.env.E2E_TABLE_BADGES !== "1" || !baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname),
    "Requires prepare-table-badge-fixture.mjs and local D1.");
  const paymentRequests: string[] = [];
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.pathname.startsWith("/api/payments/")) paymentRequests.push(url.pathname);
    if (url.origin !== new URL(baseURL!).origin || !["GET", "HEAD"].includes(route.request().method()) || url.pathname.startsWith("/api/payments/")) {
      await route.abort();
    } else {
      await route.fallback();
    }
  });

  expect((await page.goto("/checkout/shuko-clubhouse"))?.ok()).toBe(true);
  const tables = page.getByRole("region", { name: "Tables", exact: true });
  const admissions = page.getByRole("region", { name: "General admission", exact: true });
  for (const name of ["Table for 3", "Back booth"]) {
    await expect(tables.getByRole("button", { name: new RegExp(name) })).toContainText("VIP included");
  }
  await expect(tables.getByText("Guest pass")).toHaveCount(0);
  await expect(admissions.locator(".shuko-pick-row").filter({ hasText: "Guest pass" })).toContainText("VIP included");
  await expect(admissions.locator(".shuko-pick-row").filter({ hasText: "3-ticket bundle" })).not.toContainText("VIP");

  expect((await page.goto("/checkout/after-dark-osu"))?.ok()).toBe(true);
  await expect(page.getByRole("radio", { name: /Table for 5/ })).toContainText("VIP badge");
  await expect(page.getByRole("radio", { name: /General admission/ })).not.toContainText("VIP badge");
  expect(paymentRequests).toEqual([]);
});
