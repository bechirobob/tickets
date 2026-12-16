import { test, expect } from "./analytics-fixture";

// These cases simulate provider timing through intercepted responses. WebKit
// service workers otherwise take over after the first poll and bypass routing.
test.use({ serviceWorkers: "block" });

const reference = "BCT-RETURN-REGRESSION";
const claim = "browser-regression-claim-with-more-than-forty-characters";
const returnPath = `/payment/return?reference=${reference}&claim=${claim}`;

test("payment return keeps its claim through pending verification and refresh", async ({ page }) => {
  let requests = 0;
  let paid = false;
  await page.route("**/api/customer/session", async (route) => {
    // The shared navigation also reads the current session. Only the return
    // page's POST carries the one-time payment claim.
    if (route.request().method() !== "POST") {
      await route.fulfill({ status: 401, json: { signedIn: false } });
      return;
    }
    expect(route.request().postDataJSON()).toEqual({ reference, claim, resumeCheckout: false });
    requests += 1;
    await route.fulfill({ status: paid ? 200 : 202, json: paid ? { signedIn: true, eventSlug: "after-dark-osu" } : { pending: true } });
  });
  await page.route("**/my-nights/after-dark-osu?welcome=1", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Your ticket</h1>" }));
  await page.goto(returnPath);
  await expect.poll(() => requests).toBeGreaterThanOrEqual(2);
  const waiting = page.locator('.payment-return--box-office');
  await expect(waiting.getByRole('heading', { name: 'Confirming your payment' })).toBeVisible();
  await expect(waiting).toHaveCSS('align-items', 'start');
  await expect(waiting.getByRole('link', { name: 'BeCore Tickets home' })).toHaveAttribute('href', '/');
  await expect(waiting.locator(':scope > div')).toHaveCSS('box-shadow', 'none');
  await expect(waiting.getByRole('list', { name: 'Checkout progress' }).locator('[aria-current=step]')).toHaveText('Processing');
  await expect(waiting.locator('.payment-confirmation-stub')).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`reference=${reference}&claim=${claim}$`));
  await expect(page.getByRole("heading", { name: "A small hold-up." })).toHaveCount(0);
  await page.reload();
  await expect.poll(() => requests).toBeGreaterThanOrEqual(3);
  paid = true;
  await expect(page.getByText("You’re in. Your ticket is ready in My Nights.")).toBeVisible({ timeout: 10_000 });
  await expect(waiting.getByRole('list', { name: 'Checkout progress' }).locator('[aria-current=step]')).toHaveText('Confirmation');
  await expect(waiting.locator('.payment-confirmation-stub')).toBeVisible();
  await expect(waiting.getByRole('heading', { name: 'All sorted.' })).toBeVisible();
  await expect(page).toHaveURL(/\/my-nights\/after-dark-osu\?welcome=1$/);
  expect(page.url()).not.toContain(claim);
});

test("a return whose URL was already cleared recovers the authenticated paid order", async ({ page }) => {
  await page.route("**/api/customer/session?paymentReturn=1", (route) => {
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: { signedIn: true, eventSlug: "after-dark-osu" } });
  });
  await page.route("**/my-nights/after-dark-osu?welcome=1", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Your ticket</h1>" }));
  await page.goto("/payment/return");
  await expect(page).toHaveURL(/\/my-nights\/after-dark-osu\?welcome=1$/);
});

test("an incomplete return without ownership never claims payment success", async ({ page }) => {
  await page.route("**/api/customer/session?paymentReturn=1", (route) => route.fulfill({ status: 401, json: { error: "Open My Nights to recover your ticket. Don’t pay again." } }));
  await page.goto("/payment/return");
  await expect(page.getByText("Open My Nights to recover your ticket. Don’t pay again.")).toBeVisible();
  await expect(page.getByText("Payment confirmed", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Open My Nights" })).toBeVisible();
});

test("a confirmed table deposit opens its balance without claiming ticket issuance", async ({ page }) => {
  const eventSlug = "on-the-guest-list-f349b";
  const balanceUrl = `/my-nights/${eventSlug}/balance`;
  await page.route("**/api/customer/session", route => route.request().method() === "POST"
    ? route.fulfill({ json: { signedIn: true, eventSlug, balanceUrl } })
    : route.fulfill({ status: 401, json: { signedIn: false } }));
  await page.route(`**${balanceUrl}`, route => route.fulfill({ contentType: "text/html", body: "<h1>Table reservations</h1>" }));
  await page.goto(returnPath);
  await expect(page).toHaveURL(url => url.pathname === balanceUrl && !url.search);
  await expect(page.getByRole("heading", { name: "Table reservations" })).toBeVisible();
});
