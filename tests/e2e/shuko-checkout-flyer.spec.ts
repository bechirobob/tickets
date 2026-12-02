import { execFileSync } from "node:child_process";
import { mkdir, open, unlink } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, test } from "./analytics-fixture";

const eventPath = "/event/shuko-clubhouse";
const checkoutPath = "/checkout/shuko-clubhouse";
const flyerPath = "/announcements/shuko-clubhouse.webp";

test.use({ serviceWorkers: "block" });

function removeLocalFlyerFixture() {
  // Remove only rows owned by this fixture, never an existing Shuko record.
  execFileSync("npx", ["--no-install", "wrangler", "d1", "execute", "DB",
    "--local", "--persist-to", ".wrangler/state", "--command", [
      "DELETE FROM event_ticket_tiers WHERE id='shuko-flyer-fixture-single' AND event_slug='shuko-clubhouse'",
      "DELETE FROM event_registration_settings WHERE event_slug='shuko-clubhouse' AND EXISTS (SELECT 1 FROM curated_event_records WHERE id='shuko-flyer-fixture' AND slug='shuko-clubhouse')",
      "DELETE FROM curated_event_records WHERE id='shuko-flyer-fixture' AND slug='shuko-clubhouse'",
      "DELETE FROM party_submissions WHERE id='shuko-flyer-fixture'",
    ].join("; ")], { stdio: "inherit", timeout: 15_000 });
}


// Parallel local browser projects share the same D1 fixture. Hold the
// ownership lock through the assertions and cleanup; external runs never lock.
async function lockLocalFlyerFixture() {
  await mkdir(".wrangler", { recursive: true });
  const path = ".wrangler/shuko-flyer-fixture.lock";
  const until = Date.now() + 125_000;
  for (;;) {
    try {
      const lock = await open(path, "wx", 0o600);
      return async () => {
        try { await lock.close(); } finally { await unlink(path); }
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= until) throw new Error("Timed out waiting for the isolated Shuko fixture lock");
      await sleep(100);
    }
  }
}

test("the official Shuko flyer renders on both checkout steps without requesting payment", async ({ page, request, baseURL }, info) => {
  if (!baseURL) throw new Error("The flyer check requires a configured site origin");
  const origin = new URL(baseURL).origin;
  // The main browser suite uses an isolated local worker, but unlike the
  // flyer-only job it does not pre-seed this event. External runs stay read-only.
  const isolated = !process.env.E2E_BASE_URL && origin === "http://127.0.0.1:8788";
  let created = false;
  let unlock: (() => Promise<void>) | undefined;
  if (isolated) {
    test.setTimeout(process.env.CI ? 60_000 : 185_000);
    unlock = await lockLocalFlyerFixture();
  }
  try {
    if (isolated) {
      const existing = await request.get(eventPath);
      if (existing.status() === 404) {
        execFileSync(process.execPath, ["scripts/prepare-shuko-flyer-fixture.mjs"], { stdio: "inherit", timeout: 15_000 });
        created = true;
      }
    }
    const paymentRequests: string[] = [];
    await page.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/payments/")) paymentRequests.push(url.pathname);
      if (url.origin !== origin || url.pathname.startsWith("/api/payments/") || !["GET", "HEAD"].includes(request.method())) {
        await route.abort();
      } else {
        await route.fallback();
      }
    });

    const exactFlyer = new URL(flyerPath, origin).href;
    const resolvedImage = async (image: import("@playwright/test").Locator) => {
      const source = await image.getAttribute("src");
      return source ? new URL(source, origin).href : null;
    };
    const response = await page.goto(eventPath);
    expect(response?.ok()).toBe(true);
    const listing = page.locator(".shuko-listing");
    await expect.poll(() => resolvedImage(listing.locator(".shuko-listing__flyer > img"))).toBe(exactFlyer);
    const link = listing.getByRole("link", { name: "Tickets & Tables", exact: true });
    await expect(link).toHaveAttribute("href", checkoutPath);
    await link.click();
    await expect(page).toHaveURL(url => url.pathname === checkoutPath && !url.search);

    const checkout = page.locator("main.shuko-checkout");
    const mark = checkout.locator(".checkout-event-mark");
    const flyer = mark.locator("img");
    const assertFlyer = async (step: string) => {
      await expect(flyer).toBeVisible();
      await expect.poll(() => resolvedImage(flyer)).toBe(exactFlyer);
      await expect(flyer).toHaveCSS("object-fit", "contain");
      await expect.poll(() => flyer.evaluate((image: HTMLImageElement) =>
        image.complete && image.naturalWidth > 0 && image.naturalHeight > image.naturalWidth)).toBe(true);
      await mark.screenshot({ path: info.outputPath(`shuko-flyer-${step}.png`) });
    };

    await expect(checkout.getByRole("heading", { name: "Your night starts here.", exact: true })).toBeVisible();
    await assertFlyer("selection");
    await checkout.locator(".shuko-pick-row:not(.sold-out)").first()
      .getByRole("button", { name: /^Add one / }).click();
    await checkout.getByRole("button", { name: "Continue to checkout", exact: true }).click();
    await expect(page).toHaveURL(url => url.pathname === checkoutPath && url.searchParams.get("step") === "payment");
    await expect(checkout.getByRole("heading", { name: "Checkout", exact: true })).toBeVisible();
    await assertFlyer("checkout");
    expect(paymentRequests).toEqual([]);
  } finally {
    try {
      if (created) removeLocalFlyerFixture();
    } finally {
      await unlock?.();
    }
  }
});
