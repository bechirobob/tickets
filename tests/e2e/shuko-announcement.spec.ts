import { existsSync } from "node:fs";
import { expect, test } from "./analytics-fixture";
import { lockLocalShukoCatalogue } from "./shuko-catalogue-lock";

const paidSource = existsSync("lib/shuko-launch.ts");
const announcement = "/announcements/shuko-clubhouse.html";

test("The Drop and Events lead to the same announcement without selling tickets", async ({ page }) => {
  test.skip(paidSource, "The paid build intentionally has no announcement-only route.");
  await page.clock.setFixedTime(new Date("2026-12-01T12:00:00Z"));
  for (const path of ["/", "/events"]) {
    expect((await page.goto(path))?.ok()).toBe(true);
    const card = page.getByRole("article", { name: "Shuko Clubhouse" });
    await expect(card).toBeVisible();
    await expect(card.getByText("Tickets coming soon", { exact: true })).toBeVisible();
    await expect(card.getByRole("link", { name: "Event details" })).toHaveAttribute("href", announcement);
  }
  await page.getByRole("article", { name: "Shuko Clubhouse" }).getByRole("link", { name: "Event details" }).click();
  await expect(page).toHaveURL(/\/announcements\/shuko-clubhouse(?:\.html)?$/);
  await expect(page.getByRole("heading", { level: 1, name: "Shuko Clubhouse" })).toBeVisible();
  await expect(page.getByLabel("DJs").getByRole("listitem")).toHaveText(["BigBadSound", "MOONC4KE", "Master Bruce", "DJ OJ", "DREDW"]);
  await expect(page.getByText("Shuko Bar & Lounge", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Directions" })).toHaveAttribute("href", /^https:\/\/www\.google\.com\/maps\/search\/\?/);
  await expect(page.getByText("Kofi Billz", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Tickets coming soon" })).toBeVisible();
  await expect(page.locator("form, input, button, a[href*='checkout'], a[href*='rsvp']")).toHaveCount(0);
  await expect.poll(() => page.locator("img").evaluateAll(images => images.every(image =>
    (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.getByRole("link", { name: "Back to The Drop" }).click();
  await expect(page).toHaveURL(/\/#drop$/);
});

test("Paid Shuko has no announcement-only fallback before its inventory is published", async ({ page, request }) => {
  test.skip(!paidSource || Boolean(process.env.E2E_BASE_URL),
    "This absence check requires an isolated catalogue, not a public production audit.");
  test.setTimeout(process.env.CI ? 60_000 : 185_000);
  // Keep the entire absence check outside the other test's fixture lifetime.
  const unlock = await lockLocalShukoCatalogue();
  try {
    for (const path of ["/", "/events"]) {
      expect((await page.goto(path))?.ok()).toBe(true);
      await expect(page.getByRole("article", { name: "Shuko Clubhouse" })).toHaveCount(0);
    }
    expect((await request.get(announcement, { maxRedirects: 0 })).status()).toBe(404);
    expect((await request.get("/event/shuko-clubhouse", { maxRedirects: 0 })).status()).toBe(404);
    expect((await request.get("/checkout/shuko-clubhouse", { maxRedirects: 0 })).status()).toBe(404);
  } finally {
    await unlock();
  }
});
