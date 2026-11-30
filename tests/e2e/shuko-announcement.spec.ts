import { expect, test } from "./analytics-fixture";

const announcement = "/announcements/shuko-clubhouse.html";

test("The Drop and Events lead to the same announcement without selling tickets", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-01T12:00:00Z"));
  for (const path of ["/", "/events"]) {
    expect((await page.goto(path))?.ok()).toBe(true);
    const card = page.getByRole("article", { name: "Shuko Clubhouse" });
    await expect(card).toBeVisible();
    await expect(card.getByText("Tickets coming soon", { exact: true })).toBeVisible();
    await expect(card.getByRole("link", { name: "Event details" })).toHaveAttribute("href", announcement);
  }
  await page.getByRole("article", { name: "Shuko Clubhouse" }).getByRole("link", { name: "Event details" }).click();
  await expect(page).toHaveURL(new RegExp(announcement.replace(".", "\\.") + "$"));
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
