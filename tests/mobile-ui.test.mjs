import "./menu-option-a.test.mjs";
import assert from "node:assert/strict";
import { readFile as readSource } from "node:fs/promises";
import test from "node:test";

test("public payment guidance excludes disabled USDC while test checkout stays conditional", async () => {
  const [footer, home, help, checkout, event, native] = await Promise.all([
    "../app/payment-footer.tsx", "../app/home-screen.tsx", "../app/help/help-centre.tsx",
    "../app/checkout/[slug]/checkout-form.tsx", "../app/event/[slug]/event-screen.tsx", "../mobile/src/main.tsx",
  ].map(path => readFile(new URL(path, import.meta.url), "utf8")));
  assert.doesNotMatch(footer, /Crypto|USDC/iu);
  assert.doesNotMatch(footer, /coming soon/iu);
  assert.match(home, /Keep your bookings and entry passes in My Nights/u);
  assert.match(help, /Pay with Mobile Money or card/u);
  assert.doesNotMatch(help, /Choose Crypto|USDC/iu);
  assert.match(help, /pay the balance before the event starts/u);
  assert.match(checkout, /seevEnabled && seevCryptoEnabled/u);
  assert.match(checkout, /Crypto<small>USDC through SeevPlus/u);
  assert.match(event, /The exact date is still under wraps/u);
  assert.match(native, /import HomeScreen from ['"]\.\.\/\.\.\/app\/home-screen['"]/u);
});

// Keep the existing source contracts over the server entrypoint and shared view.
async function readFile(url, encoding) {
  const source = await readSource(url, encoding);
  const views = { '/app/page.tsx': 'home-screen.tsx', '/app/events/page.tsx': 'events-screen.tsx', '/app/event/[slug]/page.tsx': 'event-screen.tsx' };
  const view = Object.entries(views).find(([suffix]) => decodeURI(url.pathname).endsWith(suffix))?.[1];
  return view ? source + '\n' + await readSource(new URL(view, url), encoding) : source;
}

const cssUrl = new URL("../app/globals.css", import.meta.url);
const discoveryUrl = new URL("../app/discovery.css", import.meta.url);
const accessPolishUrl = new URL("../app/access-polish.css", import.meta.url);
const roomUrl = new URL("../app/room/[slug]/room-client.tsx", import.meta.url);
const homeUrl = new URL("../app/page.tsx", import.meta.url);
const activeNightUrl = new URL("../app/active-night-experience.tsx", import.meta.url);
const aboutUrl = new URL("../app/about/page.tsx", import.meta.url);
const mobileNavigationUrl = new URL("../app/mobile-navigation.tsx", import.meta.url);
const roomPreviewCarouselUrl = new URL("../app/room-preview-carousel.tsx", import.meta.url);
const organizerUrl = new URL("../app/organizer/page.tsx", import.meta.url);
const submissionUrl = new URL("../app/organizer/submit/page.tsx", import.meta.url);
const adminSubmissionsUrl = new URL("../app/api/admin/submissions/route.ts", import.meta.url);
const organizerWorkspaceUrl = new URL("../app/organizer/workspace/organizer-workspace.tsx", import.meta.url);
const organizerWorkspaceApiUrl = new URL("../app/api/organizer/workspace/route.ts", import.meta.url);
const helpCentreUrl = new URL("../app/help/help-centre.tsx", import.meta.url);
const scrollRevealUrl = new URL("../app/scroll-reveal.tsx", import.meta.url);
const workerUrl = new URL("../worker/index.ts", import.meta.url);
const customerDockUrl = new URL("../app/customer-dock.tsx", import.meta.url);
const myNightsUrl = new URL("../app/my-nights/my-nights-client.tsx", import.meta.url);
const nightHubUrl = new URL("../app/my-nights/[slug]/night-hub.tsx", import.meta.url);
const scannerUrl = new URL("../app/scan/scanner.tsx", import.meta.url);
const serviceWorkerUrl = new URL("../public/sw.js", import.meta.url);
const roomNotificationsUrl = new URL("../app/room/[slug]/room-notifications.tsx", import.meta.url);
const supportCentreUrl = new URL("../app/my-nights/[slug]/support-centre.tsx", import.meta.url);
const waitlistUrl = new URL("../app/event/[slug]/waitlist-control.tsx", import.meta.url);
const roomOperationsUrl = new URL("../app/admin/rooms/room-operations.tsx", import.meta.url);
const eventOperationsUrl = new URL("../app/admin/operations/event-operations-hub.tsx", import.meta.url);
const ownerBootstrapUrl = new URL("../app/admin/bootstrap/page.tsx", import.meta.url);
const ownerBootstrapFormUrl = new URL("../app/admin/bootstrap/bootstrap-form.tsx", import.meta.url);
const staffPasswordClientUrl = new URL("../lib/staff-password-client.ts", import.meta.url);
const adminSessionUrl = new URL("../app/api/admin/session/route.ts", import.meta.url);
const feeSettingsUrl = new URL("../app/admin/fee-settings.tsx", import.meta.url);
const staffAccountsUrl = new URL("../app/admin/accounts/staff-accounts.tsx", import.meta.url);
const staffRolesUrl = new URL("../lib/staff-roles.ts", import.meta.url);
const operationsNavUrl = new URL("../app/admin/operations-nav.tsx", import.meta.url);
const accountPageUrl = new URL("../app/admin/account/page.tsx", import.meta.url);
const orderOperationsUrl = new URL("../app/admin/orders/order-operations.tsx", import.meta.url);
const orderOperationsApiUrl = new URL("../app/api/admin/orders/route.ts", import.meta.url);

test("message controls cannot inherit a full-page footer layout", async () => {
  const [css, room] = await Promise.all([
    readFile(cssUrl, "utf8"),
    readFile(new URL("../app/room/[slug]/message-tools.tsx", import.meta.url), "utf8"),
  ]);

  assert.doesNotMatch(css, /(?:^|\n)footer\s*\{/u);
  assert.match(room, /className="room-message-menu"/u);
  assert.match(room, /popover="manual" role="toolbar"/u);
  assert.doesNotMatch(room, /TicketDialog/u);
  assert.doesNotMatch(room, /<footer>\s*<button/u);
  assert.match(css, /\.room-bubble\s*\{[^}]*border-radius:/su);
});

test("Room text controls keep iOS at the existing page scale", async () => {
  const css = await readFile(cssUrl, "utf8");
  assert.match(css, /\.room-composer textarea\s*\{[^}]*font-size:\s*16px/su);
  assert.match(css, /@media \(max-width: 640px\)[\s\S]*?\.room-stream\s*\{[^}]*min-height:\s*0/su);
  assert.match(css, /@media \(max-width: 640px\)[\s\S]*?\.room-modal select,\s*\.room-modal textarea\s*\{[^}]*font-size:\s*16px/su);
  assert.doesNotMatch(css, /maximum-scale\s*=\s*1|user-scalable\s*=\s*no/u);
});

test("the compact homepage hero stays within a deliberate desktop and mobile height", async () => {
  const css = await readFile(discoveryUrl, "utf8");
  assert.match(css, /\.discovery-home \.compact-hero\s*\{[^}]*height:\s*450px[^}]*min-height:\s*450px/su);
  assert.match(css, /@media \(max-width: 700px\)[\s\S]*?\.compact-hero\s*\{[^}]*height:\s*430px/su);
  assert.match(css, /\.compact-hero__copy h1\s*\{[^}]*font-size:\s*clamp\(42px, 5vw, 72px\)/su);
});

test("The Drop uses compact filters, bounded cards and a dedicated full page", async () => {
  const [css, explorer, home] = await Promise.all([readFile(cssUrl, "utf8"), readFile(new URL("../app/event-explorer.tsx", import.meta.url), "utf8"), readFile(activeNightUrl, "utf8")]);
  assert.match(explorer, />Tonight</u);
  assert.match(explorer, />This weekend</u);
  assert.match(explorer, />Next up</u);
  assert.match(explorer, /const pageSize = full \? 12 : 6/u);
  assert.match(home, /<EventExplorer events=\{events\}/u);
  assert.match(home, /href="\/events"/u);
  assert.match(css, /\.drop-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3/su);
  assert.match(css, /\.drop-grid--rail\s*\{[^}]*display:\s*flex[^}]*overflow-x:\s*auto/su);
  assert.match(explorer, /label: "Alté"/u);
  assert.match(explorer, /label: "Amapiano"/u);
  assert.match(explorer, /type="search"/u);
  assert.match(explorer, /role="status"/u);
  assert.match(explorer, /aria-pressed=\{windowFilter/u);
  assert.doesNotMatch(explorer, /drop-grid--rail|scrollIntoView|event\.note/u);
  const discovery = await readFile(discoveryUrl, "utf8");
  assert.match(discovery, /\.discovery-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3/su);
  assert.match(discovery, /@media \(max-width: 700px\)[\s\S]*?\.discovery-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2/su);
  assert.match(explorer, /event\.lineup/u);
  assert.match(css, /:root\s*\{[^}]*--night:\s*#090a09[^}]*--signal:\s*#bd3f11[^}]*--acid:\s*#d7f45b/su);
  assert.match(css, /\.drop-vibes button\[aria-selected="true"\]\s*\{[^}]*background:\s*transparent[^}]*color:\s*#090a09/su);
  assert.match(css, /\.drop-card__image > span\s*\{[^}]*background:\s*#090a09[^}]*color:\s*#d7f45b/su);
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)/u);
});

test("notification history stays behind the verified My Nights entrance", async () => {
  const [home, dock, myNights, hub, polish] = await Promise.all([
    readFile(homeUrl, "utf8"),
    readFile(customerDockUrl, "utf8"),
    readFile(myNightsUrl, "utf8"),
    readFile(nightHubUrl, "utf8"),
    readFile(accessPolishUrl, "utf8"),
  ]);
  assert.doesNotMatch(home, /href="\/notifications"/u);
  assert.doesNotMatch(dock, /href="\/notifications"/u);
  assert.doesNotMatch(dock, /MobileNavigation|PublicNavigation/u);
  assert.match(home, /<BoxOfficeHeader \/>/u);
  assert.match(await readFile(new URL("../app/box-office-header.tsx", import.meta.url), "utf8"), /<PublicNavigation primaryVisible \/>/u);
  assert.match(myNights, /<NotificationBell \/>/u);
  assert.doesNotMatch(myNights, /payload \? <NotificationBell/u);
  assert.match(hub, /<NotificationBell \/>/u);
  assert.ok(hub.indexOf('<PublicNavigation') < hub.indexOf('<NotificationBell'), "The notification bell owns the far-right edge");
  assert.match(polish, /\.my-nights-header-actions,[\s\S]*?\.night-hub__header-actions\s*\{[^}]*justify-self:\s*end/su);
  assert.match(polish, /@media \(max-width: 700px\)[\s\S]*?\.my-nights-page \.directory-header\s*\{[^}]*padding-right:\s*16px/su);
  assert.match(polish, /@media \(max-width: 700px\)[\s\S]*?\.night-hub__header\s*\{[^}]*padding-right:\s*13px/su);
});

test("The Room is promoted as a ticket-locked preview without exposing a public chat", async () => {
  const [css, home, polish, carousel] = await Promise.all([
    readFile(cssUrl, "utf8"),
    readFile(activeNightUrl, "utf8"),
    readFile(accessPolishUrl, "utf8"),
    readFile(roomPreviewCarouselUrl, "utf8"),
  ]);
  assert.match(home, /id="the-room"/u);
  assert.match(home, /The night has a <span>Room\.<\/span>/u);
  assert.match(home, /Flashes you get one look at/u);
  assert.match(home, /Private to guests with Room access/u);
  assert.match(home, />Preview</u);
  assert.doesNotMatch(home, /Illustrative preview|Demo chat/u);
  assert.match(home, /HOST UPDATE/u);
  assert.match(home, /title="Gate change\."/u);
  assert.match(home, /title="Gate change\."/u);
  assert.match(home, /className="scene-host__mark"/u);
  assert.match(home, /className="scene-host__content"/u);
  assert.match(home, /aria-label="4 laughing reactions"/u);
  assert.match(home, /aria-label="2 laughing reactions"/u);
  assert.match(home, /aria-label="3 fire reactions"/u);
  assert.match(home, /className="sr-only">VIP ticket holder/u);
  assert.doesNotMatch(home, /scene-vip-badge" aria-label=/u);
  assert.doesNotMatch(home, /href="\/room\//u);
  assert.match(css, /\.room-product-scene\s*\{[^}]*grid-template-columns:/su);
  assert.equal(home.match(/<RoomPhone /gu)?.length, 2);
  assert.match(home, /<RoomPreviewCarousel Intro=\{RoomIntro\} RecordButton=\{RoomRecord\}>/u);
  assert.match(home, /aria-roledescription="slide"/u);
  assert.match(css, /\.room-product-scene__phones\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 268px\)\)[^}]*justify-content:\s*end/su);
  assert.match(css, /\.room-product-phone\s*\{[^}]*aspect-ratio:\s*71\.9 \/ 150[^}]*height:\s*auto[^}]*border-radius:\s*38px/su);
  assert.match(css, /@media \(max-width: 700px\)[\s\S]*?\.room-product-scene__phones\s*\{[^}]*grid-auto-flow:\s*column[^}]*grid-auto-columns:\s*min\(calc\(100vw - 72px\), 268px\)[^}]*overflow-x:\s*auto[^}]*scroll-snap-type:\s*x mandatory/su);
  assert.match(css, /\.room-product-phone\s*\{[^}]*scroll-snap-align:\s*start[^}]*scroll-snap-stop:\s*always/su);
  assert.match(carousel, /aria-roledescription="carousel"/u);
  assert.match(carousel, /className="room-product-scene__phones"[^>]*tabIndex=\{0\}/u);
  assert.match(carousel, /Swipe or use the arrow keys to see both views/u);
  assert.doesNotMatch(carousel, /Show previous Room preview|Show next Room preview|room-product-preview__controls/u);
  assert.doesNotMatch(carousel, /setInterval|setTimeout/u);
  assert.doesNotMatch(css, /\.room-product-phone__stream > article\s*\{[^}]*animation:/su);
  assert.match(css, /\.room-product-phone__stream > article:nth-child\(6\)\s*\{[^}]*--queue-order:\s*5/su);
  assert.match(home, /className="scene-message__bubble"/u);
  assert.match(home, /className="scene-message__meta"/u);
  assert.doesNotMatch(home, /className="scene-message__bubble"><small/u);
  assert.match(home, /<Gem size=\{10\}/u);
  assert.match(home, /<Signal size=\{9\}/u);
  assert.match(home, /<Wifi size=\{10\}/u);
  assert.match(home, /<BatteryFull size=\{13\}/u);
  assert.match(home, /className="chat-tapbacks room-demo-reaction"/u);
  assert.match(home, /<RoomReaction emoji=/u);
  assert.match(polish, /\.scene-message\s*\{[^}]*width:\s*fit-content[^}]*max-width:\s*66%/su);
  assert.match(polish, /\.scene-message__reactions\s*\{[^}]*margin:\s*2px 3px 0[^}]*display:\s*flex/su);
  assert.match(polish, /\.scene-host\s*\{[^}]*width:\s*100%[^}]*border-top:\s*1px solid #c9c5bb[^}]*border-bottom:\s*1px solid #c9c5bb[^}]*border-radius:\s*0[^}]*background:\s*transparent[^}]*box-shadow:\s*none/su);
  assert.match(polish, /\.scene-host__content > header\s*\{[^}]*justify-content:\s*space-between/su);
  assert.match(polish, /\.scene-host__content strong\s*\{[^}]*font-size:\s*11px/su);
  assert.doesNotMatch(polish, /\.room-product-preview\[data-active="[01]"\] \.room-product-phone:nth-child\([12]\)[^{]*\{[^}]*opacity:\s*\.[0-9]+/su);
  assert.match(polish, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.scroll-reveal-ready \.room-product-scene\.is-revealed \.room-product-phone__stream > article,[\s\S]*?animation:\s*none[^}]*opacity:\s*1[^}]*transform:\s*none/su);
  assert.match(polish, /\.scene-flash\s*\{[^}]*border-radius:\s*0/su);
  assert.match(polish, /\.room-product-phone__composer\s*\{[^}]*border-bottom:\s*1px solid[^}]*border-radius:\s*0[^}]*background:\s*transparent/su);
  assert.match(css, /\.room-bubble\s*\{[^}]*padding:\s*8px 11px/su);
  assert.match(css, /\.room-message__actions\s*\{[^}]*min-height:\s*29px/su);
  assert.doesNotMatch(home, />[^<]*(?:device|phone mock)[^<]*</iu);
});

test("The Room preview omits its scene caption and reserved caption spacing", async () => {
  const [carousel, demoCss] = await Promise.all([
    readFile(roomPreviewCarouselUrl, "utf8"),
    readFile(new URL("../app/room-demo.css", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(carousel, /room-demo-caption|Before arrival|Inside the night/u);
  assert.doesNotMatch(demoCss, /room-demo-caption|Inside the night/u);
  assert.match(carousel, /aria-live="polite">Room preview/u);
});

test("The Room reconnects when a ticket holder returns to the page", async () => {
  const [room, durableObject] = await Promise.all([
    readFile(roomUrl, "utf8"),
    readFile(new URL("../worker/the-room.ts", import.meta.url), "utf8"),
  ]);

  assert.match(room, /addEventListener\("online", reconnectIfNeeded\)/u);
  assert.match(room, /addEventListener\("pageshow", reconnectIfNeeded\)/u);
  assert.match(room, /addEventListener\("visibilitychange", onVisibility\)/u);
  assert.match(room, /Math\.min\(15_000, 750 \* \(2 \*\* Math\.min\(attempt, 5\)\)\)/u);
  assert.match(room, /JSON\.stringify\(\{ type: "ping" \}\)/u);
  assert.match(room, /Date\.now\(\) - lastSocketActivityRef\.current > 60_000/u);
  assert.match(room, /Reconnecting…/u);
  assert.match(room, /type: "flash" as const/u);
  assert.match(room, /className="room-camera"/u);
  assert.match(durableObject, /input\.type === "ping"/u);
  assert.match(durableObject, /type: "pong"/u);
});

test("VIP value is visible at decision points without duplicating the interface", async () => {
  const [home, eventPage, checkout, about, help, organizerWorkspace, nightHub, ticketsApi, events, css] = await Promise.all([
    readFile(activeNightUrl, "utf8"),
    readFile(new URL("../app/event/[slug]/event-ticket-options.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/checkout/[slug]/checkout-form.tsx", import.meta.url), "utf8"),
    readFile(aboutUrl, "utf8"),
    readFile(helpCentreUrl, "utf8"),
    readFile(organizerWorkspaceUrl, "utf8"),
    readFile(nightHubUrl, "utf8"),
    readFile(new URL("../app/api/customer/tickets/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/events.ts", import.meta.url), "utf8"),
    readFile(cssUrl, "utf8"),
  ]);

  assert.match(home, /className="scene-concierge" aria-label="VIP concierge"/u);
  assert.match(home, /aria-label="VIP concierge"/u);
  assert.match(eventPage, /tier\.roomBadge === "VIP"/u);
  assert.match(eventPage, /private line to the host when concierge is open/u);
  assert.match(checkout, /tier\.roomBadge === "VIP"[^\n]*private line to the host when concierge is open/u);
  assert.match(about, /bottle service, song suggestions or assistance when the Host enables them/u);
  assert.match(help, /How VIP works inside The Room/u);
  assert.match(organizerWorkspace, /Choose what your VIP guests can request tonight/u);
  assert.match(nightHub, /order\.roomBadge === "VIP"/u);
  assert.match(ticketsApi, /tier\.room_badge AS roomBadge/u);
  assert.match(events, /tier\.room_badge AS roomBadge/u);
  assert.match(css, /\.scene-concierge\s*\{[^}]*display:\s*inline-flex[^}]*font-style:\s*normal/su);
});

test("homepage sections reveal once without overriding reduced-motion preferences", async () => {
  const [css, home, reveal] = await Promise.all([
    readFile(cssUrl, "utf8"),
    readFile(homeUrl, "utf8"),
    readFile(scrollRevealUrl, "utf8"),
  ]);

  assert.match(reveal, /new IntersectionObserver/u);
  assert.match(reveal, /prefers-reduced-motion: reduce/u);
  assert.match(reveal, /observer\.unobserve\(entry\.target\)/u);
  assert.match(home, /className="box-office-guest-kit"/u);
  assert.match(css, /\.scroll-reveal-ready \[data-scroll-reveal\]/u);
  assert.match(css, /translateY\(26px\)[^}]*opacity\s+\.58s/su);
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.scroll-reveal-ready \[data-scroll-reveal\][^{]*\{[^}]*opacity:\s*1[^}]*transform:\s*none[^}]*transition:\s*none/su);
});

test("Polished Nightlife motion stays purposeful, scoped and accessibility-aware", async () => {
  const [css, polish, carousel] = await Promise.all([
    readFile(cssUrl, "utf8"),
    readFile(accessPolishUrl, "utf8"),
    readFile(roomPreviewCarouselUrl, "utf8"),
  ]);

  assert.match(polish, /--motion-press:\s*120ms[^}]*--motion-panel:\s*320ms[^}]*--motion-scene:\s*520ms[^}]*--motion-scene-cycle:\s*4500ms/su);
  assert.match(polish, /\.compact-hero__image--active\s*\{[^}]*animation:\s*night-hero-settle var\(--motion-scene-cycle\)/su);
  assert.match(polish, /\.compact-hero__image--outgoing\s*\{[^}]*animation:\s*night-hero-exit 900ms/su);
  assert.match(polish, /\.compact-hero__shade\s*\{[^}]*animation:\s*night-shade-arrive/su);
  assert.match(polish, /\.drop-card__image::before\s*\{[^}]*opacity:\s*\.38[^}]*linear-gradient\(180deg/su);
  assert.match(polish, /\.drop-explorer\.is-revealed \.drop-card__image img\s*\{[^}]*animation:\s*card-image-arrive/su);
  assert.match(polish, /@media \(hover: hover\) and \(pointer: fine\)[\s\S]*?\.drop-card:hover \.drop-card__image::before/su);
  assert.match(polish, /\.payment-method-detail\s*\{[^}]*animation:\s*room-item-arrive/su);
  assert.match(polish, /\.payment-option\.selected::before\s*\{[^}]*scaleY\(1\)/su);
  assert.match(polish, /\.compact-hero__copy > div,[\s\S]*?animation-name:\s*night-actions-arrive/su);
  assert.match(polish, /\.payment-option:not\(\.selected\) \.payment-method-choice\s*\{[^}]*opacity:\s*1/su);
  assert.doesNotMatch(polish, /\.payment-option:not\(\.selected\) \.payment-method-choice\s*\{[^}]*opacity:\s*\.[0-9]/su);
  assert.match(polish, /\.wallet-pass\s*\{[^}]*animation:\s*pass-arrive/su);
  assert.match(polish, /\.room-message,[\s\S]*?animation:\s*room-item-arrive/su);
  assert.match(polish, /\.analytics-bar-list i b\s*\{[^}]*animation:\s*data-resolve/su);
  assert.match(polish, /@media \(prefers-reduced-transparency:\s*reduce\)[\s\S]*?\.night-mobile-menu__panel\s*\{[^}]*backdrop-filter:\s*none/su);
  assert.match(polish, /@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.compact-hero > img,[\s\S]*?animation:\s*none/su);
  assert.match(carousel, /data-active=\{active\}/u);
  assert.doesNotMatch(`${css}\n${polish}`, /animation:\s*[^;]*(?:infinite)[^;]*compact-hero/iu);
});

test("one featured night drives The Drop and Room without a preceding hero", async () => {
  const [experience, explorer] = await Promise.all([
    readFile(activeNightUrl, "utf8"),
    readFile(new URL("../app/event-explorer.tsx", import.meta.url), "utf8"),
  ]);

  assert.doesNotMatch(experience, /aria-label="Featured night"|Plans, sorted\./u);
  assert.match(experience, /<h1 id="drop-title">Where are we going\?<\/h1>/u);
  assert.match(experience, /const active = events\.find\(/u);
  assert.match(experience, /data-active-night=\{active\?\.slug/u);
  assert.match(experience, /<EventExplorer events=\{events\} featuredSlug=\{active\?\.slug\}/u);
  assert.match(experience, /<RoomPreviewCarousel Intro=\{RoomIntro\} RecordButton=\{RoomRecord\}>/u);
  assert.equal(experience.match(/<RoomPhone event=\{active\}/gu)?.length, 2);
  assert.match(experience, /aria-hidden="true" unoptimized\s*\/>/u);
  assert.ok(experience.includes('`/devices/box-office-${conversation}.webp`'));
  assert.equal(experience.match(/>Browse all events<\/ActionLink>/gu)?.length, 1);
  assert.match(experience, /<EventExplorer[^>]+\/>\s*\{events.length > 0 && <div className="box-office-drop-actions">/u);
  assert.match(explorer, /!full && <div className="box-office-drop-actions">/u);
  assert.doesNotMatch(experience, /sceneInterval|className="active-night-autoplay-toggle"|(?:Pause|Resume|Previous|Next) featured night|compact-hero__image--outgoing/u);
  assert.match(explorer, /data-featured=\{event\.slug === featuredSlug \? "true"/u);
});

test("mobile customers retain wallet access and form controls do not trigger iOS zoom", async () => {
  const [css, dock] = await Promise.all([readFile(cssUrl, "utf8"), readFile(customerDockUrl, "utf8")]);

  assert.match(css, /\.customer-dock\s*\{[^}]*display:\s*none/su);
  assert.match(css, /@media \(max-width: 700px\)[\s\S]*?\.customer-dock\s*\{[^}]*position:\s*fixed/su);
  assert.match(dock, /label: "My Nights"/u);
  assert.match(dock, /pathname\.startsWith\("\/my-nights"\)/u);
  assert.match(css, /@media \(max-width: 700px\)[\s\S]*?input,\s*select,\s*textarea\s*\{[^}]*font-size:\s*16px/su);
});

test("public navigation belongs to each header on mobile and desktop", async () => {
  const [css, polish, home, about, events, help, privacy, mobileNavigation, dock] = await Promise.all([
    readFile(cssUrl, "utf8"),
    readFile(accessPolishUrl, "utf8"),
    readFile(homeUrl, "utf8"),
    readFile(aboutUrl, "utf8"),
    readFile(new URL("../app/events/events-screen.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/help/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/privacy/page.tsx", import.meta.url), "utf8"),
    readFile(mobileNavigationUrl, "utf8"),
    readFile(customerDockUrl, "utf8"),
  ]);

  for (const page of [home, events]) assert.match(page, /<BoxOfficeHeader \/>/u);
  assert.match(await readFile(new URL("../app/box-office-header.tsx", import.meta.url), "utf8"), /<PublicNavigation primaryVisible \/>/u);
  for (const page of [about, help, privacy]) assert.match(page, /<PublicNavigation(?: primaryVisible)? \/>/u);
  assert.doesNotMatch(dock, /MobileNavigation|PublicNavigation/u);
  assert.match(mobileNavigation, /href: "\/events", label: "The Drop"/u);
  assert.match(mobileNavigation, /href: "\/my-nights", label: "My Nights"/u);
  assert.match(mobileNavigation, /href: "\/organizer\/submit", label: "List your event"/u);
  assert.match(mobileNavigation, /href: "\/about", label: "About us"/u);
  assert.match(mobileNavigation, /href: "\/help", label: "Help"/u);
  assert.match(dock, /href: "\/events", label: "The Drop"/u);
  assert.match(dock, /href: "\/my-nights", label: "My Nights"/u);
  assert.match(mobileNavigation, /aria-expanded=\{open\}/u);
  assert.match(await readFile(new URL("../app/use-header-panel.ts", import.meta.url), "utf8"), /event\.key === "Escape"/u);
  for (const icon of ["CalendarDays", "Ticket", "UsersRound", "CalendarPlus", "Info", "LifeBuoy"]) assert.match(mobileNavigation, new RegExp(icon, "u"));
  assert.match(css, /\.night-mobile-menu\s*\{[^}]*position:\s*relative[^}]*display:\s*block/su);
  assert.match(css, /\.night-mobile-menu__trigger\s*\{[^}]*position:\s*static/su);
  assert.doesNotMatch(css, /\.night-mobile-menu__trigger\s*\{[^}]*position:\s*fixed/su);
  assert.match(css, /\.night-mobile-menu__panel\s*\{[^}]*position:\s*absolute[^}]*border-radius:\s*12px[^}]*background:\s*rgba\(18,19,17,\.68\)[^}]*box-shadow:\s*none/su);
  assert.match(css, /\.night-mobile-menu__panel\s*\{[^}]*-webkit-backdrop-filter:\s*blur\(18px\) saturate\(\.9\)[^}]*backdrop-filter:\s*blur\(18px\) saturate\(\.9\)/su);
  assert.match(css, /\.night-mobile-menu\.is-open \.night-mobile-menu__panel\s*\{[^}]*opacity:\s*1[^}]*visibility:\s*visible/su);
  assert.match(css, /\.night-mobile-menu__panel-header\s*\{[^}]*min-height:\s*40px[^}]*display:\s*flex[^}]*border-bottom:\s*1px solid/su);
  assert.match(css, /\.night-mobile-menu__links\s*\{[^}]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)[^}]*padding-top:\s*4px/su);
  assert.match(css, /\.night-mobile-menu\.is-open \.night-mobile-menu__close\s*\{[^}]*opacity:\s*1[^}]*rotate\(0\) scale\(1\)/su);
  assert.match(css, /\.night-mobile-menu \.night-mobile-menu__panel a\s*\{[^}]*min-height:\s*44px[^}]*border-radius:\s*0[^}]*color:\s*rgba\(255,255,255,\.76\)/su);
  assert.match(css, /@media \(max-width:\s*700px\)[\s\S]*?\.night-mobile-menu__panel\s*\{[^}]*width:\s*min\(276px, calc\(100vw - 24px\)\)[^}]*padding:\s*5px[^}]*right:\s*0/su);
  assert.match(css, /@media \(max-width:\s*700px\)[\s\S]*?\.night-mobile-menu \.night-mobile-menu__panel a\s*\{[^}]*min-height:\s*42px[^}]*font-size:\s*13px/su);
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.night-mobile-menu__trigger, \.night-mobile-menu__panel, \.night-mobile-menu__close, \.night-mobile-menu__links\s*\{[^}]*transition:\s*none/su);
  assert.match(mobileNavigation, /const links = \[[\s\S]*?aria-hidden=\{!open\}[\s\S]*?tabIndex=\{open \? undefined : -1\}/su);
  assert.doesNotMatch(mobileNavigation, /night-mobile-menu__group|night-mobile-menu__label/u);
  assert.match(mobileNavigation, /night-mobile-menu__panel-header[\s\S]*?night-mobile-menu__close[\s\S]*?<X size=\{18\}/su);
  assert.match(polish, /secondary customer menu[\s\S]*?\.night-mobile-menu__panel a\s*\{[^}]*border-radius:\s*0[^}]*box-shadow:\s*none/su);
  assert.match(polish, /\.night-mobile-menu__panel\s*\{[^}]*box-shadow:\s*none/su);
});

test("the program-wide type scale never returns to ant-sized visible text", async () => {
  const [css, accessPolish] = await Promise.all([
    readFile(cssUrl, "utf8"),
    readFile(accessPolishUrl, "utf8"),
  ]);
  const declarations = `${css}\n${accessPolish}`.matchAll(/font-size:\s*([0-9.]+)px/gu);
  const undersized = [...declarations]
    .map((match) => Number(match[1]))
    .filter((size) => size > 0 && size < 10);

  assert.deepEqual(undersized, []);
  assert.match(css, /\.main-nav\s*\{[^}]*font-size:\s*16px/su);
  assert.match(css, /\.drop-controls button\s*\{[^}]*font-size:\s*14px/su);
  assert.match(css, /\.drop-card__note\s*\{[^}]*font-size:\s*14px/su);
  assert.match(css, /\.room-message__body > header span\s*\{[^}]*font-size:\s*10px/su);
  assert.match(css, /\.room-bubble > p\s*\{[^}]*font-size:\s*16px/su);
});

test("returning buyers recover and manage the whole purchase through My Nights", async () => {
  const [myNights, hub, recoveryClaim, paymentReturn] = await Promise.all([
    readFile(myNightsUrl, "utf8"),
    readFile(nightHubUrl, "utf8"),
    readFile(new URL("../app/api/customer/recovery/claim/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/payment/return/payment-return.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(myNights, /Email my access link/u);
  assert.match(myNights, /Enter the email you booked with/u);
  assert.match(myNights, /Show my ticket/u);
  assert.match(myNights, /The Room/u);
  assert.match(myNights, /canEnterRoom/u);
  assert.match(hub, /Ticket <span>\{tickets\.length\}/u);
  assert.match(hub, /The Night<\/button>/u);
  assert.match(hub, /What comes with it/u);
  assert.match(hub, /Booking &amp; help/u);
  assert.match(hub, /tierDescription/u);
  assert.match(recoveryClaim, /\/my-nights\?recovered=1/u);
  assert.match(paymentReturn, /\/my-nights\/\$\{encodeURIComponent/u);
});

test("event-day journeys remain available beyond the open browser tab", async () => {
  const [dock, hub, roomNotifications, serviceWorker, scanner] = await Promise.all([
    readFile(customerDockUrl, "utf8"),
    readFile(nightHubUrl, "utf8"),
    readFile(roomNotificationsUrl, "utf8"),
    readFile(serviceWorkerUrl, "utf8"),
    readFile(scannerUrl, "utf8"),
  ]);
  assert.doesNotMatch(dock, /href="\/notifications"/u);
  assert.match(hub, /notification-bell/u);
  assert.match(hub, /Open offline door pass/u);
  assert.match(hub, /TicketTransfer/u);
  assert.match(roomNotifications, /Notification\.requestPermission\(\)/u);
  assert.match(roomNotifications, /role="switch" aria-checked=\{enabled\}/u);
  assert.match(roomNotifications, /JSON\.stringify\(host \? \{ hostUpdates: next \} : \{ roomMessages: next \}\)/u);
  assert.doesNotMatch(roomNotifications, /<select|Mute for|Send me a test notification|notifications\/test/u);
  assert.match(serviceWorker, /addEventListener\("push"/u);
  assert.match(serviceWorker, /showNotification/u);
  assert.match(serviceWorker, /notificationclick/u);
  assert.match(scanner, /Saved offline/u);
  assert.match(scanner, /clientScanId/u);
  assert.match(scanner, /Find a guest or purchase/u);
  assert.match(scanner, /Supervisor undo/u);
});

test("roadmap 5–7 stays inside compact existing journeys", async () => {
  const [css, support, waitlist, roomOperations, hub] = await Promise.all([
    readFile(cssUrl, "utf8"),
    readFile(supportCentreUrl, "utf8"),
    readFile(waitlistUrl, "utf8"),
    readFile(roomOperationsUrl, "utf8"),
    readFile(nightHubUrl, "utf8"),
  ]);
  assert.match(roomOperations, /Pause guest messages/u);
  assert.match(roomOperations, /Slow mode/u);
  assert.match(roomOperations, /Official memory/u);
  assert.match(waitlist, /private 30-minute offer/u);
  assert.match(support, /Questions, returns and event changes\./u);
  assert.match(support, /Accept new date/u);
  assert.match(support, /Request refund/u);
  assert.match(hub, /<SupportCentre slug=\{event\.slug\}/u);
  assert.match(css, /\.event-waitlist\s*\{[^}]*display:\s*grid[^}]*gap:\s*7px/su);
  assert.match(css, /\.night-support\s*\{[^}]*max-width:\s*820px/su);
});

test("checkout conversion actions look and behave like primary controls", async () => {
  const [css, checkout, checkoutCss, layout, paymentRoute] = await Promise.all([
    readFile(cssUrl, "utf8"),
    readFile(new URL("../app/checkout/[slug]/checkout-form.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/checkout/[slug]/checkout-panels.css", import.meta.url), "utf8"),
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/api/payments/initialize/route.ts", import.meta.url), "utf8"),
  ]);

  assert.match(css, /\.event-page \.checkout-link\s*\{[^}]*background:\s*var\(--ink\)[^}]*font-weight:\s*600/su);
  assert.doesNotMatch(css, /\.event-page \.checkout-link(?::hover|:active)?\s*\{[^}]*box-shadow/su);
  assert.match(css, /\.pay-button\s*\{[^}]*min-height:\s*53px[^}]*background:\s*#f0ecdf[^}]*font-weight:\s*600/su);
  assert.doesNotMatch(css, /\.pay-button(?::hover:not\(:disabled\)|:active:not\(:disabled\))?\s*\{[^}]*box-shadow/su);
  assert.match(css, /\.pay-button:focus-visible\s*\{[^}]*outline:/su);
  assert.match(checkout, /payment-providers\/mtn-momo\.svg/u);
  assert.match(checkout, /payment-providers\/telecel-cash\.svg/u);
  assert.match(checkout, /payment-providers\/at-money\.svg/u);
  assert.match(checkout, /<ActionButton type="button" className="pay-button"[^\n]*onClick=\{continueToPay\}/u);
  assert.match(checkoutCss, /\.checkout-summary \.pay-button\s*\{[^}]*min-height:\s*48px[^}]*background:\s*var\(--booking-accent\)/su);
  assert.match(checkout, /Mobile Money<small>MTN MoMo, Telecel Cash or AT Money/u);
  assert.match(checkout, /("Card" : "Cards")\}<small>Visa or Mastercard through Paystack/u);
  assert.match(checkout, /useState<"mobile_money" \| "card" \| "crypto" \| null>\(isGuestList && paystackEnabled \? "card" : null\)/u);
  assert.match(checkout, /<fieldset className="payment-methods"[^>]*>/u);
  assert.match(checkout, /type="radio" name="paymentMethod"/u);
  assert.match(checkout, /paymentMethod === "mobile_money" \? <div className="payment-method-detail">/u);
  assert.match(checkout, /Paystack to enter your card details securely/u);
  assert.match(checkout, /payment-providers\/visa\.svg/u);
  assert.match(checkout, /payment-providers\/mastercard\.svg/u);
  assert.match(checkout, /checkout-method-marks" role="img" aria-label="Accepted cards: Visa and Mastercard"/u);
  assert.doesNotMatch(checkout, /cardNumber|card_number|cvv|expiry/iu);
  assert.doesNotMatch(checkout, /Smartphone checkout/u);
  assert.match(checkout, /controller\.abort\(\), 15_000/u);
  assert.doesNotMatch(checkout, /Turnstile|turnstileToken|browser security/iu);
  assert.doesNotMatch(paymentRoute, /Turnstile|turnstileToken|browser security/iu);
  assert.match(paymentRoute, /https:\/\/api\.paystack\.co\/charge/u);
  assert.match(paymentRoute, /https:\/\/api\.paystack\.co\/transaction\/initialize/u);
  assert.match(paymentRoute, /mtn: "mtn", telecel: "vod", at: "atl"/u);
  assert.match(paymentRoute, /channels: \[paymentMethod\]/u);
  assert.match(paymentRoute, /paymentMethod === "card" \? "card" : paymentProvider === "seevplus" \? paymentMethod : `mobile_money:/u);
  assert.match(css, /\.payment-methods\s*\{[^}]*border:\s*0/su);
  assert.match(css, /\.payment-option\s*\{[^}]*border-top:\s*1px solid/su);
  assert.match(css, /\.card-payment-detail\s*\{[^}]*border:\s*0[^}]*background:\s*transparent/su);
  assert.match(checkout, /authorizationUrl \?\? data\.nextUrl/u);
  assert.doesNotMatch(layout, /challenges\.cloudflare\.com/u);
});

test("customer and staff journeys do not load Cloudflare challenges", async () => {
  const paths = [
    "../app/checkout/[slug]/checkout-form.tsx",
    "../app/tickets/ticket-wallet.tsx",
    "../app/organizer/submit/submission-form.tsx",
    "../app/admin/login/login-form.tsx",
    "../app/admin/bootstrap/bootstrap-form.tsx",
    "../app/api/payments/initialize/route.ts",
    "../app/api/customer/recovery/route.ts",
    "../app/api/submissions/route.ts",
    "../app/api/admin/session/route.ts",
    "../app/api/admin/bootstrap/route.ts",
    "../worker/index.ts",
    "../.github/workflows/deploy.yml",
  ];
  const source = (await Promise.all(paths.map((path) => readFile(new URL(path, import.meta.url), "utf8")))).join("\n");

  assert.doesNotMatch(source, /Turnstile|turnstileToken|challenges\.cloudflare\.com|browser security/iu);
});

test("public organiser actions keep submission public and named workspaces protected", async () => {
  const [homeShell, activeNight, organizer, submission, adminSubmissions] = await Promise.all([
    readFile(homeUrl, "utf8"),
    readFile(activeNightUrl, "utf8"),
    readFile(organizerUrl, "utf8"),
    readFile(submissionUrl, "utf8"),
    readFile(adminSubmissionsUrl, "utf8"),
  ]);
  const footer = await readFile(new URL("../app/box-office-footer.tsx", import.meta.url), "utf8");
  const header = await readFile(new URL("../app/box-office-header.tsx", import.meta.url), "utf8");
  const home = `${homeShell}\n${activeNight}\n${footer}\n${header}`;

  assert.doesNotMatch(home, /href="\/organizer"/u);
  assert.equal(home.match(/href="\/organizer\/submit"/gu)?.length, 1);
  assert.match(home, />Organisers\s*</u);
  assert.match(home, /href="\/hosts"/u);
  assert.match(organizer, /redirect\("\/organizer\/workspace"\)/u);
  assert.doesNotMatch(organizer, /ops-shell|Ticket sales|Gross sales|Attendees/u);
  assert.match(submission, /<PublicNavigation \/>/u);
  assert.match(submission, /className="submission-header__signin"/u);
  assert.match(submission, /aria-label="Organiser access"/u);
  assert.match(submission, /Organiser sign in/u);
  assert.match(submission, /private organiser workspace/u);
  assert.match(submission, /Tickets and RSVPs/u);
  assert.match(submission, /Guest updates, The Room and entry tools/u);
  assert.match(submission, /Sales, promoter results and arrivals/u);
  assert.match(adminSubmissions, /readAdminSession\(request\.headers\.get\("cookie"\)\)/u);
  assert.match(adminSubmissions, /if \(!actor\) return Response\.json\([^;]+status: 401/su);
});

test("organiser consent stays aligned with the submission content on desktop and mobile", async () => {
  const [css, form] = await Promise.all([
    readFile(cssUrl, "utf8"),
    readFile(new URL("../app/organizer/submit/submission-form.tsx", import.meta.url), "utf8"),
  ]);

  assert.match(form, /className="submission-consent submission-consent--check"/u);
  assert.match(css, /\.submission-form > section > \.submission-consent--check\s*\{[^}]*grid-column:\s*2 \/ -1[^}]*grid-template-columns:\s*18px minmax\(0, 1fr\)[^}]*align-items:\s*start[^}]*text-transform:\s*none/su);
  assert.match(css, /\.submission-consent--check input\s*\{[^}]*width:\s*16px[^}]*height:\s*16px[^}]*margin:\s*4px 0 0/su);
  assert.match(css, /@media \(max-width: 640px\)[\s\S]*?\.submission-fields label\.wide, \.submission-form > section > \.submission-consent--check\s*\{[^}]*grid-column:\s*auto/su);
});

test("organiser submission controls end in straight baselines", async () => {
  const [css, polish] = await Promise.all([
    readFile(cssUrl, "utf8"),
    readFile(accessPolishUrl, "utf8"),
  ]);

  assert.match(css, /\.submission-fields input, \.submission-fields select, \.submission-fields textarea[^}]*border-bottom:\s*1px solid #8d8b84[^}]*border-radius:\s*0/su);
  assert.match(polish, /Organiser submissions use one honest baseline[\s\S]*?\.submission-fields :is\(input, select, textarea\)\s*\{[^}]*border-radius:\s*0/su);
  assert.match(polish, /\.submission-fields :is\(input, select, textarea\):focus,[\s\S]*?border-bottom-color:\s*var\(--signal\)[^}]*outline:\s*0/su);
  assert.match(polish, /\.submission-consent--check input\s*\{[^}]*border-radius:\s*0/su);
});

test("About us has its own open page and no longer interrupts the landing page", async () => {
  const [home, about, css, polish] = await Promise.all([
    readFile(homeUrl, "utf8"),
    readFile(aboutUrl, "utf8"),
    readFile(cssUrl, "utf8"),
    readFile(accessPolishUrl, "utf8"),
  ]);

  assert.match(home, /<BoxOfficeFooter home \/>/u);
  const footer = await readFile(new URL("../app/box-office-footer.tsx", import.meta.url), "utf8");
  assert.match(footer, /<Link href="\/about">About us<\/Link>/u);
  assert.doesNotMatch(home, /<nav aria-label="Main navigation">[^<]*(?:<[^>]+>[^<]*)*<Link href="\/hosts">/u);
  assert.doesNotMatch(home, /id="about"|className="becore-about"|Accra plans differently/u);
  assert.match(about, /className="about-page(?: [^"]+)?"/u);
  assert.match(about, /needed a plan/u);
  assert.match(about, /Your people are already in the Room/u);
  assert.match(about, /A good night deserves an encore/u);
  assert.match(about, /which tickets sold, which promoters brought people and when the crowd arrived/u);
  assert.match(about, /Made for how Accra moves/u);
  assert.match(home, /className="box-office-guest-kit"/u);
  assert.match(home, /Keep your bookings and entry passes in My Nights/u);
  assert.match(css, /\.about-hero\s*\{[^}]*display:\s*grid[^}]*border-bottom:\s*1px solid #aaa79e/su);
  assert.match(css, /\.about-reasons article\s*\{[^}]*border-bottom:\s*1px solid #cbc7bd/su);
  assert.doesNotMatch(css, /\.about-(?:hero|reasons|close)[^}]*box-shadow/su);
  assert.match(css, /@media \(max-width: 800px\)[\s\S]*?\.about-hero\s*\{[^}]*grid-template-columns:\s*1fr/su);
  assert.match(css, /\.organizer-intelligence\s*\{[^}]*grid-template-columns:/su);
  assert.match(css, /\.organizer-intelligence \.night-kicker\s*\{[^}]*color:\s*#5f5c55/su);
  assert.match(css, /\.about-hero h1\s*\{[^}]*font-size:\s*clamp\(58px, 6\.4vw, 92px\)[^}]*line-height:\s*\.88/su);
  assert.match(polish, /\.organizer-intelligence__copy > a,[\s\S]*?border-radius:\s*0/su);
  assert.doesNotMatch(css, /\.organizer-intelligence[^}]*box-shadow/su);
  assert.match(css, /@media \(max-width: 900px\)[\s\S]*?\.organizer-intelligence\s*\{[^}]*grid-template-columns:\s*1fr/su);
});

test("first-owner setup explains its one-use key without exposing a credential", async () => {
  const [page, form, css] = await Promise.all([
    readFile(ownerBootstrapUrl, "utf8"),
    readFile(ownerBootstrapFormUrl, "utf8"),
    readFile(accessPolishUrl, "utf8"),
  ]);

  assert.match(page, /Create the first owner\./u);
  assert.match(page, /closes as soon as the account is created/u);
  assert.match(form, /One-time setup key/u);
  assert.match(form, /ADMIN_ACCESS_KEY/u);
  assert.match(form, /Secrets cannot be viewed again/u);
  assert.match(form, /id="owner-name"/u);
  assert.match(form, /id="owner-email"/u);
  assert.match(css, /\.admin-bootstrap__form\s*\{[^}]*grid-template-columns:\s*repeat\(2/su);
  assert.doesNotMatch(`${page}\n${form}`, /ADMIN_ACCESS_KEY\s*=|sk_(?:live|test)_/u);
});

test("fees and named staff stay inside one compact, role-bound operations system", async () => {
  const [fees, accounts, roles, css] = await Promise.all([
    readFile(feeSettingsUrl, "utf8"),
    readFile(staffAccountsUrl, "utf8"),
    readFile(staffRolesUrl, "utf8"),
    readFile(cssUrl, "utf8"),
  ]);

  assert.match(fees, /<main className="ops-page">/u);
  assert.match(fees, /<OperationsNav actor=\{actor\} role=\{role\} active="\/admin\/fees"/u);
  assert.doesNotMatch(fees, /settings-page|const links =|Platform configuration/u);
  assert.match(accounts, /className="role-boundary"/u);
  assert.match(accounts, /> Can</u);
  assert.match(accounts, /> Cannot</u);
  assert.match(accounts, /roleDefinition\.eventScoped/u);
  assert.match(roles, /support:\s*\{/u);
  assert.match(roles, /isWorkspacePathAllowed/u);
  assert.match(css, /\.role-boundary\s*\{/u);
});

test("every role-scoped workspace link has an exhaustive renderable icon mapping", async () => {
  const [chrome, roles] = await Promise.all([
    readFile(new URL("../app/workspace-chrome.tsx", import.meta.url), "utf8"),
    readFile(new URL("../lib/staff-roles.ts", import.meta.url), "utf8"),
  ]);
  assert.match(chrome, /Record<\(typeof STAFF_WORKSPACE_LINKS\)\[number\]\["href"\], typeof Menu>/u);
  const links = roles.split("export const STAFF_WORKSPACE_LINKS = [")[1].split("] as const")[0];
  const iconMap = chrome.split("const icons:")[1].split("};")[0];
  for (const [, href] of links.matchAll(/href: "([^"]+)"/gu)) {
    assert.ok(iconMap.includes(`"${href}":`), `Missing workspace icon for ${href}`);
  }
});

test("every private workspace shares role-scoped navigation and collapsible tools", async () => {
  const [chrome,navigation,account,scanner,organiser,css] = await Promise.all([
    readFile(new URL("../app/workspace-chrome.tsx",import.meta.url),"utf8"),
    readFile(operationsNavUrl,"utf8"),readFile(accountPageUrl,"utf8"),readFile(scannerUrl,"utf8"),
    readFile(new URL("../app/organizer/workspace/organizer-suite.tsx",import.meta.url),"utf8"),
    readFile(new URL("../app/workspace.css",import.meta.url),"utf8"),
  ]);
  for(const component of [navigation,account,scanner,organiser])assert.match(component, /<WorkspaceChrome/u);
  assert.match(chrome,/STAFF_WORKSPACE_LINKS\.filter/u);
  assert.match(chrome,/aria-current=\{x\.active \? "page"/u);
  assert.match(chrome,/aria-controls="workspace-navigation" aria-expanded=\{open\}/u);
  assert.match(chrome,/<details className="workspace-tools"/u);
  assert.doesNotMatch(chrome,/<WorkspaceJump/u);
  assert.match(css,/\.workspace-sidebar\[data-open=true\]\{display:block/u);
});

test("workplace dashboards choose one event without horizontal event rails", async () => {
  const [operations, roomOperations, organiser, css] = await Promise.all([
    readFile(eventOperationsUrl, "utf8"),
    readFile(roomOperationsUrl, "utf8"),
    readFile(organizerWorkspaceUrl, "utf8"),
    readFile(cssUrl, "utf8"),
  ]);

  assert.match(operations, /className="workspace-event-picker"/u);
  assert.match(operations, /id="operations-event"/u);
  assert.match(roomOperations, /className="workspace-event-picker room-ops__event"/u);
  assert.match(roomOperations, /id="room-event"/u);
  assert.match(organiser, /className="workspace-event-picker organizer-event-picker"/u);
  assert.match(organiser, /id="organizer-event"/u);
  assert.doesNotMatch(`${operations}\n${organiser}`, /operations-event-strip|organizer-event-tabs/u);
  assert.match(css, /\.workspace-event-picker\s*\{[^}]*grid-template-columns:/su);
});

test("project dropdowns use a soft progressively enhanced picker", async () => {
  const [css, roomNotifications] = await Promise.all([
    readFile(accessPolishUrl, "utf8"),
    readFile(roomNotificationsUrl, "utf8"),
  ]);

  assert.match(css, /:where\(\.workspace-event-picker,[^}]*select\s*\{[^}]*border-radius:\s*11px/su);
  assert.match(css, /@supports \(appearance:\s*base-select\)/u);
  assert.match(css, /select::picker\(select\)\s*\{[^}]*border-radius:\s*14px/su);
  assert.match(css, /\.workspace-jump select::picker\(select\)\s*\{[^}]*border-radius:\s*13px/su);
  assert.match(css, /option:checked\s*\{[^}]*background:\s*#e9e7e0/su);
  assert.match(css, /select:open::picker-icon\s*\{[^}]*rotate:\s*180deg/su);
  assert.match(css, /\.curation-page[^}]*\.before-night[^}]*\.room-modal[^}]*\.event-waitlist/su);
  assert.doesNotMatch(`${css}\n${roomNotifications}`, /room-notifications__controls|<select/u);
  assert.match(css, /\.submission-fields\) select::picker\(select\)/u);
});

test("operations lists stay bounded and dashboard selections use straight markers", async () => {
  const [polish, orders, ordersApi, staff, room] = await Promise.all([
    readFile(accessPolishUrl, "utf8"),
    readFile(orderOperationsUrl, "utf8"),
    readFile(orderOperationsApiUrl, "utf8"),
    readFile(staffAccountsUrl, "utf8"),
    readFile(roomUrl, "utf8"),
  ]);

  assert.match(ordersApi, /const pageSize = 10/u);
  assert.match(ordersApi, /LIMIT \? OFFSET \?/u);
  assert.match(ordersApi, /orders: orders\.results\.map/u);
  assert.match(ordersApi, /total, page, pageSize/u);
  assert.match(orders, /<Pagination page=\{page\} totalPages=\{pageCount\} onChange=/u);
  assert.match(orders, /aria-label="Orders pages"/u);
  assert.match(orders, /Showing \{firstVisible\}–\{lastVisible\} of \{total\}/u);
  assert.match(staff, /className=\{`staff-list__new/u);
  assert.match(staff, />New person</u);
  assert.doesNotMatch(staff, /<header><div><p>Named access only<\/p><h1>People &amp; permissions<\/h1><\/div><button/u);
  assert.match(polish, /Operational navigation uses a side marker/u);
  assert.match(polish, /\.ops-page \.curation-nav nav a\.active::after,[\s\S]*?display:\s*none/su);
  assert.match(polish, /\.ops-page \.curation-nav nav a\.active::before,[\s\S]*?width:\s*2px/su);
  assert.match(polish, /\.ops-page \.ops-main :where\(button, input, select, textarea\)[\s\S]*?border-radius:\s*0/su);
  assert.match(room, /className="room-flash-toggle"/u);
  assert.match(room, /<RoomNotifications slug=\{slug\} onNotice=\{setNotice\} \/>/u);
});

test("controls keep soft corners while information flows in open straight-edged sections", async () => {
  const [css, polish] = await Promise.all([
    readFile(cssUrl, "utf8"),
    readFile(accessPolishUrl, "utf8"),
  ]);
  assert.match(css, /--radius-control:\s*10px[^}]*--radius-picker:\s*11px[^}]*--radius-surface:\s*14px/su);
  assert.match(css, /\.workspace-event-picker select\s*\{[^}]*border-radius:\s*var\(--radius-picker\)/su);
  assert.match(polish, /:where\(a, button, input, select, textarea, summary\)\s*\{[^}]*border-radius:\s*var\(--radius-control\)/su);
  assert.match(polish, /Straight selection markers[\s\S]*?\.night-hub__tabs button[^}]*\)\s*\{[^}]*border-radius:\s*0/su);
  assert.match(polish, /My Nights overview actions are ruled rows[\s\S]*?\.night-overview article > div > :is\(button, a\)\s*\{[^}]*border-radius:\s*0[^}]*appearance:\s*none/su);
  assert.match(polish, /\.scene-host\s*\{[^}]*border-radius:\s*0[^}]*background:\s*transparent[^}]*box-shadow:\s*none/su);
  assert.match(css, /\.compact-hero__copy > div a, \.compact-hero__single\s*\{[^}]*border:\s*1px solid/su);
  assert.doesNotMatch(polish, /\[class\*="-(?:card|panel|surface|notice|alert|message|editor|table|pass|state)"\][\s\S]*?border-radius:\s*var\(--radius-surface\)/su);
  assert.match(polish, /Open-flow interface contract[\s\S]*?\.operations-metrics,[\s\S]*?\.organizer-portfolio > div\s*\{[^}]*border-radius:\s*0[^}]*background:\s*transparent/su);
  assert.match(polish, /\.operations-grid > section,[\s\S]*?\.organizer-answers article\s*\{[^}]*border-top:\s*1px solid var\(--flow-strong\)[^}]*border-radius:\s*0[^}]*background:\s*transparent/su);
});

test("the interface has no effective shadows, tinted fills or curved text-edge controls", async () => {
  const [css, polish] = await Promise.all([
    readFile(cssUrl, "utf8"),
    readFile(accessPolishUrl, "utf8"),
  ]);
  assert.match(polish, /Absolute flatness contract:[\s\S]*?\*,\s*\*::before,\s*\*::after\s*\{[^}]*box-shadow:\s*none !important[^}]*text-shadow:\s*none !important/su);
  assert.doesNotMatch(`${css}\n${polish}`, /filter\s*:\s*drop-shadow/iu);
  const shadowValues = [...`${css}\n${polish}`.matchAll(/box-shadow:\s*([^;}]+)/gu)].map((match) => match[1].trim());
  assert.ok(shadowValues.length > 0);
  assert.ok(shadowValues.every((value) => value.startsWith("none")), `non-flat shadow declarations: ${shadowValues.filter((value) => !value.startsWith("none")).join(", ")}`);

  assert.match(polish, /Straight selection markers[\s\S]*?\.drop-controls button\[aria-selected="true"\]::after,[\s\S]*?\.room-modes > button\.active::after\s*\{[^}]*display:\s*block[^}]*transform:\s*scaleX\(1\)/su);
  assert.doesNotMatch(css, /\.drop-controls button\[aria-selected="true"\]\s*\{[^}]*border-color:\s*var\(--signal\)/su);
  assert.match(css, /\.drop-vibes button\[aria-selected="true"\]\s*\{[^}]*background:\s*transparent/su);
  assert.match(polish, /\.drop-vibes button,[\s\S]*?\.drop-vibes button\[aria-selected="true"\]\s*\{[^}]*border:\s*0[^}]*background:\s*transparent/su);
  assert.match(css, /\.curation-list > button\.active\s*\{[^}]*background:\s*transparent/u);
  assert.match(css, /\.curation-list > button\.active::before\s*\{[^}]*background:\s*#171713/su);
  assert.doesNotMatch(css, /\.curation-list > button\.active\s*\{[^}]*box-shadow/su);
  assert.doesNotMatch(css, /\.curated-card\.is-picked \.curated-card__image\s*\{[^}]*box-shadow/su);
  assert.doesNotMatch(css, /\.room-product-phone\s*\{[^}]*box-shadow/su);
  assert.doesNotMatch(css, /\.night-room-device\s*\{[^}]*box-shadow/su);
  assert.doesNotMatch(css, /\.night-room-message(?:--right)? > span\s*\{[^}]*box-shadow/su);
  assert.match(polish, /\.room-message\.announcement\s*\{[^}]*border-radius:\s*0[^}]*background:\s*transparent/su);
  assert.match(polish, /\.room-message\.announcement \.room-bubble\s*\{[^}]*border-radius:\s*0[^}]*background:\s*transparent/su);
  assert.match(polish, /\.room-message__actions button\.active\s*\{[^}]*background:\s*transparent[^}]*text-decoration:\s*underline/su);
  assert.match(polish, /Flat-surface contract:[\s\S]*?\.submission-error,[\s\S]*?\.curation-error,[\s\S]*?background:\s*transparent !important/su);
  assert.match(polish, /\.quantity-control button\s*\{[^}]*border:\s*0[^}]*border-bottom:\s*1px solid currentColor[^}]*border-radius:\s*0[^}]*background:\s*transparent/su);
  assert.match(polish, /\.event-rail-status button\s*\{[^}]*border:\s*0[^}]*border-bottom:\s*1px solid currentColor[^}]*border-radius:\s*0[^}]*background:\s*transparent/su);
  assert.match(polish, /\.network-list button\.selected\s*\{[^}]*border-bottom-color:\s*var\(--ink\)/su);
  assert.match(polish, /\.ops-record-list button,[\s\S]*?\.ops-record-list button\.active\s*\{[^}]*border:\s*0[^}]*border-bottom:\s*1px solid #c8c4ba[^}]*background:\s*transparent/su);
  assert.match(polish, /\.support-ops__layout\s*\{[^}]*border:\s*0[^}]*border-top:\s*1px solid #aaa79f[^}]*border-radius:\s*0/su);
  assert.match(polish, /\.status,[\s\S]*?\.order-status\s*\{[^}]*border:\s*0 !important[^}]*background:\s*transparent !important/su);
  assert.match(polish, /\.help-audiences button\.active::after\s*\{[^}]*transform:\s*scaleX\(1\)/su);
  assert.match(polish, /\.room-ops__panel,[\s\S]*?\.organizer-answers article\s*\{[^}]*background:\s*transparent/su);
  assert.match(polish, /\.help-contact article p a,[\s\S]*?\.drop-rail-status button,[\s\S]*?\.night-purchase__support a\s*\)\s*\{[^}]*border-radius:\s*0/su);
  assert.match(polish, /\.room-vip-modal nav button\s*\{[^}]*border-radius:\s*0/su);
  assert.match(polish, /Mobile tap-target contract:[\s\S]*?:root\s*\{[^}]*--tap-target:\s*44px[^}]*\}[\s\S]*?@media \(pointer:\s*coarse\), \(max-width:\s*700px\)/su);
  assert.match(polish, /@media \(pointer:\s*coarse\), \(max-width:\s*700px\)[\s\S]*?\.notification-bell,[\s\S]*?\.quantity-control button,[\s\S]*?\.room-message__actions button,[\s\S]*?min-width:\s*var\(--tap-target\)[^}]*min-height:\s*var\(--tap-target\)/su);
  assert.match(polish, /\.submission-header__actions a\s*\{[^}]*border-radius:\s*0/su);
  assert.match(polish, /Interface legibility contract:[\s\S]*?\.analytics-controls label,[\s\S]*?\.analytics-table span small,[\s\S]*?font-size:\s*12px/su);
  assert.match(css, /\.flash-card__closed\s*\{[^}]*background:\s*#181915/su);
  assert.match(css, /\.room-flash-message__closed\s*\{[^}]*background:\s*#181915/su);
  assert.doesNotMatch(css, /\.(?:flash-card__closed|room-flash-message__closed)[^{]*\{[^}]*gradient/su);
  assert.match(css, /\.night-room-showcase::before\s*\{\s*display:\s*none/u);
  assert.doesNotMatch(css, /\.night-room-peek__stream\s*\{[^}]*radial-gradient/su);
});

test("Room moderation stays scoped and the last mobile cascade prevents focus zoom", async () => {
  const [roomOperations, css, finalCascade] = await Promise.all([
    readFile(roomOperationsUrl, "utf8"),
    readFile(cssUrl, "utf8"),
    readFile(accessPolishUrl, "utf8"),
  ]);

  assert.match(roomOperations, /selectedReports = reports\.filter\(\(report\) => report\.eventSlug === eventSlug\)/u);
  assert.match(roomOperations, /selectedFlashReports = flashReports\.filter\(\(report\) => report\.eventSlug === eventSlug\)/u);
  assert.match(roomOperations, /selectedSuspensions = suspensions\.filter\(\(item\) => item\.eventSlug === eventSlug\)/u);
  assert.match(roomOperations, />Conversation</u);
  assert.match(roomOperations, />Host update</u);
  assert.match(roomOperations, />Official memory</u);
  assert.match(css, /@media \(max-width: 900px\)[\s\S]*?\.curation-workspace\s*\{[^}]*grid-template-columns:\s*1fr[^}]*overflow:\s*visible/su);
  assert.match(finalCascade, /@media \(max-width: 700px\)[\s\S]*?input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\),[\s\S]*?font-size:\s*16px !important/su);
});

test("staff passwords derive in the browser and never ask the Worker to exceed its PBKDF2 cap", async () => {
  const [form, client, session, adminSession] = await Promise.all([
    readFile(ownerBootstrapFormUrl, "utf8"),
    readFile(staffPasswordClientUrl, "utf8"),
    readFile(new URL("../lib/admin-session.ts", import.meta.url), "utf8"),
    readFile(adminSessionUrl, "utf8"),
  ]);
  assert.match(form, /prepareStaffPassword/u);
  assert.match(client, /iterations:\s*passwordIterations/u);
  assert.match(client, /PASSWORD_ITERATIONS/u);
  assert.match(adminSession, /passwordSalt/u);
  assert.doesNotMatch(session, /node:crypto|deriveBits|nodePbkdf2/u);
  const loginPost = adminSession.split("export async function POST")[1].split("export async function PUT")[0];
  assert.doesNotMatch(loginPost, /body\.password\b/u);
});

test("approved Hosts and ticket-holder preparation reach only the assigned organiser workspace", async () => {
  const [adminSubmissions, organizerWorkspace, organizerWorkspaceApi, css] = await Promise.all([
    readFile(adminSubmissionsUrl, "utf8"),
    readFile(organizerWorkspaceUrl, "utf8"),
    readFile(organizerWorkspaceApiUrl, "utf8"),
    readFile(cssUrl, "utf8"),
  ]);

  assert.match(adminSubmissions, /FROM hosts h\s+WHERE h\.slug=\$\{hostSlug\} AND h\.deleted_at IS NULL/u);
  assert.match(adminSubmissions, /JOIN json_each\(s\.host_ids\) choice JOIN hosts h ON h\.id=choice\.value/u);
  assert.match(adminSubmissions, /db\.insert\(hosts\)/u);
  assert.match(adminSubmissions, /db\.insert\(eventHosts\)/u);
  assert.match(organizerWorkspaceApi, /WHERE question\.event_slug IN \(\$\{placeholders\}\)/u);
  assert.match(organizerWorkspaceApi, /INSERT OR IGNORE INTO event_updates/u);
  assert.match(organizerWorkspace, />Before the Night</u);
  assert.match(organizerWorkspace, /data\.attendeeAnswers\.filter\(\(item\) => item\.eventSlug === selectedSlug\)/u);
  assert.match(css, /\.organizer-answers\s*\{[^}]*grid-template-columns:\s*repeat\(2/su);
});

test("help is searchable by role and organiser records follow the verified submission identity", async () => {
  const [help, organizerWorkspace, organizerWorkspaceApi, adminSubmissions, css] = await Promise.all([
    readFile(helpCentreUrl, "utf8"),
    readFile(organizerWorkspaceUrl, "utf8"),
    readFile(organizerWorkspaceApiUrl, "utf8"),
    readFile(adminSubmissionsUrl, "utf8"),
    readFile(cssUrl, "utf8"),
  ]);

  assert.match(help, /Search BeCore Help/u);
  assert.match(help, /"Going out", "Organising", "At the door", "The Room"/u);
  assert.match(help, /Frequently needed/u);
  assert.match(help, /email you used to submit/u);
  assert.match(help, /Understand what moved your Night/u);
  assert.match(help, /href: "\/organizer\/workspace\?area=events&view=insights", label: "Open event insights"/u);
  assert.match(organizerWorkspace, /Your events so far/u);
  assert.match(organizerWorkspace, /Your submissions/u);
  assert.match(organizerWorkspace, /data\.events\.reduce/u);
  assert.match(organizerWorkspaceApi, /organizerScope\(session,'event'\)/u);
  assert.doesNotMatch(organizerWorkspaceApi, /OR submission\.contact_email/u);
  assert.match(organizerWorkspaceApi, /WHERE contact_email = \?/u);
  assert.match(adminSubmissions, /db\.insert\(staffEventAssignments\)/u);
  assert.match(css, /\.help-page > \.help-centre > \.help-guides\s*\{[^}]*grid-template-columns:\s*repeat\(2/su);
  assert.match(css, /@media \(max-width: 700px\)[\s\S]*?\.help-page > \.help-centre > \.help-guides\s*\{[^}]*grid-template-columns:\s*1fr/su);
  assert.match(css, /\.organizer-portfolio > div\s*\{[^}]*grid-template-columns:\s*repeat\(5/su);
});

test("public host metadata leaves the shared brand suffix to the root layout", async () => {
  const [host, layout] = await Promise.all([
    readFile(new URL("../app/hosts/[slug]/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(host, /title: host\.name, description: host\.bio/u);
  assert.match(layout, /template: "%s · BeCore Tickets"/u);
});

test("help search keeps one clear control outside the input's accessible name", async () => {
  const [help, css] = await Promise.all([readFile(helpCentreUrl, "utf8"), readFile(cssUrl, "utf8")]);
  assert.match(help, /<div className="help-search">/u);
  assert.match(help, /<input aria-label="Search BeCore Help"/u);
  assert.match(help, /aria-label="Clear help search"/u);
  assert.doesNotMatch(help, /<label className="help-search">/u);
  assert.match(css, /\.help-search input::-webkit-search-cancel-button\s*\{[^}]*appearance:\s*none/su);
});

test("ticket entry uses a protected real scanner and printable QR receipt", async () => {
  const [scanPage, scanner, wallet, receiptCss] = await Promise.all([
    readFile(new URL("../app/scan/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/scan/scanner.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/tickets/ticket-wallet.tsx", import.meta.url), "utf8"),
    readFile(cssUrl, "utf8"),
  ]);

  assert.match(scanPage, /requireAdminSession\(returnTo, "gate\.scan"\)/u);
  assert.match(scanPage, /\/scan\?event=\$\{encodeURIComponent\(requested\)\}/u);
  assert.match(scanPage, /staff_event_assignments/u);
  assert.match(scanner, /new QrScanner/u);
  assert.match(scanner, /\/api\/admin\/check-in/u);
  assert.doesNotMatch(scanner, /code\.trim\(\)\.length\s*>\s*5/u);
  assert.match(wallet, /<QrPass/u);
  assert.match(wallet, /Payment receipt/u);
  assert.match(receiptCss, /@media print/u);
});

test("launch inventory is database-backed and public defects stay closed", async () => {
  const [events, eventPage, privacy, home, wallet, previewMigration, paymentRoute] = await Promise.all([
    readFile(new URL("../app/events.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/event/[slug]/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/privacy/page.tsx", import.meta.url), "utf8"),
    readFile(activeNightUrl, "utf8"),
    readFile(new URL("../app/tickets/ticket-wallet.tsx", import.meta.url), "utf8"),
    readFile(new URL("../drizzle/0009_eminent_champions.sql", import.meta.url), "utf8"),
    readFile(new URL("../app/api/payments/initialize/route.ts", import.meta.url), "utf8"),
  ]);

  assert.doesNotMatch(events, /after-dark-osu|noir-room-labone|sun-chasers-labadi|longitude-spintex/u);
  assert.match(events, /FROM curated_event_records/u);
  assert.match(events, /FROM event_ticket_tiers/u);
  assert.match(events, /is_test_event AS isTestEvent/u);
  assert.match(previewMigration, /'after-dark-osu'/u);
  assert.match(previewMigration, /'noir-room-labone'/u);
  assert.match(previewMigration, /'sun-chasers-labadi'/u);
  assert.match(previewMigration, /'longitude-spintex'/u);
  assert.match(previewMigration, /`is_test_event`/u);
  assert.match(paymentRoute, /!paystackAvailable\(env,event\.isTestEvent\)/u);
  assert.match(eventPage, /if \(!event\) notFound\(\)/u);
  assert.match(eventPage, /<EventActions/u);
  assert.match(eventPage, /event\.venueMapUrl/u);
  assert.match(privacy, /Privacy notice/u);
  assert.match(home, /active\?\.image/u);
  assert.match(wallet, /\/api\/customer\/recovery/u);
});

test("public browsing is edge-cached without caching private customer journeys", async () => {
  const [worker, cache] = await Promise.all([
    readFile(workerUrl, "utf8"),
    readFile(new URL("../worker/public-page-cache.ts", import.meta.url), "utf8"),
  ]);
  assert.match(cache, /path === "\/" \|\| path === "\/about" \|\| path === "\/events" \|\| path === "\/hosts"/u);
  assert.match(cache, /\^\\\/event\\\//u);
  assert.match(cache, /headers\.delete\("set-cookie"\)/u);
  assert.match(worker, /ctx\.waitUntil\(edgeCache\.put\(cacheKey, secured\.clone\(\)\)\)/u);
  assert.match(worker, /publicPageCacheKey\(request, url, env\.CF_VERSION_METADATA\?\.id \?\? env\.RELEASE_SHA\)/u);
  assert.match(cache, /x-becore-edge-cache/u);
  assert.doesNotMatch(cache, /eligible[^;]+(?:checkout|payment|tickets|my-nights|room)/su);
});

test("homepage footer stays useful without duplicating the customer dock", async () => {
  const [home, css] = await Promise.all([readFile(homeUrl, "utf8"), readFile(cssUrl, "utf8")]);
  assert.equal(home.match(/<BoxOfficeFooter home \/>/gu)?.length, 1);
  const footer = await readFile(new URL("../app/box-office-footer.tsx", import.meta.url), "utf8");
  assert.match(footer, /href="\/staff">Event staff/u);
  assert.match(footer, /href="\/organizer\/submit">Organisers/u);
  assert.match(footer, /href="\/about">About us/u);
  assert.match(footer, /href="\/help">Help/u);
  assert.doesNotMatch(footer, /compact-footer[\s\S]*href="\/events">The Drop/u);
  assert.doesNotMatch(footer, /compact-footer[\s\S]*href="\/my-nights">My Nights/u);
  assert.match(css, /\.night-footer > p\s*\{[^}]*color:\s*#898a83/su);
});

test("Flashes stay camera-first with shared compact markers and private viewing sessions", async () => {
  const [panel, room, camera, viewer] = await Promise.all([
    readFile(new URL("../app/room/[slug]/flashes-panel.tsx", import.meta.url), "utf8"),
    readFile(roomUrl, "utf8"),
    readFile(new URL("../app/room/[slug]/flash-camera.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/room/[slug]/flash-viewer.tsx", import.meta.url), "utf8"),
  ]);
  const css = await readFile(cssUrl, "utf8");
  assert.doesNotMatch(css, /\.room-composer > form > span\s*\{\s*display:\s*none/su);
  assert.match(camera, /navigator\.mediaDevices\.getUserMedia/u);
  assert.match(camera, /canvas\.toBlob/u);
  assert.doesNotMatch(camera, /type="file"/u);
  assert.match(panel, /<FlashMarker/u);
  assert.match(room, /<FlashMarker/u);
  assert.match(panel, /Delete this Flash for good\?/u);
  assert.doesNotMatch(panel, /window\.confirm|className="flash-card/u);
  assert.match(viewer, /method: "POST"/u);
  assert.match(viewer, /method: "PATCH"/u);
  assert.match(viewer, /URL\.revokeObjectURL/u);
  assert.match(viewer, /visibilitychange/u);
});

test("semantic states and route-matched skeletons stay accessible", async () => {
  const [css, skeleton, eventsLoading, roomLoading, wallet] = await Promise.all([
    readFile(cssUrl, "utf8"),
    readFile(new URL("../app/loading-skeleton.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/events/loading.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/room/[slug]/loading.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/tickets/ticket-wallet.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(css, /--status-success:/u);
  assert.match(css, /--status-warning:/u);
  assert.match(css, /--status-danger:/u);
  assert.match(css, /--status-info:/u);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[^{]*\{[^}]*skeleton/su);
  assert.match(skeleton, /aria-busy="true"/u);
  assert.match(skeleton, /className="sr-only"/u);
  assert.match(eventsLoading, /LoadingSkeleton/u);
  assert.match(roomLoading, /kind="room"/u);
  assert.match(wallet, /kind="wallet" label="Preparing your entry passes"/u);
});

test("public typography keeps compact copy readable without shrinking header labels", async () => {
  const [css, about, events, hosts, host, privacy, nights, submission] = await Promise.all([
    readFile(new URL("../app/access-polish.css", import.meta.url), "utf8"),
    readFile(new URL("../app/about/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/events/events-screen.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/hosts/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/hosts/[slug]/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/account/privacy/privacy-settings.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/my-nights/my-nights-client.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/organizer/submit/page.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(css, /font-size:\s*12px\s*!important/u);
  assert.match(css, /\.submission-intro h1\s*\{[^}]*font-size:\s*clamp\(48px,\s*5\.5vw,\s*76px\)/su);
  assert.match(css, /\.submission-page\s*\{[^}]*--signal:\s*#bd3f11/su);
  assert.match(css, /\.directory-header__back-label\s*\{[^}]*display:\s*none/su);
  for (const source of [about, privacy, nights]) {
    assert.match(source, /className="(?:directory-header__back-label|account-header-label)"/u);
    if (!source.includes('className="account-header-label"')) assert.match(source, /aria-label="Back to /u);
  }
  for (const source of [events, hosts, host]) assert.match(source, /<BoxOfficeHeader \/>/u);
  assert.match(host, /href="\/hosts"[^>]*>Back to Hosts/u);
  assert.match(submission, /<PublicNavigation \/>/u);
});

test("organiser analytics has a dedicated compact responsive workspace", async () => {
  const [page, client, api, roles, css, wrangler, migration] = await Promise.all([
    readFile(new URL("../app/organizer/analytics/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/organizer/analytics/organizer-analytics.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/api/organizer/analytics/route.ts", import.meta.url), "utf8"),
    readFile(new URL("../lib/staff-roles.ts", import.meta.url), "utf8"),
    readFile(cssUrl, "utf8"),
    readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8"),
    readFile(new URL("../drizzle/0023_organizer_analytics_hardening.sql", import.meta.url), "utf8"),
  ]);
  assert.match(page, /requireAdminSession\(returnTo, "organizer\.workspace"\)/u);
  assert.match(client, /Last 7 days/u);
  assert.match(client, /Last 30 days/u);
  assert.match(client, /Last 90 days/u);
  assert.match(client, /Export CSV/u);
  assert.match(client, /From browsing to booking/u);
  assert.match(client, /Ticket sales/u);
  assert.match(client, /Promoter performance/u);
  assert.match(client, /Paid check-ins · Accra time/u);
  assert.match(api, /This Night is not assigned to your organiser account/u);
  assert.match(api, /no-store, private/u);
  assert.match(api, /COUNT\(DISTINCT lower\(customer_email\)\)/u);
  assert.match(api, /ANALYTICS_RATE_LIMITER/u);
  assert.match(api, /organizer\.analytics_exported/u);
  assert.match(api, /\^\\s\*\[=\+\\-@\]/u);
  assert.match(api, /GROUP BY day ORDER BY day LIMIT 400/u);
  assert.match(wrangler, /"name": "ANALYTICS_RATE_LIMITER"/u);
  assert.match(migration, /orders_analytics_event_status_date_idx/u);
  assert.match(migration, /tickets_analytics_event_status_checkin_idx/u);
  assert.match(roles, /path === "\/organizer\/analytics"/u);
  assert.match(css, /\.analytics-controls \{[^}]*grid-template-columns:/su);
  assert.match(css, /@media \(max-width: 700px\)[\s\S]*\.analytics-layout \{[^}]*grid-template-columns: 1fr/su);
  assert.match(css, /\.analytics-table \{[^}]*overflow-x: auto/su);
});

test("fee timestamps and labelled order actions retain room for their full contents", async () => {
  const css = await readFile(cssUrl, "utf8");
  assert.match(css, /\.settings-card > label\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) minmax\(0, 280px\)/u);
  const actions = css.match(/\.order-actions button\s*\{([^}]+)\}/u)?.[1] ?? "";
  assert.match(actions, /width:\s*auto/u);
  assert.match(actions, /height:\s*auto/u);
  assert.match(actions, /flex-shrink:\s*0/u);
  assert.match(actions, /white-space:\s*nowrap/u);
  assert.doesNotMatch(actions, /(?:^|;)\s*(?:width|height):\s*32px/u);
});


test("booking forms replace event marketing with one optional platform announcement choice", async () => {
  const [registration, checkout] = await Promise.all([
    "../app/registration-form.tsx", "../app/checkout/[slug]/checkout-form.tsx",
  ].map(path => readFile(new URL(path, import.meta.url), "utf8")));
  for (const form of [registration, checkout]) {
    assert.equal(form.match(/Keep me posted on new nights from BeCore Tickets\./gu)?.length, 1);
    assert.equal(form.match(/type="checkbox"/gu)?.length, 2, "one optional email checkbox plus required terms");
    assert.doesNotMatch(form, /Receive notifications for this event and host/iu);
  }
  assert.match(registration, /announcementsOptIn: mode === 'interest' && form\.get\('announcementsOptIn'\) === 'on'/u);
  assert.match(registration, /platformAnnouncementsOptIn: mode === 'rsvp' && form\.get\('platformAnnouncementsOptIn'\) === 'on'/u);
  assert.match(registration, /Email me updates from this event and host\./u);
  assert.doesNotMatch(registration, /defaultChecked|checked=\{true\}/u);
  assert.match(checkout, /\[platformAnnouncementsOptIn, setPlatformAnnouncementsOptIn\] = useState\(false\)/u);
  assert.doesNotMatch(checkout, /acceptedPolicies, announcementsOptIn/u);
});


test("compact booking consent rows preserve alignment and unobstructed evidence", async () => {
  const [css, checkout, registration, capture] = await Promise.all([
    "../app/booking-consent.css", "../app/checkout/[slug]/checkout-form.tsx", "../app/registration-form.tsx", "./e2e/booking-consent.ts",
  ].map(path => readFile(new URL(path, import.meta.url), "utf8")));
  assert.match(checkout, /className="checkout-consents" role="group" aria-label="Email updates and terms"/u);
  assert.match(registration, /className="registration-confirmation"/u);
  assert.match(css, /margin:\s*14px 0 0;/u);
  assert.match(css, /min-height:\s*44px/u);
  assert.match(css, /gap:\s*8px/u);
  assert.match(css, /font-size:\s*13px/u);
  assert.match(css, /width:\s*20px/u);
  assert.match(css, /height:\s*20px/u);
  assert.match(css, /@media \(max-width: 640px\)/u);
  assert.doesNotMatch(css, /box-shadow|text-shadow|filter:|display:\s*none/u);
  assert.match(capture, /scrollIntoView/u);
  assert.match(capture, /overlapsDock/u);
  assert.match(capture, /elementFromPoint/u);
  assert.doesNotMatch(capture, /addStyleTag|style\.(?:display|visibility)\s*=/u);
});

test("checkout quantity uses labelled quantity controls within existing inventory limits", async () => {
  const [checkout, css] = await Promise.all([
    readFile(new URL('../app/checkout/[slug]/checkout-form.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../app/checkout/[slug]/checkout-panels.css', import.meta.url), 'utf8'),
  ]);
  const group = checkout.match(/<div className="checkout-tier-quantity"[^>]*>[\s\S]*?<\/div>/u)?.[0];
  assert.ok(group);
  assert.match(group, /role="group" aria-label=\{`\$\{tier\.name\} quantity`\}/u);
  assert.match(group, /Remove one[^\n]*disabled=\{!ready \|\| units === 0\}/u);
  assert.match(group, /Add one[^\n]*disabled=\{!ready \|\| units >= tier\.maxUnitsPerOrder\}/u);
  assert.match(group, /<output[^>]*>\{units\}<\/output>/u);
  const projection = await readFile(new URL('../lib/customer-screen.ts', import.meta.url), 'utf8');
  assert.match(projection, /Math\.min\(tier\.maxUnitsPerOrder, Math\.floor\(tier\.remainingAdmissions \/ tier\.admissionsPerUnit\)\)/u);
  assert.doesNotMatch(checkout, /remainingAdmissions|capacityAdmissions|scarcityLabel/u);
  assert.match(checkout, /tier\.status !== "available" \|\| units < 0 \|\| units > tier\.maxUnitsPerOrder/u);
  assert.match(css, /\.checkout-tier-quantity button \{[^}]*min-height:\s*44px/u);
});

test("mobile checkout header hides optional reassurance without suppressing the logo or back link", async () => {
  const [checkout, css] = await Promise.all([
    readFile(new URL('../app/checkout/[slug]/checkout-form.tsx', import.meta.url), 'utf8'),
    readFile(cssUrl, 'utf8'),
  ]);
  assert.match(checkout, /className="checkout-back" aria-label="Back to event"/u);
  assert.match(css, /\.checkout-header > span, \.checkout-back__detail \{ display: none; \}/u);
  assert.match(css, /\.checkout-header > a:first-child \{[^}]*min-width: 44px; min-height: 44px;/u);
  assert.doesNotMatch(css, /\.checkout-header > span \{ font-size: 0;/u);
  assert.doesNotMatch(css, /\.checkout-header \.brand-mark span:last-child \{ display: none;/u);
});


test("checkout keeps semantic section headings without decorative step numbers", async () => {
  const checkout = await readFile(new URL('../app/checkout/[slug]/checkout-form.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(checkout, /<span>[123]<\/span><div><small>/u);
  assert.match(checkout, /<ol className="checkout-progress" aria-label="Checkout progress">/u);
  assert.match(checkout, /<li aria-current=\{paymentStep \? "step" : undefined\}>Checkout/u);
  assert.match(checkout, /<h1[^>]*>\{choosingTickets \? selectionHeading : "Checkout"\}/u);
  assert.match(checkout, /className="checkout-event-name">[\s\S]*?<strong>\{event.title\}<\/strong>/u);
  assert.match(checkout, /<h2 id="checkout-admissions">Admission<\/h2>/u);
  assert.match(checkout, /<h2 id="delivery-title">Contact details<\/h2>/u);
  assert.match(checkout, /<h2 id="payment-title">Payment method<\/h2>/u);
  assert.match(checkout, /event.isTestEvent \? <div className="preview-checkout-note"/u);
});


test("Host announcements share the conversation bubbles without changing authority or actions", async () => {
  const room = await readFile(new URL("../app/room/[slug]/room-client.tsx", import.meta.url), "utf8");
  const features = await readFile(new URL("../app/room-features.css", import.meta.url), "utf8");
  assert.doesNotMatch(room, /className="room-host-update"/u);
  assert.match(room, /const host = announcement \|\| message\.role === "organizer"/u);
  assert.match(room, /const name = announcement \? "Host"/u);
  assert.match(room, /className="room-host-badge" role="img" aria-label="Event host"/u);
  assert.match(room, /className="room-vip-badge" role="img" aria-label="VIP ticket holder"/u);
  assert.match(room, /data-announcement=\{host \? message\.id : undefined\}/u);
  assert.match(room, /announcement \? <div className="room-bubble">/u);
  assert.match(room, /if \(target instanceof HTMLDetailsElement\) target\.open = true/u);
  assert.doesNotMatch(features, /\.room-host-update/u);
  assert.match(features, /\.room-host-badge \{[^}]*flex: 0 0 auto[^}]*border: 1px solid/su);
});

test("workspace metric tiles share equal content-sized rows without clipping labels", async () => {
  const css = await readFile(new URL('../app/operations-design.css', import.meta.url), 'utf8');
  const journey = css.match(/\.operations-journey > div \{([^}]+)\}/u)?.[1] ?? '';
  assert.match(journey, /grid-template-columns:repeat\(5,minmax\(0,1fr\)\)/u);
  assert.match(journey, /grid-auto-rows:1fr/u);
  assert.match(journey, /align-items:stretch/u);
  for (const selector of ['.operations-metrics,.organizer-metrics', '.registration-live__counts']) {
    const rule = css.slice(css.indexOf(`${selector} {`)).split('}')[0];
    assert.match(rule, /grid-auto-rows:1fr/u);
    assert.match(rule, /align-items:stretch/u);
  }
  const tile = css.match(/\.operations-journey > div > span \{([^}]+)\}/u)?.[1] ?? '';
  assert.match(tile, /min-width:0/u);
  assert.match(tile, /overflow-wrap:anywhere/u);
  assert.doesNotMatch(tile, /(?:height:|overflow:hidden|line-clamp|text-overflow)/u);
  assert.match(css, /@media\(max-width:600px\)[^\n]*\.operations-journey > div \{[^}]*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/u);
});
