import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "./catalogue";
import { expectVisibleLettering } from "./text-visibility";
test.use({ serviceWorkers: "block" });

test.describe("fixed launch fixtures", () => {
  test.beforeEach(async ({ page }) => {
    test.skip(Boolean(process.env.E2E_BASE_URL), "Exact launch stories are covered by isolated candidate fixtures");
    await page.clock.setFixedTime(new Date("2026-09-19T12:00:00Z"));
  });

test("poster, confirmed event facts and registration availability fit both launch events", async ({ page }, testInfo) => {
  const posterSizes: Array<{ width: number; height: number }> = [];
  for (const slug of ["the-weekend-braai", "sun-chasers-labadi"]) {
    await page.goto(`/event/${slug}`);
    const poster = page.locator(".event-detail-poster img");
    await expect(poster).toBeVisible();
    await expect.poll(() => poster.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    await expect(poster).toHaveCSS("object-fit", "contain");
    await expect(poster).toHaveCSS("filter", "none");
    const size = await page.locator(".event-detail-poster").boundingBox();
    posterSizes.push(size!);
    const posterFitsStage = await poster.evaluate((image) => {
      const stage = image.closest(".event-editorial-stage")!.getBoundingClientRect();
      const artwork = image.getBoundingClientRect();
      return artwork.top >= stage.top - 1 && artwork.bottom <= stage.bottom + 1;
    });
    expect(posterFitsStage).toBe(true);
    if (page.viewportSize()!.width > 760) {
      expect(size!.width).toBeLessThanOrEqual(401);
      expect(size!.height).toBeLessThanOrEqual(481);
    }
    await expect(page.getByRole("button", { name: "Copy Link", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Get tickets", exact: true })).toHaveCount(0);
    const catalogue = await (await page.request.get('/api/public/events')).json() as {events:{slug:string;registrationMode:string;registrationOpen:boolean}[]};
    const event=catalogue.events.find(event=>event.slug===slug);
    const mode=event?.registrationMode;
    if (mode === 'interest') await expect(page.getByRole("button", { name: "Keep me posted", exact: true })).toBeVisible();
    else if (mode === 'rsvp' && event?.registrationOpen) await expect(page.getByRole('button', {name:/^(Request an RSVP|RSVP)$/})).toBeVisible();
    else if (mode === 'rsvp') await expect(page.locator('#register')).toContainText('RSVP opens 12 October, 12 AM GMT. See you here.');
    else await expect(page.locator(".event-state-notice")).toContainText("Ticket sales open soon");
    await expect(page.locator(".event-detail-preview")).toHaveCount(0);
    await expect(page.locator(".event-detail-verified")).toContainText("Verified event");
    if (slug === "sun-chasers-labadi") {
      await expect(page.locator(".event-coming-soon")).toHaveCount(0);
      await expect(page.locator(".event-detail-facts time")).toHaveAttribute("datetime", "2026-10-25T14:00:00.000Z");
      await expect(page.getByRole("timer")).toBeVisible();
      await expect(page.getByRole("link", { name: "Add to calendar" })).toBeVisible();
      await expect(page.locator(".event-hours")).toHaveAttribute("aria-label", /2\s?PM to 10\s?PM, Accra time/);
      await expect(page.locator(".event-dress-code")).toContainText("Light pink & white");
      await expect(page.locator(".event-guest-perk .mimosa-glass")).toBeVisible();
      await expect(page.locator(".event-detail-layout")).not.toContainText(/4 October|13 September|first Sunday/i);
      await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(1);
      const calendar = await page.request.get("/api/calendar/sun-chasers-labadi");
      expect(calendar.status()).toBe(200);
      const ics = await calendar.text();
      expect(ics).toContain("DTSTART:20261025T140000Z");
      expect(ics).toContain("DTEND:20261025T220000Z");
    } else {
      await expect(page.getByRole("heading", { name: "The Weekend Braai — Birthday Edition", exact: true })).toBeVisible();
      await expect(page.locator(".event-detail-facts time")).toHaveAttribute("datetime", "2026-09-20T14:00:00.000Z");
      await expect(page.locator(".event-hours")).toHaveAttribute("aria-label", /2\s?PM onwards, Accra time/);
      await expect(page.locator(".event-guest-perk")).toContainText("Unlimited grills & drinks");
      if (mode === "paid") await expect(page.locator(".compact-ticket-panel")).toContainText("350");
      else await expect(page.locator(".registration-form")).toBeVisible();
      await expect(page.locator(".event-detail-facts")).toContainText("No. 19 Akosombo Street");
      await expect(page.getByRole("timer")).not.toHaveAttribute("aria-label", "Loading countdown");
      const ics = await (await page.request.get("/api/calendar/the-weekend-braai")).text();
      expect(ics).toContain("DTSTART:20260920T140000Z");
      expect(ics).not.toContain("DTEND");
    }
    await expectVisibleLettering(page, ".event-detail-layout, .event-detail-toolbar");
    expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations.filter((issue) => issue.impact === "serious" || issue.impact === "critical")).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`${slug}.png`), fullPage: true });
    await page.goto(`/checkout/${slug}`);
    await expect(page).toHaveURL(new RegExp(`/event/${slug}$`));
  }
  if (page.viewportSize()!.width > 760) {
    expect(Math.abs(posterSizes[0].height - posterSizes[1].height)).toBeLessThanOrEqual(1);
  }
  expect(Math.abs(posterSizes[0].width - posterSizes[1].width)).toBeLessThanOrEqual(1);
});

test("synthetic two-listed-card fixture preserves aligned home cards and responsive directory listings as copy grows", async ({ page }, testInfo) => {
  for (const path of ["/", "/events"]) {
    await page.goto(path);
    const cards = page.locator(".discovery-grid .drop-card");
    await expect(cards).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Next up", exact: true })).toBeEnabled();
    // Layout-only fixture: retain multi-card coverage without relisting Kempinski.
    // Match EventExplorer's existing multiple-result branch; no product CSS changes.
    await page.locator(".discovery-grid").evaluate((grid) => {
      const synthetic = grid.querySelector(".drop-card")!.cloneNode(true) as HTMLElement;
      synthetic.dataset.eventSlug = "synthetic-listed-layout-night";
      delete synthetic.dataset.featured;
      synthetic.querySelectorAll("a").forEach(link => { link.href = "/event/synthetic-listed-layout-night"; });
      synthetic.querySelector("h3 a")!.textContent = "Synthetic Listed Night";
      synthetic.querySelector(".drop-card__quip")!.textContent = "A second listed night for layout coverage.";
      (grid as HTMLElement).appendChild(synthetic);
      grid.classList.remove("discovery-grid--spotlight");
      (grid as HTMLElement).dataset.count = "2";
    });
    await expect(cards).toHaveCount(2);
    await expect(cards.filter({ has: page.locator('a[href="/event/sun-chasers-labadi"]') })).toHaveCount(0);
    const lines = await cards.locator(".drop-card__quip").allTextContents();
    expect(new Set(lines).size).toBe(2);
    expect(lines).not.toContain("Sunset first. Regret nothing.");
    const assertAlignment = async () => {
      const rows = await cards.evaluateAll((elements) => elements.map((card) => {
        const bounds = card.getBoundingClientRect();
        const poster = card.querySelector(".drop-card__image")!.getBoundingClientRect();
        const body = card.querySelector(".drop-card__body")!.getBoundingClientRect();
        return {
          left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom, width: bounds.width,
          posterHeight: poster.height, posterRight: poster.right, bodyLeft: body.left,
          tops: Array.from(card.querySelector(".drop-card__body")!.children).map((child) => child.getBoundingClientRect().top),
        };
      }));
      const [first, second] = rows;
      expect(Math.abs(first.width - second.width)).toBeLessThanOrEqual(1);
      const width = page.viewportSize()!.width;
      if (path === "/" && width > 700) {
        expect(Math.abs(first.posterHeight - second.posterHeight)).toBeLessThanOrEqual(1);
        for (let index = 0; index < first.tops.length; index++) expect(Math.abs(first.tops[index] - second.tops[index]), `Matching home card row ${index}`).toBeLessThanOrEqual(1);
        expect(first.width).toBeLessThanOrEqual(281);
        expect(first.posterHeight).toBeLessThanOrEqual(337);
      } else {
        if (width <= (path === "/" ? 640 : 780)) {
          expect(Math.abs(first.left - second.left)).toBeLessThanOrEqual(1);
          expect(second.top).toBeGreaterThan(first.bottom);
        } else {
          expect(Math.abs(first.top - second.top)).toBeLessThanOrEqual(1);
          expect(Math.abs(first.bottom - second.bottom)).toBeLessThanOrEqual(1);
          expect(second.left).toBeGreaterThan(first.right);
        }
        for (const row of rows) expect(row.bodyLeft).toBeGreaterThanOrEqual(row.posterRight - 1);
      }
      await expectVisibleLettering(page, ".discovery-grid");
    };
    await assertAlignment();
    await page.screenshot({ path: testInfo.outputPath(path === "/" ? "aligned-home.png" : "aligned-directory.png"), fullPage: true });
    await cards.first().locator("h3 a").evaluate((title) => { title.textContent = "A Longer Event Title with Friends, Music and a Very Good Reason to Go Out"; });
    await cards.last().locator(".drop-card__body > small").evaluate((venue) => { venue.textContent = "The Courtyard, a venue with an unusually long address that still needs to be readable in full"; });
    await assertAlignment();
  }
});

test("full flyers and event lettering stay visible on the listed Drop", async ({ page }, testInfo) => {
  await page.goto("/");
  const cards = page.locator(".discovery-grid .drop-card");
  await expect(cards).toHaveCount(1);
  await expect(page.locator(".discovery-grid--spotlight")).toHaveAttribute("data-count", "1");
  const cardBounds = await cards.boundingBox();
  const posterBounds = await cards.locator(".drop-card__image").boundingBox();
  const bodyBounds = await cards.locator(".drop-card__body").boundingBox();
  expect(posterBounds!.x).toBeGreaterThanOrEqual(cardBounds!.x - 1);
  expect(bodyBounds!.x + bodyBounds!.width).toBeLessThanOrEqual(cardBounds!.x + cardBounds!.width + 1);
  expect(bodyBounds!.x).toBeGreaterThanOrEqual(posterBounds!.x + posterBounds!.width - 1);
  for (const slug of ["the-weekend-braai"]) {
    const card = cards.filter({ has: page.locator(`a[href="/event/${slug}"]`) });
    await expect(card).toBeVisible();
    const poster = card.locator(".drop-card__image img");
    await expect.poll(() => poster.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    await expect(poster).toHaveCSS("object-fit", "contain");
    const bounds = await poster.evaluate((image) => {
      const rect = image.getBoundingClientRect(), container = image.closest(".drop-card__image")!.getBoundingClientRect();
      return [rect.top - container.top, rect.left - container.left, container.right - rect.right, container.bottom - rect.bottom];
    });
    expect(Math.min(...bounds)).toBeGreaterThanOrEqual(-1);
  }
  await expect(cards.filter({ hasText: "On The Guest List" })).toHaveCount(0);
  await expect(page.locator(".discovery-home .night-drop--compact")).toHaveCSS("background-color", "rgb(242, 237, 230)");
  await expectVisibleLettering(page, ".discovery-grid");
  await page.screenshot({ path: testInfo.outputPath("listed-event-home.png"), fullPage: true });
});

test("event lettering and colours work on both events and narrow future details", async ({ page }) => {
  for (const [slug, palette] of [["the-weekend-braai", "sunset"], ["sun-chasers-labadi", "blush"]]) {
    await page.goto(`/event/${slug}`);
    await expect(page.locator(".poster-event-page")).toHaveAttribute("data-colour-scheme", palette);
    // Read both palette values together: a separate expected-value capture can
    // race route stylesheet replacement even after a readiness assertion passed.
    await expect.poll(() => page.locator(".poster-event-page").evaluate((main) => {
      const wash = getComputedStyle(main).getPropertyValue("--event-wash").trim();
      const shellWash = getComputedStyle(document.body).getPropertyValue("--event-shell-wash").trim();
      return wash.length > 0 && shellWash === wash;
    })).toBe(true);
    await expectVisibleLettering(page, ".event-detail-layout");
  }
  await page.setViewportSize({ width: 320, height: 740 });
  await page.evaluate(() => {
    document.querySelector("#event-title")!.textContent = "The Sunday Social: A Very Long Name for a Very Good Day Party with Friends from Across Accra";
    document.querySelector(".event-dress-code strong")!.textContent = "Light pink, white and whatever makes you feel like the best dressed person in the group chat";
  });
  await expectVisibleLettering(page, ".event-detail-layout");
});

test("retired preview events and calendars cannot be reached", async ({ page }) => {
  for (const slug of ["after-dark-osu", "noir-room-labone", "longitude-spintex"]) {
    await page.goto(`/event/${slug}`);
    await expect(page.locator(".event-detail-overview")).toHaveCount(0);
    expect((await page.request.get(`/api/calendar/${slug}`)).status()).toBe(404);
  }
});

test("countdown changes to doors opened without inventing a closing time", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-09-20T13:59:00Z") });
  await page.goto("/event/the-weekend-braai");
  await expect(page.getByRole("timer")).toBeVisible();
  await page.clock.setSystemTime(new Date("2026-09-20T14:00:01Z"));
  await page.clock.runFor(1000);
  await expect(page.getByText("Doors have opened", { exact: true })).toBeVisible();
  await expect(page.getByRole("timer")).toHaveCount(0);
});

test("copying a promoter link does not open native sharing and restores focus", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { configurable: true, value: async () => { document.documentElement.dataset.nativeShareCalled = "true"; } });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (url: string) => { document.documentElement.dataset.copiedUrl = url; } } });
  });
  await page.goto("/event/sun-chasers-labadi?ref=HOST123");
  const copy = page.getByRole("button", { name: "Copy Link", exact: true });
  await copy.click();
  await expect(page.getByRole("status")).toContainText("Link copied");
  await expect(page.locator("html")).toHaveAttribute("data-copied-url", /\/event\/sun-chasers-labadi\?ref=HOST123$/);
  await expect(page.locator("html")).not.toHaveAttribute("data-native-share-called", "true");
  await page.getByRole("button", { name: "Got it" }).click();
  await expect(copy).toBeFocused();
});


test("event story separates the hosts, guests and callable enquiry line",async({page})=>{
 await page.goto('/event/the-weekend-braai');
 await expect(page.getByRole('region',{name:'Your hosts',exact:true})).toHaveCount(0);
 await expect(page.locator('.event-editorial-host').getByRole('link',{name:'Kofi Bills',exact:true})).toHaveAttribute('href','/hosts/kofi-bills');
 await expect(page.locator('.event-host')).toHaveCount(1);
 await expect(page.getByRole('region',{name:'With',exact:true})).toContainText('Accra Mayor');
 const contact=page.getByRole('link',{name:'Call event enquiries +233 53 316 3613',exact:true});
 await expect(contact).toHaveAttribute('href','tel:+233533163613');
 await expect(page.locator('.event-story-intro')).not.toContainText('+233');
});

});
