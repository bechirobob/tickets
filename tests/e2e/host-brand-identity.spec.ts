import { test, expect, retiredOctober, nextWebsiteEvents } from './catalogue';
import type { Page } from '@playwright/test';
import type { PublicCatalogue } from '../../lib/public-event';
import AxeBuilder from '@axe-core/playwright';
import { writeFile } from 'node:fs/promises';
import type { Locator } from '@playwright/test';

async function visitBrandedEvent(page: Page, catalogue: PublicCatalogue) {
  if (!await retiredOctober(page, catalogue)) {
    await page.goto('/event/sun-chasers-labadi');
    return null;
  }
  const upcoming = nextWebsiteEvents(catalogue, Date.parse(catalogue.updatedAt));
  const listing = upcoming.find(event => catalogue.screens?.some(screen =>
    screen.event.slug === event.slug && screen.host?.brandName === 'The Yorke Way'));
  expect(listing, 'A current branded listing is required').toBeDefined();
  await page.goto('/event/' + listing!.slug);
  await expect(page.getByRole('heading', { level: 1, name: listing!.title, exact: true })).toBeVisible();
  return listing!;
}

async function readyPortrait(page: Page, selector: string) {
  const portrait = page.locator(selector);
  await portrait.scrollIntoViewIfNeeded();
  for (const image of await portrait.locator('img').all()) {
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0)).toBe(true);
    await image.evaluate((element: HTMLImageElement) => element.decode());
  }
}

async function expectHostButton(host: Locator) {
  await expect(host.locator('.event-host__meta')).not.toContainText('Accra');
  const portrait = await host.locator('.event-host__portrait').boundingBox();
  const brand = await host.locator('.host-brand-eyebrow').boundingBox();
  const button = host.getByRole('link', { name: 'View Host', exact: true });
  const target = await button.boundingBox();
  expect(portrait!.y).toBeCloseTo(brand!.y, 0);
  expect(portrait!.width).toBe(80);
  expect(target!.x).toBeCloseTo(brand!.x, 0);
  for (const selector of ['h2', '.event-host__meta']) {
    expect((await host.locator(selector).boundingBox())!.x).toBeCloseTo(brand!.x, 0);
  }
  expect((await host.locator('.event-host__meta').boundingBox())!.height).toBe(20);
  const seal = await host.locator('.host-portrait__seal').boundingBox();
  expect(seal!.width).toBe(28);
  expect(brand!.x - seal!.x - seal!.width).toBeGreaterThanOrEqual(12);
  expect(target!.width).toBeGreaterThanOrEqual(44);
  expect(target!.height).toBeGreaterThanOrEqual(44);
  await expect(button).toHaveAttribute('href', '/hosts/kofi-bills');
  await expect(button).toHaveCSS('text-decoration-line', 'none');
  await expect(button).toHaveCSS('border-radius', '6px');
  await button.focus();
  await button.press('Tab');
  await host.page().keyboard.press('Shift+Tab');
  await expect(button).toBeFocused();
  await expect(button).toHaveCSS('outline-style', 'solid');
  await expect(button).toHaveCSS('outline-width', '2px');
  await button.evaluate(element => (element as HTMLElement).blur());
  const background = await button.evaluate(element => getComputedStyle(element).backgroundColor);
  expect(background).not.toBe('rgba(0, 0, 0, 0)');
  await button.hover();
  await expect(button).not.toHaveCSS('background-color', background);
  await host.page().mouse.move(0, 0);
}

async function hostSpacing(host: Locator) {
  return host.evaluate(element => {
    const brand = element.querySelector('.host-brand-eyebrow')!, name = element.querySelector('h2')!, meta = element.querySelector('.event-host__meta')!, link = element.querySelector('a')!, portrait = element.querySelector('.host-portrait')!, seal = element.querySelector('.host-portrait__seal')!;
    const b = brand.getBoundingClientRect(), n = name.getBoundingClientRect(), m = meta.getBoundingClientRect(), l = link.getBoundingClientRect(), p = portrait.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      hostHeight: element.getBoundingClientRect().height,
      brandToName: n.top - b.bottom, nameToMeta: m.top - n.bottom, metaToLink: l.top - m.bottom,
      linkHeight: l.height, paddingTop: parseFloat(style.paddingTop), paddingBottom: parseFloat(style.paddingBottom),
      nameFontSize: parseFloat(getComputedStyle(name).fontSize), nameLineHeight: parseFloat(getComputedStyle(name).lineHeight),
      brandFontSize: parseFloat(getComputedStyle(brand).fontSize), metaFontSize: parseFloat(getComputedStyle(meta).fontSize),
      portraitWidth: p.width, portraitHeight: p.height, sealWidth: seal.getBoundingClientRect().width,
    };
  });
}

function expectCandidateHostSpacing(actual: Awaited<ReturnType<typeof hostSpacing>>) {
  expect(actual.brandToName).toBeCloseTo(2, 0);
  expect(actual.nameToMeta).toBeCloseTo(4, 0);
  expect(actual.metaToLink).toBeCloseTo(8, 0);
  expect(actual.linkHeight).toBeGreaterThanOrEqual(44);
  expect(actual.paddingTop).toBe(16);
  expect(actual.paddingBottom).toBe(16);
  expect(actual.nameFontSize).toBe(25);
  expect(actual.brandFontSize).toBe(13);
  expect(actual.metaFontSize).toBe(13);
  expect(actual.portraitWidth).toBe(80);
  expect(actual.sealWidth).toBe(28);
}

async function recordHostSpacing(page: Page, host: Locator, filename: string) {
  // Actual layout is checked in every browser, including the ordinary Candidate suite.
  const actual = await hostSpacing(host);
  expectCandidateHostSpacing(actual);
  // Historical comparison is additional evidence requested only by isolated preview jobs.
  // Do not catch failures here: an explicitly requested comparison must complete.
  if (process.env.BECORE_ISOLATED_PREVIEW !== 'true') return;
  // Controlled CSS comparison, not a claim that the old release was rebuilt.
  // These are the exact prior spacing declarations from 7013070856ed3dc9cfb81693b5c70df19005c0e9.
  // Serve the fixture as a same-origin stylesheet so production style-src 'self' stays enforced.
  const baselineUrl = new URL('/__e2e__/yorke-spacing-baseline.css', page.url()).href;
  await page.route(baselineUrl, route => route.fulfill({ contentType: 'text/css', body: `
    .event-host--branded { padding: 26px 0; }
    .event-host--branded .event-host__portrait { margin-top: 22px; }
    .event-host.event-host--branded .host-brand-eyebrow { margin-bottom: 4px; }
    .event-host--branded h2 { margin: 0 0 6px; line-height: inherit; }
    .event-host--branded a { display: inline-flex; width: auto; margin-top: 12px; padding: 0 0 4px; border: 0; border-bottom: 1px solid #77746d; border-radius: 0; background: transparent; color: inherit; }
  ` }));
  const baseline = await page.addStyleTag({ url: baselineUrl });
  const before = await hostSpacing(host);
  await baseline.evaluate(element => { element.parentNode?.removeChild(element); });
  await page.unroute(baselineUrl);
  const after = await hostSpacing(host);
  expect(after.hostHeight).toBeLessThan(before.hostHeight - 30);
  expectCandidateHostSpacing(after);
  for (const key of ['nameFontSize', 'brandFontSize', 'metaFontSize', 'portraitWidth', 'portraitHeight', 'sealWidth'] as const) expect(after[key]).toBe(before[key]);
  await writeFile(test.info().outputPath(filename), JSON.stringify({ sourceSha: process.env.BECORE_RELEASE_SHA ?? null, baselineSourceSha: '7013070856ed3dc9cfb81693b5c70df19005c0e9', method: 'Candidate screenshots captured before comparison; prior spacing applied temporarily to the same DOM, then removed before candidate geometry measurement.', viewport: page.viewportSize(), before, after }, null, 2));
}

test.beforeEach(async ({ page, request }, info) => {
  await page.setViewportSize({ width: info.project.name === 'desktop-chromium' ? 1280 : 390, height: 900 });
  if (process.env.BECORE_ISOLATED_PREVIEW === 'true') {
    const version = await (await request.get('/api/version')).json();
    expect(version.revision).toBe(process.env.BECORE_RELEASE_SHA);
  }
});

test('The Yorke Way signature preserves Kofi’s personal profile and source artwork', async ({ page }) => {
  await page.goto('/hosts/kofi-bills');
  await expect(page.getByRole('heading', { name: 'Kofi Bills', exact: true })).toBeVisible();
  await expect(page.locator('#host-name')).toHaveText('Kofi Bills');
  await expect(page.locator('.host-ticket--profile .host-ticket__bio')).toContainText('Henry Yorke');
  await expect(page.locator('.host-ticket--profile .host-ticket__brand')).toContainText('Verified host');
  await expect(page.locator('.host-ticket--profile .host-ticket__stub .host-portrait__image')).toHaveAttribute('src', '/hosts/kofi-bills.webp');
  await readyPortrait(page, '.host-ticket--profile .host-ticket__stub .host-portrait');
  const signature = page.locator('.host-ticket--profile .host-ticket__copy > .hosts-box-office__label');
  await expect(signature).toHaveText('The Yorke Way');
  const seal = page.locator('.host-ticket--profile .host-ticket__stub .host-portrait__seal');
  await expect(seal.locator('img')).toHaveAttribute('src', '/hosts/the-yorke-way.svg');
  await expect.poll(() => seal.locator('img').evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
  const size = await seal.boundingBox(), portrait = await page.locator('.host-ticket--profile .host-ticket__stub .host-portrait__image').boundingBox();
  expect(size?.width).toBe(page.viewportSize()!.width > 600 ? 52 : 32);
  expect(size?.height).toBe(size?.width);
  expect(size!.y).toBeGreaterThan(portrait!.y + portrait!.height / 2);
  expect(size!.x + size!.width).toBeCloseTo(portrait!.x + portrait!.width + (page.viewportSize()!.width > 600 ? 8 : 6), 0);
  const brandBox = await signature.boundingBox(), nameBox = await page.locator('#host-name').boundingBox();
  const identityGap = nameBox!.y - brandBox!.y - brandBox!.height;
  expect(identityGap).toBeGreaterThanOrEqual(0);
  expect(identityGap).toBeLessThanOrEqual(12);
  expect(nameBox!.height).toBeGreaterThan(brandBox!.height);
  await expect(seal).toHaveCSS('box-shadow', 'none');
  await expect(page.getByRole('link', { name: /Instagram/ })).toHaveAttribute('href', 'https://www.instagram.com/mr.yorke/');
  await expect(page.getByRole('link', { name: /Snapchat/ })).toHaveAttribute('href', 'https://www.snapchat.com/add/kofi_billz123');
  expect((await new AxeBuilder({ page }).include('.hosts-box-office').analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId('brand-arrival'), 'Target screenshot must not capture the opening scene').toBeHidden();
  await page.screenshot({ path: test.info().outputPath('yorke-profile.png'), fullPage: true, scale: 'css' });
});

test('linked event gives the host a subordinate brand credit without replacing organizer or poster', async ({ page, catalogue }) => {
  const listing = await visitBrandedEvent(page, catalogue);
  const host = page.locator('.event-host').filter({ has: page.getByRole('heading', { name: 'Kofi Bills', exact: true }) });
  await expect(host.locator('.host-brand-eyebrow')).toHaveText('The Yorke Way');
  await readyPortrait(page, '.event-host .host-portrait');
  await expect(host.locator('.host-portrait__seal img')).toHaveAttribute('src', '/hosts/the-yorke-way.svg');
  await expectHostButton(host);
  await expect(host.locator('.host-brand-eyebrow')).toHaveCSS('text-transform', 'none');
  await expect(host.getByRole('link', { name: 'View Host', exact: true })).toHaveAttribute('href', '/hosts/kofi-bills');
  await expect(page.locator('.event-detail-poster img')).toHaveAttribute('src', listing?.image ?? /on-the-guest-list/);
  if (listing) await expect(page.locator('.event-detail-story')).toContainText(listing.lineup);
  else await expect(page.locator('.event-detail-story')).toContainText('Club House Inc');
  expect((await new AxeBuilder({ page }).include('.event-host').analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId('brand-arrival'), 'Target screenshot must not capture the opening scene').toBeHidden();
  await page.screenshot({ path: test.info().outputPath('yorke-event.png'), fullPage: true, scale: 'css' });
  await expect(page.getByTestId('brand-arrival'), 'Target screenshot must not capture the opening scene').toBeHidden();
  await page.locator('.event-detail-story').screenshot({ path: test.info().outputPath('yorke-event-host.png'), scale: 'css' });
  await recordHostSpacing(page, host, 'yorke-host-spacing.json');
  await host.getByRole('link', { name: 'View Host', exact: true }).click();
  await expect(page.locator('.host-ticket--profile .host-ticket__copy > .hosts-box-office__label')).toHaveText('The Yorke Way');
});

test('the portrait seal and brand hierarchy stay contained on a 320px phone', async ({ page, catalogue }) => {
  test.skip(test.info().project.name === 'desktop-chromium', 'Narrow phone evidence uses the phone browser context.');
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto('/hosts/kofi-bills');
  const seal = page.locator('.host-ticket--profile .host-ticket__stub .host-portrait__seal');
  await readyPortrait(page, '.host-ticket--profile .host-ticket__stub .host-portrait');
  await expect(seal).toBeVisible();
  expect((await seal.boundingBox())!.width).toBe(32);
  await expect(page.locator('.host-ticket--profile .host-ticket__brand')).toContainText('Verified host');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId('brand-arrival'), 'Target screenshot must not capture the opening scene').toBeHidden();
  const nextNight = page.getByRole('link', { name: 'Browse events', exact: true });
  await expect(nextNight).toHaveAttribute('href', '/events');
  // Scroll to the viewport edge deliberately: the document's dock clearance
  // must keep the link reachable without centering it or hiding navigation.
  await nextNight.evaluate(element => element.scrollIntoView({ block: 'end', behavior: 'instant' }));
  await nextNight.focus();
  await expect(nextNight).toBeFocused();
  const viewportProof = await nextNight.evaluate(element => {
    const box = element.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2;
    const hit = document.elementFromPoint(x, y);
    return { width: innerWidth, height: innerHeight, box: { x: box.x, y: box.y, width: box.width, height: box.height }, reachable: y >= 0 && y < innerHeight && !!hit && element.contains(hit), hit: hit?.tagName };
  });
  console.log('HOST_NARROW_VIEWPORT ' + JSON.stringify(viewportProof));
  expect(viewportProof.reachable, 'The real bottom navigation must not cover the profile destination').toBe(true);
  await page.screenshot({ path: test.info().outputPath('yorke-profile-narrow.png'), fullPage: false, scale: 'css' });
  await nextNight.tap();
  await expect(page).toHaveURL(/\/events$/);
  // Client navigation updates the URL before its destination has rendered.
  await expect(page.getByRole('heading', { name: 'The Drop', exact: true })).toBeVisible();
  await visitBrandedEvent(page, catalogue);
  await expect(page.locator('.event-host .host-brand-eyebrow')).toHaveText('The Yorke Way');
  await readyPortrait(page, '.event-host .host-portrait');
  await expect(page.locator('.event-host .host-portrait__seal')).toBeVisible();
  await expectHostButton(page.locator('.event-host--branded'));
  expect((await new AxeBuilder({ page }).include('.event-host').analyze()).violations).toEqual([]);
  await expect(page.getByTestId('brand-arrival'), 'Target screenshot must not capture the opening scene').toBeHidden();
  await page.locator('.event-detail-story').screenshot({ path: test.info().outputPath('yorke-event-host-narrow.png'), scale: 'css' });
  await recordHostSpacing(page, page.locator('.event-host--branded'), 'yorke-host-spacing-narrow.json');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test('host directory uses the same portrait seal and one display name', async ({ page }) => {
  await page.goto('/hosts');
  const host = page.getByRole('region', { name: 'Host directory' }).getByRole('article').filter({ has: page.getByRole('heading', { name: 'Kofi Bills', exact: true }) });
  await readyPortrait(page, '.host-ticket--directory:has(h2:text-is("Kofi Bills")) .host-portrait');
  await expect(host.locator('.host-portrait__seal img')).toHaveAttribute('src', '/hosts/the-yorke-way.svg');
  await expect(host.locator('h2')).toHaveText('Kofi Bills');
  await expect(host.getByRole('heading', { level: 2, name: 'Kofi Bills', exact: true })).toHaveCount(1);
  await expect(host).toContainText('Verified host');
  await expect(host.locator('.host-ticket__brand')).toHaveText('The Yorke Way');
  await expect(host).not.toContainText('Henry Yorke');
  const profileLink = host.getByRole('link', { name: 'View host: Kofi Bills', exact: true });
  await expect(profileLink).toHaveAttribute('href', '/hosts/kofi-bills');
  expect((await profileLink.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await expect(page.getByTestId('brand-arrival'), 'Target screenshot must not capture the opening scene').toBeHidden();
  await page.screenshot({ path: test.info().outputPath('yorke-directory.png'), fullPage: true, scale: 'css' });
});
