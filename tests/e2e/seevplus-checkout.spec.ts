import { test, expect } from "./analytics-fixture";
import AxeBuilder from "@axe-core/playwright";
import { captureConsentPreview } from "./booking-consent";

test("SeevPlus stays compact and sends the selected provider without exposing credentials", async ({ page }) => {
  test.skip(!test.info().config.configFile?.endsWith("playwright.seev.config.ts"), "Requires the isolated SeevPlus UI configuration.");
  let paymentRequests = 0;
  await page.route("**/api/payments/initialize", async (route) => {
    paymentRequests += 1;
    expect(route.request().postDataJSON()).toMatchObject({ paymentProvider: "seevplus", paymentMethod: "mobile_money", acceptedPolicies: true, platformAnnouncementsOptIn: paymentRequests > 1 });
    expect(route.request().postDataJSON()).not.toHaveProperty("announcementsOptIn");
    expect(route.request().headers()["idempotency-key"]).toBeTruthy();
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Test payment stopped before contacting SeevPlus." }) });
  });
  // Slow script loading must not accept details before React can retain them.
  let releaseScripts!: () => void;
  const scriptsReady = new Promise<void>(resolve => { releaseScripts = resolve; });
  await page.route(url => url.pathname.endsWith(".js"), async route => { await scriptsReady; await route.continue(); });
  const paymentButton = page.locator(".order-summary button.pay-button");
  try {
    await page.goto("/checkout/after-dark-osu", { waitUntil: "commit" });
    await expect(page.getByLabel("Full name")).toBeDisabled();
    await expect(paymentButton).toBeDisabled();
    await expect(paymentButton).toHaveAttribute("aria-busy", "true");
    await expect(paymentButton).toHaveText("Preparing checkout…");
    if (!await paymentButton.isVisible()) {
      const layout = await paymentButton.evaluate(button => {
        const ancestors = [];
        for (let element: Element | null = button; element; element = element.parentElement) {
          const { display, visibility, contentVisibility } = getComputedStyle(element);
          const { width, height } = element.getBoundingClientRect();
          ancestors.push({ tag: element.tagName, hidden: element.hasAttribute("hidden"), display, visibility, contentVisibility, width, height });
        }
        return ancestors;
      });
      console.info("Checkout payment layout with scripts held:", JSON.stringify(layout));
    }
  } finally { releaseScripts(); }
  await expect(page.getByLabel("Full name")).toBeEnabled();
  await expect(paymentButton).toBeVisible();
  await expect(paymentButton).toBeEnabled();
  await expect(paymentButton).toHaveAccessibleName("Choose a payment method");
  await expect(page.getByRole("radio", { name: /Crypto USDC/ })).toHaveCount(0);
  const updates = page.getByRole("checkbox", { name: "Keep me posted on new nights from BeCore Tickets." });
  await expect(page.locator(".checkout-main").getByRole("checkbox")).toHaveCount(2);
  await expect(updates).not.toBeChecked();
  await expect(updates).not.toHaveAttribute("required", "");
  await expect(page.getByRole("checkbox", { name: /I accept the ticket terms/ })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Receive notifications for this event and host." })).toHaveCount(0);
  const rows = await page.locator(".checkout-consent").evaluateAll(labels => labels.map(label => {
    const row = label.getBoundingClientRect();
    const box = label.querySelector('input')!.getBoundingClientRect();
    const text = label.querySelector('span')!.getBoundingClientRect();
    const style = getComputedStyle(label);
    return { top: row.top, bottom: row.bottom, height: row.height, boxWidth: box.width, boxHeight: box.height, boxLeft: box.left, gap: text.left - box.right, fontSize: style.fontSize, shadow: style.boxShadow };
  }));
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.height).toBeGreaterThanOrEqual(44);
    expect(row.height).toBeLessThanOrEqual(60);
    expect(row.boxWidth).toBe(20);
    expect(row.boxHeight).toBe(20);
    expect(row.gap).toBe(8);
    expect(row.fontSize).toBe('13px');
    expect(row.shadow).toBe('none');
  }
  expect(rows[1].top).toBeGreaterThanOrEqual(rows[0].bottom);
  expect(rows[1].boxLeft).toBe(rows[0].boxLeft);
  const details = (await page.locator('.form-grid').boundingBox())!;
  expect(Math.abs(rows[0].boxLeft - details.x)).toBeLessThanOrEqual(1);
  await captureConsentPreview(page, '.checkout-consents', test.info().outputPath('checkout-consent-default.png'));
  // Filling buyer details alone must produce guidance, not a silently disabled button.
  await page.getByLabel("Full name").fill("Test Buyer");
  await page.getByLabel("Phone number").fill("0240000000");
  await page.getByLabel("Email address").fill("test@example.com");
  await page.getByRole("button", { name: "Choose a payment method", exact: true }).click();
  await expect(page.locator("#checkout-payment-message")).toHaveText("Choose a payment method before continuing.");
  await expect(page.getByRole("radio", { name: "Mobile Money", exact: false })).toBeFocused();
  expect(paymentRequests).toBe(0);
  await page.getByRole("radio", { name: "Mobile Money", exact: false }).check();
  const chooser = page.getByRole("group", { name: "Pay through" });
  await expect(chooser).toBeVisible();
  await chooser.getByRole("radio", { name: "SeevCash", exact: true }).check();
  await expect(page.getByRole("radiogroup", { name: "Choose mobile money service" })).toHaveCount(0);
  await expect(page.getByText("Choose your network and approve payment on SeevCash.")).toBeVisible();
  await page.getByRole("button", { name: /Pay with MoMo/ }).click();
  await expect(page.locator("#checkout-payment-message")).toHaveText("Tick the ticket terms, refund rules and privacy checkbox to continue.");
  await expect(page.getByRole("checkbox", { name: /I accept the ticket terms/ })).toBeFocused();
  expect(paymentRequests).toBe(0);
  await page.getByRole("checkbox", { name: /I accept the ticket terms/ }).check();
  await page.getByLabel("Email address").fill("invalid-email");
  await page.getByRole("button", { name: /Pay with MoMo/ }).click();
  await expect(page.locator("#checkout-payment-message")).toHaveText("Add a valid email for your ticket and receipt.");
  await expect(page.getByLabel("Email address")).toBeFocused();
  expect(paymentRequests).toBe(0);
  await page.getByLabel("Email address").fill("test@example.com");
  await page.getByRole("button", { name: /Pay with MoMo/ }).click();
  await expect(page.locator("#checkout-payment-message")).toHaveText("Test payment stopped before contacting SeevPlus.");
  expect(paymentRequests).toBe(1);
  await expect(updates).not.toBeChecked();
  await updates.check();
  await page.getByRole("button", { name: /Pay with MoMo/ }).click();
  await expect(page.locator("#checkout-payment-message")).toHaveText("Test payment stopped before contacting SeevPlus.");
  expect(paymentRequests).toBe(2);
  await expect(updates).toBeChecked();
  await expect(page.getByLabel("Full name")).toHaveValue("Test Buyer");
  await expect(page.getByLabel("Email address")).toHaveValue("test@example.com");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  expect(await page.content()).not.toContain("ui-test-only");
  const a11y = await new AxeBuilder({ page }).include(".checkout-provider-choice").include(".checkout-consent").analyze();
  expect(a11y.violations).toEqual([]);
  await page.screenshot({ path: `test-results/seevplus-${test.info().project.name}.png`, fullPage: true });
  await page.getByRole("radio", { name: "Card", exact: false }).first().check();
  await expect(chooser).toHaveCount(0);
  await expect(page.getByText("Paystack handles the money. We handle the night.")).toBeVisible();
});
