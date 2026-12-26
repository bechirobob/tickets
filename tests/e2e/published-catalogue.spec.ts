import { isWebsiteListedEvent } from "../../lib/website-event-listings";
import AxeBuilder from "@axe-core/playwright";
import type { Page, Route, TestInfo } from "@playwright/test";
import type { PublicEvent } from "../../lib/public-event";
import { test, expect, expectWebsiteDiscovery } from "./catalogue";
import { expectVisibleLettering } from "./text-visibility";
import { matchesEventWindow } from "../../lib/event-discovery";
import { guestListSlug } from "../../lib/guest-list";

test.use({ serviceWorkers: "block" });
test.beforeEach(async ({ page }) => { await page.emulateMedia({ reducedMotion: "reduce" }); });

async function expectEditorialStageLayout(page: Page) {
  const stage = page.locator(".event-editorial-stage");
  const overview = (await stage.locator(".event-detail-overview").boundingBox())!;
  const poster = (await stage.locator(".event-detail-poster > img").boundingBox())!;
  const frame = (await stage.boundingBox())!;
  if (page.viewportSize()!.width <= 760) {
    expect(poster.y).toBeGreaterThanOrEqual(overview.y + overview.height - 1);
    expect(poster.y + poster.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
  } else {
    expect(poster.x).toBeGreaterThanOrEqual(overview.x + overview.width - 1);
  }
  const strip = stage.locator(".event-entry-strip");
  const dock = page.locator("nav.customer-dock");
  if (await strip.isVisible() && await dock.isVisible()) {
    const stripFrame = (await strip.boundingBox())!;
    const dockFrame = (await dock.boundingBox())!;
    expect(stripFrame.y + stripFrame.height).toBeLessThanOrEqual(dockFrame.y + 1);
  }
}

async function expectPublishedShukoListing(page: Page, event: PublicEvent, bookingOpen: boolean, info: TestInfo) {
  const viewport = page.viewportSize()!;
  await page.setViewportSize(viewport.width > 760 ? { width: 1440, height: 900 } : { width: 390, height: 844 });
  const paymentRequests: string[] = [];
  const readsOnly = async (route: Route) => {
    const request = route.request();
    if (new URL(request.url()).pathname.startsWith("/api/payments/")) {
      paymentRequests.push(request.method());
      await route.abort();
    } else if (request.method() === "GET" || request.method() === "HEAD") {
      await route.fallback();
    } else {
      await route.abort();
    }
  };
  await page.route("**/*", readsOnly);
  try {
    await page.goto(`/event/${event.slug}`);
    const listing = page.locator(".shuko-listing");
    await expect(listing.getByRole("heading", { level: 1, name: event.title, exact: true })).toBeVisible();
    await expect(listing).toContainText(event.venue);
    const djs = event.lineup.split(",").map((name) => name.trim()).filter(Boolean);
    await expect(listing.getByRole("list", { name: "DJs" }).getByRole("listitem")).toHaveText(djs);
    const images = [
      [listing.getByRole("img", { name: "Clubhouse Inc", exact: true }), "/announcements/clubhouse-flyer-mark.webp"],
      [listing.getByRole("img", { name: "The Yorke Way", exact: true }), "/announcements/yorke-way-flyer-mark.webp"],
      [listing.locator(".shuko-listing__flyer > img"), event.image],
    ] as const;
    for (const [image, source] of images) {
      await expect(image).toBeVisible();
      await expect(image).toHaveAttribute("src", source);
      await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0)).toBe(true);
    }
    await expectEditorialStageLayout(page);
    await expect(listing.locator("time")).toHaveAttribute("datetime", event.startsAt!);
    const calendar = await page.request.get(`/api/calendar/${event.slug}`);
    if (event.eventState === "cancelled" || event.eventState === "postponed") {
      expect(calendar.status()).toBe(404);
    } else {
      expect(calendar.ok()).toBe(true);
      const dates = await calendar.text();
      expect(dates).toContain(`DTSTART:${event.startsAt!.replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`);
      if (event.scheduleStatus === "end_pending") expect(dates).not.toContain("DTEND");
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await expectVisibleLettering(page, ".shuko-listing");
    expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations.filter(v => v.impact === "serious" || v.impact === "critical")).toEqual([]);
    const tickets = listing.locator(".shuko-listing__flyer > img + figcaption").getByRole("link", { name: "Tickets & Tables", exact: true });
    await page.screenshot({ path: info.outputPath(`${event.slug}.png`), fullPage: true });
    if (bookingOpen) {
      const checkoutPath = `/checkout/${event.slug}`;
      await expect(tickets).toHaveAttribute("href", checkoutPath);
      await tickets.click();
      await expect(page).toHaveURL(url => url.pathname === checkoutPath && !url.search);
      const checkout = page.locator("main.shuko-checkout");
      const selection = checkout.getByRole("heading", { level: 1, name: "Your night starts here.", exact: true });
      await expect(selection).toBeVisible();

      const available = checkout.locator(".shuko-pick-row:not(.sold-out)").first();
      await available.getByRole("button", { name: /^Add one / }).or(available.locator(".shuko-table-choice")).click();
      const quantity = checkout.locator(".shuko-pick-row.is-picked output");
      await expect(quantity).toHaveText("1");
      await checkout.getByRole("button", { name: "Continue to checkout", exact: true }).click();
      await expect(page).toHaveURL(url => url.pathname === checkoutPath && url.searchParams.get("step") === "payment" && url.searchParams.get("quantity") === "1");
      await expect(checkout.getByRole("heading", { level: 1, name: "Checkout", exact: true })).toBeVisible();
      const mobileMoney = checkout.getByRole("radio", { name: /^Mobile Money/ });
      const cards = checkout.getByRole("radio", { name: /^Cards/ });
      if (process.env.E2E_BASE_URL) {
        await expect(mobileMoney).toBeVisible();
        await expect(cards).toBeVisible();
      } else {
        // The default browser worker has no payment provider bindings.
        await expect(checkout.getByRole("status").getByRole("heading", { name: "Tickets are taking a breather." })).toBeVisible();
        await expect(mobileMoney.or(cards)).toHaveCount(0);
      }
      await checkout.getByRole("button", { name: "Back to tickets", exact: true }).click();
      await expect(selection).toBeVisible();
      await expect(quantity).toHaveText("1");
    } else {
      await expect(tickets).toHaveCount(0);
    }
    expect(paymentRequests).toEqual([]);
  } finally {
    await page.unroute("**/*", readsOnly);
    await page.setViewportSize(viewport);
  }
}

test("public ticket options and checkout keep remaining inventory private", async ({ page, catalogue }) => {
  test.setTimeout(60_000);
  const counts = /\b(?:Only \d[\d,]* left|\d[\d,]* available)\b/i;
  expect(JSON.stringify(catalogue.screens)).not.toMatch(/scarcityLabel|remainingAdmissions|capacityAdmissions/);
  for (const event of catalogue.events) {
    await page.goto(`/event/${event.slug}`);
    await expect(page.locator(".event-page")).toBeVisible();
    await expect(page.locator(".event-page")).not.toContainText(counts);
    const registration = catalogue.screens?.find(screen => screen.event.slug === event.slug)?.registration;
    if (event.registrationMode !== "paid" || !event.ticketsAvailable || !registration?.open) continue;
    await page.goto(`/checkout/${event.slug}`);
    await expect(page.locator(".checkout-tier-groups")).toBeVisible();
    await expect(page.locator(".checkout-tier-groups")).not.toContainText(counts);
    expect(await page.content()).not.toMatch(/remainingAdmissions|capacityAdmissions/);
  }
});

test("published event details agree with the catalogue and remain readable", async ({ page, catalogue }, info) => {
  for (const event of catalogue.events) {
    if (event.slug === "shuko-clubhouse" && event.registrationMode === "paid" && event.startsAt) {
      const registration = catalogue.screens?.find(({ event: screenEvent }) => screenEvent.slug === event.slug)?.registration;
      const bookingOpen = event.ticketsAvailable && (registration?.open ?? true);
      await expectPublishedShukoListing(page, event, bookingOpen, info);
      continue;
    }
    await page.goto(`/event/${event.slug}`);
    const stage = page.locator(".event-editorial-stage");
    await expect(stage.getByRole("heading", { level: 1, name: event.title, exact: true })).toBeVisible();
    await expect(stage.locator(".event-detail-overview + .event-detail-poster")).toBeVisible();
    const poster = page.locator(".event-detail-poster img");
    await expect(poster).toBeVisible();
    await expect.poll(() => poster.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
    await expect(poster).toHaveCSS("object-fit", "contain");
    await expect(poster).toHaveCSS("filter", "none");
    await expectEditorialStageLayout(page);
    const bounds = await page.locator(".event-detail-poster").boundingBox();
    if (page.viewportSize()!.width > 760) {
      expect(bounds!.width).toBeLessThanOrEqual(401);
      expect(bounds!.height).toBeLessThanOrEqual(481);
    }
    await expect(page.locator(".event-detail-preview")).toHaveCount(0);
    if (event.slug === guestListSlug) {
      await expect(stage.getByRole("link", { name: "Kofi Bills", exact: true })).toHaveAttribute("href", "/hosts/kofi-bills");
      await expect(page.locator(".event-host")).toHaveCount(1);
      await expect(page.locator(".event-host .host-brand-eyebrow")).toHaveCount(0);
    }
    if (event.isVerified) await expect(page.locator(".event-detail-verified")).toContainText("Verified event");
    if (event.colourScheme) await expect(page.locator(".poster-event-page")).toHaveAttribute("data-colour-scheme", event.colourScheme);
    const wash = await page.locator(".poster-event-page").evaluate(el => getComputedStyle(el).getPropertyValue("--event-wash").trim());
    await expect(page.locator("body")).toHaveCSS("--event-shell-wash", wash);
    if (event.dressCode) await expect(page.locator(".event-dress-code")).toContainText(event.dressCode);
    if (event.guestPerk) await expect(page.locator(".event-guest-perk")).toContainText(event.guestPerk);
    if (event.scheduleStatus === "coming_soon") {
      await expect(page.locator(".event-coming-soon")).toContainText(event.fullDate);
      await expect(page.locator(".event-detail-facts time")).toHaveCount(0);
      await expect(page.getByRole("timer")).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Add to calendar" })).toHaveCount(0);
      await expect(page.locator('script[type="application/ld+json"]')).toHaveCount(0);
      expect((await page.request.get(`/api/calendar/${event.slug}`)).status()).toBe(404);
    } else {
      await expect(page.locator(".event-detail-facts time")).toHaveAttribute("datetime", event.startsAt!);
      const calendar = await page.request.get(`/api/calendar/${event.slug}`);
      expect(calendar.ok()).toBe(true);
      expect(await calendar.text()).toContain(`DTSTART:${event.startsAt!.replace(/[-:]/g, "").replace(/\.\d{3}/, "")}`);
    }
    await expectVisibleLettering(page, ".event-detail-layout, .event-detail-toolbar");
    expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations.filter(v => v.impact === "serious" || v.impact === "critical")).toEqual([]);
    await page.screenshot({ path: info.outputPath(`${event.slug}.png`), fullPage: true });
  }
});

test("discovery shows the available catalogue with full flyers and aligned rows", async ({ page, catalogue }, info) => {
  const visible = catalogue.screens!.filter(({ event }) => isWebsiteListedEvent(event) && matchesEventWindow(event, "next", Date.now())).map(({ event }) => event);
  for (const path of ["/", "/events"]) {
    await page.goto(path);
    if (!await expectWebsiteDiscovery(page, catalogue)) continue;
    const expected = visible.slice(0, path === "/" ? 6 : 12);
    const cards = page.locator(".discovery-grid .drop-card");
    await expect(cards).toHaveCount(expected.length);
    if (!expected.length) {
      await expect(page.getByRole("heading", { name: "Even Accra has a quiet corner." })).toBeVisible();
      await expect(page.locator(".discovery-result-count")).toContainText("0 nights");
    }
    for (const event of expected) {
      const card = cards.filter({ has: page.locator(`h3 a[href="/event/${event.slug}"]`) });
      await expect(card).toBeVisible();
      await expect(card.locator("h3")).toHaveText(event.title);
      await expect(card.locator(".drop-card__quip")).toHaveText(event.quip);
      const poster = card.locator(".drop-card__image img");
      await expect.poll(() => poster.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
      await expect(poster).toHaveCSS("object-fit", "contain");
      if (!event.startsAt) await expect(card.locator("time")).toHaveCount(0);
    }
    const spotlight = await page.locator(".discovery-grid--spotlight").count() > 0;
    if (spotlight) {
      expect(path).toBe("/");
      await expect(cards).toHaveCount(1);
    }
    const rows = await cards.evaluateAll(elements => elements.map(card => {
      const bounds = card.getBoundingClientRect();
      const poster = card.querySelector(".drop-card__image")!.getBoundingClientRect();
      const info = card.querySelector(".drop-card__body")!.getBoundingClientRect();
      return {
        top: bounds.top,
        left: bounds.left,
        right: bounds.right,
        bottom: bounds.bottom,
        width: bounds.width,
        poster: { right: poster.right, bottom: poster.bottom, width: poster.width },
        info: { left: info.left, top: info.top, right: info.right },
      };
    }));
    for (const row of rows) {
      expect(row.left).toBeGreaterThanOrEqual(-1);
      expect(row.info.right).toBeLessThanOrEqual(row.right + 1);
      expect(row.poster.bottom).toBeLessThanOrEqual(row.bottom + 1);
      if (spotlight || path === "/events" || page.viewportSize()!.width <= 640) {
        expect(row.info.left).toBeGreaterThanOrEqual(row.poster.right - 1);
      } else {
        expect(row.info.top).toBeGreaterThanOrEqual(row.poster.bottom - 1);
      }
      for (const peer of rows.filter(peer => Math.abs(peer.top - row.top) <= 1)) {
        expect(Math.abs(row.width - peer.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(row.poster.width - peer.poster.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(row.info.top - peer.info.top)).toBeLessThanOrEqual(1);
      }
    }
    await expectVisibleLettering(page, ".discovery-grid");
    await page.screenshot({ path: info.outputPath(path === "/" ? "published-home.png" : "published-directory.png"), fullPage: true });
  }
});

test("removed events stay absent from listings, calendars and private page shells", async ({ page, catalogue }) => {
  test.setTimeout(60_000);
  const removed = ["after-dark-osu", "noir-room-labone", "longitude-spintex", ...(process.env.E2E_BASE_URL ? ["the-weekend-braai"] : [])];
  const sitemap = await (await page.request.get("/sitemap.xml")).text();
  for (const slug of removed) {
    expect(catalogue.events.some(event => event.slug === slug)).toBe(false);
    expect(sitemap).not.toContain(`/event/${slug}`);
    expect((await page.request.get(`/api/calendar/${slug}`)).status()).toBe(404);
    for (const path of ["event", "checkout", "rsvp", "room", "my-nights"]) {
      await page.goto(`/${path}/${slug}`);
      await expect(page.getByRole("heading", { name: "This link left early.", exact: true })).toBeVisible();
      await expect(page.locator(".event-detail-overview, .registration-form, .room-page, .night-hub")).toHaveCount(0);
    }
  }
});
