import { expect, test } from './catalogue';

test('payment footer only lists enabled methods', async ({ page }, info) => {
  await page.goto('/');
  const payments = page.getByRole('region', { name: 'Payments', exact: true });
  await expect(payments).not.toContainText(/Crypto|USDC/i);
  await expect(payments.getByRole('img', { name: 'MTN MoMo' })).toBeVisible();
  await expect(payments.getByRole('img', { name: 'Visa' })).toBeVisible();
  await expect(payments).not.toContainText('Coming soon');
  await expect(payments.getByRole('img', { name: 'Seev', exact: true })).toBeVisible();
  await expect(payments.getByRole('img', { name: 'Paystack', exact: true })).toBeVisible();
  await expect(payments).toContainText('Accepted payment methods');
  await payments.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('payment-labels.png') });
});

test('payment help covers table deposits and full payment before issuance', async ({ page }) => {
  await page.goto('/help#payment-methods');
  const guide = page.locator('#payment-methods');
  await expect(guide).toHaveAttribute('open', '');
  await expect(guide.locator('summary')).toContainText('Pay with Mobile Money or card');
  await expect(guide).not.toContainText(/Crypto|USDC/i);
  await expect(guide).toContainText('40% deposit');
  await expect(guide).toContainText('once the full payment is confirmed');
});

test('payment copy leaves pending event dates unchanged', async ({ page, catalogue }) => {
  const pending = catalogue.events.find(event => event.scheduleStatus === 'coming_soon');
  test.skip(!pending, 'No coming-soon event in this catalogue');
  await page.goto(`/event/${pending!.slug}`);
  await expect(page.locator('.event-coming-soon')).toContainText(pending!.fullDate);
  await expect(page.locator('.event-coming-soon')).toContainText('The exact date is still under wraps.');
});
