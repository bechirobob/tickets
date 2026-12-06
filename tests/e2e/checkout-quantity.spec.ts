import { test, expect } from './analytics-fixture';
import AxeBuilder from '@axe-core/playwright';

test('two-step checkout preserves purchase limits, totals and tier changes', async ({ page, baseURL }) => {
  test.skip(!test.info().config.configFile?.endsWith('playwright.seev.config.ts'), 'Requires the isolated checkout fixture.');
  test.skip(!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname), 'Synthetic local inventory only.');
  await page.route('**/api/config/booking-fee?*', route => route.fulfill({ json: { percentage: 5 } }));
  await page.route('**/api/payments/initialize', route => route.abort());
  await page.goto('/checkout/after-dark-osu?step=payment&tier=general&quantity=7');
  const general = page.getByRole('group', { name: 'General admission quantity' });
  const generalCount = general.getByRole('status');
  const addGeneral = general.getByRole('button', { name: 'Add one General admission' });
  const continueButton = page.getByRole('button', { name: 'Continue to checkout' });
  await expect(addGeneral).toBeEnabled();
  await expect(continueButton).toBeEnabled();
  await expect(page.getByLabel('Full name')).toHaveCount(0);
  if (process.env.BECORE_CHECKOUT_PREVIEW === 'ordinary') await expect(page.locator('.preview-checkout-note')).toHaveCount(0);
  else await expect(page.getByText('Test checkout', { exact: true })).toBeVisible();
  await expect(generalCount).toHaveText('1');
  const box = (await addGeneral.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44);
  expect(box.height).toBeGreaterThanOrEqual(44);
  await addGeneral.focus();
  await expect(addGeneral).toBeFocused();
  await expect(page.getByRole('list', { name: 'Checkout progress' }).locator('[aria-current=step]')).toHaveText('Tickets & tables');
  for (let units = 2; units <= 6; units += 1) await addGeneral.click();
  await expect(generalCount).toHaveText('6');
  await expect(addGeneral).toBeDisabled();
  const removeGeneral = general.getByRole('button', { name: 'Remove one General admission' });
  for (let units = 6; units > 3; units -= 1) await removeGeneral.click();

  await expect(page.locator('.summary-lines')).toContainText('3 × General admission');
  await expect(page.locator('.summary-lines')).toContainText('GH₵360');
  await expect(page.locator('.summary-lines')).not.toContainText('Booking fee');
  const accessibility = await new AxeBuilder({ page }).include('.checkout-tier-groups').analyze();
  expect(accessibility.violations).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('ticket-selection.png'), fullPage: true });

  await continueButton.click();
  await expect(page).toHaveURL(url => url.searchParams.get('step') === 'payment' && url.searchParams.get('quantity') === '3');
  await expect(page.getByRole('heading', { name: 'Checkout', exact: true })).toBeFocused();
  const summary = page.getByRole('complementary', { name: 'Order summary' });
  await expect(summary.locator('.summary-lines')).toContainText('Booking fee (5%) GH₵18');
  await expect(summary.locator('.checkout-final-total')).toHaveText('Total GH₵378');
  await expect(summary.locator('.checkout-final-total')).toHaveCSS('border-top-width', '1px');
  await expect(page.locator('.checkout-main')).not.toContainText('Booking fee');

  await page.goBack();
  await expect(generalCount).toHaveText('3');
  await page.goForward();
  await expect(summary.locator('.checkout-final-total')).toHaveText('Total GH₵378');
  await page.getByRole('button', { name: 'Back to tickets' }).click();
  await expect(generalCount).toHaveText('3');
  await page.getByRole('button', { name: /^Table for 5/ }).click();
  const table = page.getByRole('group', { name: 'Table for 5 quantity' });
  await expect(table.getByRole('status')).toHaveText('1');
  const addTable = table.getByRole('button', { name: 'Add one Table for 5' });
  await addTable.click();
  await expect(addTable).toBeDisabled();
  await continueButton.click();
  await expect(summary).toContainText('Admissions included 10');
  await expect(summary.locator('.checkout-final-total')).toHaveText('Total GH₵1,785');
  if (process.env.BECORE_CHECKOUT_PREVIEW === 'ordinary') {
    await expect(summary.getByRole('radio', { name: /Pay 40% now/ })).toHaveCount(0);
  } else {
    const full = summary.getByRole('radio', { name: 'Pay in full' });
    const deposit = summary.getByRole('radio', { name: /Pay 40% now.*GH₵714/ });
    await expect(full).toBeChecked();
    await deposit.check();
    await expect(summary).toContainText('Due today GH₵714');
    await expect(summary).toContainText('Remaining GH₵1,071');
    await expect(summary).toContainText('This deposit holds the table.');
    await expect(page.getByRole('radio', { name: /Mobile Money/ })).toBeChecked();
    await full.check();
    await expect(summary).toContainText('Due today GH₵1,785');
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('checkout header keeps the logo clear and back navigation reachable', async ({ page, baseURL }) => {
  test.skip(!test.info().config.configFile?.endsWith('playwright.seev.config.ts'), 'Requires the isolated checkout fixture.');
  test.skip(!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname), 'Synthetic local inventory only.');
  await page.goto('/checkout/after-dark-osu');
  for (const width of [320, 375, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const header = page.locator('.checkout-header');
    const back = header.getByRole('link', { name: 'Back to event' });
    const home = header.getByRole('link', { name: 'BeCore Tickets' });
    await expect(back).toHaveAttribute('href', '/event/after-dark-osu');
    await expect(home).toHaveAttribute('href', '/');
    await expect(home).toBeVisible();
    const backBox = (await back.boundingBox())!;
    const logoBox = (await home.boundingBox())!;
    expect(backBox.width).toBeGreaterThanOrEqual(44);
    expect(backBox.height).toBeGreaterThanOrEqual(44);
    expect(logoBox.height).toBeGreaterThanOrEqual(44);
    expect(backBox.x + backBox.width + 8).toBeLessThanOrEqual(logoBox.x);
    expect(Math.abs(logoBox.x + logoBox.width / 2 - width / 2)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const reassurance = header.getByText('Secure checkout', { exact: true });
    await expect(reassurance).toHaveCount(1);
    if (width < 640) {
      await expect(back).toHaveText('Back to event');
      await expect(page.locator('.checkout-back__detail')).toBeHidden();
      await expect(reassurance).toBeHidden();
    } else {
      await expect(reassurance).toBeVisible();
    }
    await back.focus();
    await expect(back).toBeFocused();
    const accessibility = await new AxeBuilder({ page }).include('.checkout-header').analyze();
    expect(accessibility.violations).toEqual([]);
  }
  await page.setViewportSize({ width: 375, height: 812 });
  await page.locator('.checkout-header').getByRole('link', { name: 'Back to event' }).click();
  await expect(page).toHaveURL(/\/event\/after-dark-osu$/);
});
