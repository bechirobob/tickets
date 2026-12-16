import { currentListing, expect, retiredOctober, test } from "./catalogue";

test("confirmed Pink Edition shows the new flyer without the retired DJ overlay", async ({ page, catalogue }) => {
  const retired = await retiredOctober(page, catalogue);
  const listing = retired ? currentListing(catalogue) : null;
  await page.goto('/event/' + (listing?.slug ?? 'sun-chasers-labadi'));
  const poster = page.locator(".event-detail-poster > img");
  await expect(poster).toHaveAttribute("src", listing?.image ?? "/events/on-the-guest-list-20261025.webp");
  await expect.poll(() => poster.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
  await expect(page.locator(".cuppy-guest")).toHaveCount(0);
  await expect(page.locator(".event-host")).toContainText("Kofi Bills");
  if (listing) {
    await expect(page.locator(".event-host a")).toHaveAttribute("href", "/hosts/kofi-bills");
    return;
  }
  await expect(page.locator(".event-story-intro")).toContainText("Club House Inc");
  await expect(page.locator(".event-credits section")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});
