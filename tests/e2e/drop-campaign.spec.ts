import type { PublicCatalogue } from "../../lib/public-event";
import { expect, test } from "./analytics-fixture";
import { expectWebsiteDiscovery } from "./catalogue";

test("The Drop keeps the connected campaign separate from event listings", async ({ page, request }) => {
  const response = await request.get("/api/public/events");
  expect(response.ok(), "The public catalogue must be available").toBe(true);
  const catalogue = await response.json() as PublicCatalogue;
  expect(catalogue.version).toBe(1);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const drop = page.locator("#drop");
  await expect(page.locator(".active-night-experience > section").first()).toHaveAttribute("id", "drop");
  await expect(page.getByRole("heading", { level: 1, name: "Where are we going?" })).toHaveCount(1);
  await expect(page.getByText("Plans, sorted.", { exact: true })).toHaveCount(0);
  const art = drop.getByRole("region", { name: "Campaign artwork" });
  await expect(art.locator("img")).toHaveCount(3);
  await expect(art.locator("a, button")).toHaveCount(0);
  await expect(art.getByRole("img", { name: /find the Z in December/ })).toHaveCount(1);
  const browse = drop.getByRole("link", { name: "Browse all events" });
  await expectWebsiteDiscovery(page, catalogue);
  await expect(browse).toHaveCount(1);
  await expect(browse).toHaveAttribute("href", "/events");
  await expect(page.getByRole("heading", { level: 2, name: "The night has a Room." })).toBeVisible();
  await art.scrollIntoViewIfNeeded();
  expect(await art.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
  if (page.viewportSize()!.width > 640) {
    expect(await art.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  } else {
    await page.setViewportSize({ width: 320, height: 844 });
    await art.scrollIntoViewIfNeeded();
    await expect.poll(() => art.evaluate(node => node.scrollWidth - node.clientWidth)).toBeGreaterThan(0);
    await art.evaluate(node => { node.scrollLeft = node.scrollWidth; });
    await expect.poll(() => art.evaluate(node => {
      const end = node.querySelector("img:last-child")!.getBoundingClientRect();
      return Math.abs(end.right - node.getBoundingClientRect().right);
    })).toBeLessThan(2);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});
