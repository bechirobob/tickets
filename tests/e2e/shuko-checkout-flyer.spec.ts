import { expect, test } from "./analytics-fixture";

const eventPath = "/event/shuko-clubhouse";
const checkoutPath = "/checkout/shuko-clubhouse";
const flyerPath = "/announcements/shuko-clubhouse.webp";

test.use({ serviceWorkers: "block" });

test("the official Shuko flyer renders on both checkout steps without requesting payment", async ({ page, baseURL }, info) => {
  if (!baseURL) throw new Error("The flyer check requires a configured site origin");
  const origin = new URL(baseURL).origin;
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
});
