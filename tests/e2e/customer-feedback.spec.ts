import AxeBuilder from "@axe-core/playwright";
import { expect, test, expectWebsiteDiscovery, nextWebsiteEvents } from "./catalogue";

// A controlling service worker can bypass Playwright routes in WebKit.
// These request-failure tests must always use their mocks, never a live write.
test.use({ serviceWorkers: "block" });

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

test("a failed recovery preserves the email and allows a successful retry", async ({ page }) => {
  await page.route("**/api/customer/my-nights", (route) => route.fulfill({ status: 401, json: { error: "Sign in" } }));
  let attempts = 0;
  await page.route("**/api/customer/recovery", async (route) => {
    attempts += 1;
    expect(route.request().postDataJSON()).toEqual({ email: "recovery@example.com" });
    await route.fulfill(attempts === 1
      ? { status: 503, json: { error: "Email recovery is temporarily unavailable. Please try again." } }
      : { status: 202, json: { message: "If that email has tickets, a link is on its way." } });
  });
  await page.goto("/my-nights");
  const email = page.getByLabel("Booking or registration email");
  await email.fill("recovery@example.com");
  const submit = page.getByRole("button", { name: "Email my access link" });
  await submit.click();
  await expect(page.getByRole("alert")).toContainText("temporarily unavailable");
  expect(attempts).toBe(1);
  await expect(email).toHaveValue("recovery@example.com");
  await expect(submit).toBeEnabled();
  await expect(page.getByText("Check your email", { exact: true })).toHaveCount(0);
  await submit.click();
  await expect(page.getByRole("button", { name: "Check your email" })).toBeDisabled();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(attempts).toBe(2);
});

test("sharing has a usable manual fallback when browser capabilities fail", async ({ page, eventSlug }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { configurable: true, value: async () => { throw new DOMException("Unavailable", "NotAllowedError"); } });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new DOMException("Unavailable", "NotAllowedError"); } } });
  });
  await page.goto(`/event/${eventSlug}`);
  const share = page.getByRole("button", { name: "Share", exact: true });
  await share.click();
  await expect(page.locator(".event-share__feedback").getByRole("status")).toContainText("Select the link below");
  const link = page.getByLabel("Event link", { exact: true });
  await expect(link).toHaveValue(new RegExp(`/event/${eventSlug}$`));
  await link.focus();
  const selection = await link.evaluate((element: HTMLInputElement) => ({ start: element.selectionStart, end: element.selectionEnd, length: element.value.length }));
  expect(selection).toEqual({ start: 0, end: selection.length, length: selection.length });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await link.press("Escape");
  await expect(page.locator(".event-share__feedback")).toHaveCount(0);
  await expect(share).toBeFocused();
});

test("a cancelled native share stays quiet and clipboard success is accurately labelled", async ({ page, eventSlug }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { configurable: true, value: async () => { throw new DOMException("Cancelled", "AbortError"); } });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => undefined } });
  });
  await page.goto(`/event/${eventSlug}`);
  const share = page.getByRole("button", { name: "Share", exact: true });
  await share.click();
  await expect(share).toHaveAttribute("aria-busy", "false");
  await expect(page.locator(".event-share__feedback")).toHaveCount(0);
  await page.evaluate(() => Object.defineProperty(navigator, "share", { configurable: true, value: undefined }));
  await share.click();
  await expect(page.locator(".event-share__feedback").getByRole("status")).toHaveText("Link copied. Send it to the usual suspects.");
  await expect(page.getByLabel("Event link", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Got it" }).click();
  await expect(share).toBeFocused();
});

test("filtering keeps search focus and reduced motion leaves posters still", async ({ page, catalogue }) => {
  const localFixture = !process.env.E2E_BASE_URL;
  if (localFixture) {
    // Match the existing fixed-launch browser fixture. Braai remains listed,
    // but has passed in real time; Kempinski must not be relisted for this test.
    expect(catalogue.events.find(event => event.slug === "the-weekend-braai")).toMatchObject({ startsAt: "2026-09-20T14:00:00.000Z" });
    await page.clock.setFixedTime(new Date("2026-09-19T12:00:00Z"));
  }
  // External audits retain current time and their actual published listings.
  await page.goto("/events");
  if (!await expectWebsiteDiscovery(page, catalogue)) return;
  const search = page.getByRole("searchbox", { name: "Search events, artists or venues" });
  if (!nextWebsiteEvents(catalogue, localFixture ? Date.parse("2026-09-19T12:00:00Z") : Date.now()).length) {
    await expect(page.locator('.drop-card')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Even Accra has a quiet corner.' })).toBeVisible();
    await search.fill('No matching night 987654');
    await expect(search).toBeFocused();
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(search).toHaveValue('');
    await expect(page.locator('.drop-card')).toHaveCount(0);
    return;
  }
  const firstCard = localFixture ? page.locator('.drop-card[data-event-slug="the-weekend-braai"]') : page.locator(".drop-card").first();
  await expect(firstCard).toBeVisible();
  await expect(page.locator('.drop-card[data-event-slug="sun-chasers-labadi"]')).toHaveCount(0);
  const title = await firstCard.locator("h3").innerText();
  const quip = await firstCard.locator(".drop-card__quip").innerText();
  await search.fill(title);
  await expect(search).toBeFocused();
  const matching = nextWebsiteEvents(catalogue, localFixture ? Date.parse("2026-09-19T12:00:00Z") : Date.now())
    .filter(event => [event.title, event.venue, event.area, event.lineup].join(' ').toLowerCase().includes(title.toLowerCase()))
    .slice(0, 12);
  await expect(page.locator(".drop-card")).toHaveCount(matching.length);
  expect(await page.locator(".drop-card").evaluateAll(cards => cards.map(card => card.getAttribute('data-event-slug'))))
    .toEqual(matching.map(event => event.slug));
  await expect(firstCard.locator(".drop-card__quip")).toHaveText(quip);
  await expect(page.locator(".discovery-grid")).toHaveCSS("animation-name", "none");
  for (const poster of await page.locator(".poster-link").all()) await expect(poster).toHaveCSS("transform", "none");
  await search.fill("No matching night 987654");
  await expect(page.getByRole("heading", { name: "Even Accra has a quiet corner." })).toBeVisible();
  await expect(search).toBeFocused();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(search).toHaveValue("");
  await expect(firstCard).toBeVisible();
});

for (const kind of ['recovery','transfer'] as const) test(`${kind} link waits for the guest and stays usable after a failed request`,async({page},info)=>{
  const token='a'.repeat(43);let attempts=0;
  await page.route('**/api/platform-announcements/verification',route=>route.fulfill({json:{confirmsAnnouncements:false}}));
  await page.route(`**/api/customer/${kind==='transfer'?'transfers':'recovery'}/claim`,async route=>{
    attempts++;expect(route.request().method()).toBe('POST');expect(route.request().postDataJSON()).toEqual({token,confirmPlatformAnnouncements:false});
    await route.fulfill({status:503,json:{error:'Give it another moment, then try again.'}});
  });
  await page.goto(`/my-nights/access?kind=${kind}#token=${token}`);
  const accept=page.getByRole('button',{name:kind==='transfer'?'Accept ticket':'Open my tickets',exact:true});
  await expect(accept).toBeVisible();expect(attempts).toBe(0);expect(new URL(page.url()).hash).toBe('');
  await accept.click();await expect(page.getByRole('alert')).toContainText('another moment');await expect(accept).toBeEnabled();
  await accept.click();await expect.poll(()=>attempts).toBe(2);await expect(accept).toBeEnabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1)).toBe(false);
  expect((await new AxeBuilder({page}).withTags(["wcag2a","wcag2aa","wcag21aa"]).analyze()).violations).toEqual([]);
  await page.screenshot({path:info.outputPath(`${kind}-access.png`),fullPage:true});
});
