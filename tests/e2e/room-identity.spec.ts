import AxeBuilder from "@axe-core/playwright";
import { expect, test, currentListing } from "./catalogue";

// The signed-in Room fixture never contacts live attendee APIs or a live socket.
test.use({ serviceWorkers: "block" });

test('an announcement link reveals the host bubble above later chat messages', async ({page,eventSlug}) => {
  const room={eventSlug,eventTitle:'Garden Party',readOnlyAt:new Date(Date.now()+86400000).toISOString(),readOnly:false};
  const base={roomBadge:null,parentId:null,pinned:false,deletedAt:null,reactions:[],createdAt:new Date().toISOString()};
  await page.route('**/api/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path.endsWith('/access'))return route.fulfill({json:{allowed:true,attendee:{id:'fixture-self'},room}});
    if(path.endsWith('/flashes'))return route.fulfill({json:{flashes:[]}});
    if(path.includes('/notifications/preferences/'))return route.fulfill({json:{hostUpdates:true,roomMessages:true}});
    return route.fulfill({status:401,json:{error:'Isolated fixture'}});
  });
  await page.routeWebSocket(/\/api\/room\/socket/u,socket=>{
    expect(new URL(socket.url()).searchParams.get('announcement')).toBe('old-host');
    socket.send(JSON.stringify({type:'snapshot',room,online:1,messages:[
      {...base,id:'old-host',sequence:1,attendeeId:'host',displayName:'The Host',role:'organizer',kind:'announcement',content:'Use the garden entrance.'},
      ...Array.from({length:60},(_,index)=>({...base,id:`chat-${index}`,sequence:index+2,attendeeId:'guest',displayName:'Guest',role:'attendee',kind:'message',content:`Later conversation ${index}`})),
    ]}));
  });
  await page.goto(`/room/${eventSlug}?from=notification&announcement=old-host`);
  const announcement=page.locator('[data-announcement="old-host"]');
  await expect(announcement).toHaveClass(/room-message--host/u);
  await expect(announcement.locator('.room-host-badge')).toHaveAccessibleName('Event host');
  await expect(announcement.locator('p')).toBeInViewport();
  await expect(page.locator('.room-stream')).toHaveJSProperty('scrollTop',0);
});

// Each route gets the normal timeout: a slow response must identify its page,
// rather than consume the time left after eight unrelated navigations.
for (const route of ["/", "/events", "/hosts", "/organizer/submit", "/checkout/$published", "/help", "/terms", "/admin/login", "/admin/recover"]) {
  test(`the rendered identity stays legible on ${route}`, async ({ page, catalogue, eventSlug }, testInfo) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const selected = process.env.E2E_BASE_URL && route.includes("$published") ? currentListing(catalogue).slug : eventSlug;
    const path = route.replace("$published", selected);
    await page.goto(path, { waitUntil: "domcontentloaded" });
    if (path === "/checkout/shuko-clubhouse" && new URL(page.url()).pathname === "/event/shuko-clubhouse") {
      const wordmark = page.getByRole("banner").getByRole("link", { name: "BeCore Tickets", exact: true });
      await expect(wordmark).toBeVisible();
      await expect(wordmark).toHaveAttribute("href", "/");
    } else {
      const logo = page.locator(".brand-logo").first();
      await expect(logo).toBeVisible();
      await expect(logo).toHaveAccessibleName("BeCore Tickets");
      await expect(logo.locator("b")).toBeVisible();
      await expect.poll(() => logo.locator("img").evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
      // Hydration can replace an already-visible node between image readiness
      // and measurement. Re-resolve its box without relaxing the size contract.
      await expect.poll(async () => (await logo.boundingBox({ timeout: 1000 }))?.height ?? 0, {
        timeout: 5000, intervals: [50, 100, 250], message: 'The rendered logo remains at least 38px tall',
      }).toBeGreaterThanOrEqual(38);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    if (path === "/") {
      const footer = page.locator(".compact-footer");
      await footer.scrollIntoViewIfNeeded();
      await footer.screenshot({ path: testInfo.outputPath("homepage-footer.png") });
    }
    if (["/help", "/terms", "/admin/login", "/admin/recover"].includes(path)) {
      await page.screenshot({ path: testInfo.outputPath(`brand-${path.replaceAll("/", "-")}.png`), fullPage: true });
    }
  });
}

for (const route of ['/help', '/terms', '/privacy']) {
  test(`support email stays intact through hydration on ${route}`, async ({ page }) => {
    const hydrationErrors: string[] = [];
    page.on('pageerror', error => {
      if (/hydration|Minified React error #(418|423|425)/iu.test(error.message)) hydrationErrors.push(error.message);
    });
    page.on('console', message => {
      if (message.type() === 'error' && /hydration|Minified React error #(418|423|425)/iu.test(message.text())) hydrationErrors.push(message.text());
    });
    const response = await page.goto(route, { waitUntil: 'domcontentloaded' });
    expect(response?.status()).toBe(200);
    const html = await response!.text();
    const address = route === '/privacy' ? 'contact@becoreops.com' : 'tickets@becoreops.com';
    expect(html).toContain(`<a href="mailto:${address}">${address}</a>`);
    if (route === '/help' || route === '/privacy') expect(html).toMatch(/<span>(?:<!--email_off-->)?tickets@becoreops\.com(?:<!--\/email_off-->)?<\/span>/u);
    expect(html).not.toMatch(/__cf_email__|data-cfemail|\/cdn-cgi\/l\/email-protection/u);
    await expect(page.getByRole('button', { name: 'Open navigation', exact: true })).toBeEnabled();
    if (route === '/help') {
      await page.getByRole('searchbox', { name: 'Search BeCore Help' }).fill('No access link');
      await expect(page.locator('#recover-access')).toBeVisible();
      await expect(page.locator('#recover-access')).toHaveJSProperty('open', true);
    } else {
      await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
      await expect(page.getByRole('navigation', { name: 'Main navigation', exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('button', { name: 'Open navigation', exact: true })).toBeFocused();
    }
    await expect(page.locator('.__cf_email__, [data-cfemail], a[href*="/cdn-cgi/l/email-protection"]')).toHaveCount(0);
    await expect(page.getByRole('link', { name: address, exact: true })).toHaveAttribute('href', `mailto:${address}`);
    if (route === '/privacy') await expect(page.locator('section').filter({ has: page.getByRole('heading', { name: 'The Yorke Way early access', exact: true }) })).toContainText('Contact tickets@becoreops.com if you need help');
    expect(hydrationErrors).toEqual([]);
  });
}

test("Hosts connect to the guest journey", async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const kit = page.getByRole("region", { name: "Good to go." });
  await kit.scrollIntoViewIfNeeded();
  await expect(kit.getByText("Your tickets", { exact: true })).toBeVisible();
  await expect(kit.getByText("The Room", { exact: true })).toBeVisible();
  await expect(kit.getByText("Host updates", { exact: true })).toBeVisible();
  const desktopHosts = page.locator(".night-desktop-links").getByRole("link", { name: "Hosts", exact: true });
  if (await desktopHosts.isVisible()) {
    await expect(desktopHosts).toHaveAttribute("href", "/hosts");
  } else {
    await page.getByRole("button", { name: "Open navigation", exact: true }).click();
    await expect(page.getByRole("link", { name: "Discover hosts", exact: true })).toHaveAttribute("href", "/hosts");
    await page.keyboard.press("Escape");
  }
  await kit.screenshot({ path: testInfo.outputPath("homepage-guest-kit.png") });

});

test("the Room keeps reactions on their messages and matches the homepage conversation", async ({ page, eventSlug }, testInfo) => {
  // This journey blocks service workers. Use a known permission state so the
  // help disclosure does not depend on a worker-ready timeout or window focus.
  await page.addInitScript(() => {
    Object.defineProperty(window, 'Notification', { configurable: true, value: { permission: 'denied' } });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const preview = page.locator(".room-product-phone").first();
  // The homepage defers offscreen sections with content-visibility. Measure the
  // actual phone only after scrolling it into the rendered viewport.
  await preview.scrollIntoViewIfNeeded();
  await expect(preview.locator(".chat-compose-field")).toBeVisible();
  const previewMaterial = await preview.locator(".chat-compose-field").evaluate((element) => getComputedStyle(element).backgroundColor);
  const previewBubble = await preview.locator(".scene-message__bubble").first().evaluate((element) => getComputedStyle(element).backgroundColor);
  const phoneFit = await preview.evaluate((phone) => {
    const screen = phone.querySelector(".room-product-phone__screen")!.getBoundingClientRect();
    const composer = phone.querySelector(".chat-compose-field")!.getBoundingClientRect();
    return { left: composer.left - screen.left, right: screen.right - composer.right, bottom: screen.bottom - composer.bottom };
  });
  expect(phoneFit.left).toBeGreaterThan(0);
  expect(phoneFit.right).toBeGreaterThan(0);
  expect(phoneFit.bottom).toBeGreaterThanOrEqual(0);
  expect(phoneFit.bottom).toBeLessThan(10);
  await preview.screenshot({ path: testInfo.outputPath("homepage-room-phone.png") });
  const room = { eventSlug: `${eventSlug}`, eventTitle: "After Dark: Osu", readOnlyAt: new Date(Date.now() + 86_400_000).toISOString(), readOnly: false };
  const base = { sequence: 1, roomBadge: null, kind: "message", parentId: null, pinned: false, deletedAt: null, reactions: [], createdAt: new Date().toISOString() };
  const messages = [
    { ...base, id: "host-update", attendeeId: "fixture-host", displayName: "The Host", role: "organizer", kind: "announcement", pinned: true, content: "Gate 2 tonight. Have your ticket ready and we’ll see you inside." },
    { ...base, id: "hello", sequence: 2, attendeeId: "fixture-kofi", displayName: "Kofi", role: "attendee", content: "Front left. You know the drill." },
  ];
  let roomMessages=true,hostUpdates=true;
  const sent: Record<string, unknown>[] = [];
  let reactionActive = false;
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/access")) return route.fulfill({ json: { allowed: true, attendee: { id: "fixture-self" }, room } });
    if (path.endsWith("/flashes")) return route.fulfill({ json: { flashes: [] } });
    if (path.includes("/notifications/preferences/")) {
      if(route.request().method()==='PATCH') {const body=route.request().postDataJSON();if(typeof body.roomMessages==='boolean')roomMessages=body.roomMessages;if(typeof body.hostUpdates==='boolean')hostUpdates=body.hostUpdates;}
      return route.fulfill({json:{roomMessages,hostUpdates}});
    }
    if (path.endsWith("/notifications/subscription")) return route.fulfill({ json: { available: false } });
    return route.fulfill({ status: 401, json: { error: "Isolated Room fixture" } });
  });
  await page.routeWebSocket(/\/api\/room\/socket/u, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", messages, room, online: 3 }));
    socket.onMessage((raw) => {
      const payload = JSON.parse(String(raw));
      sent.push(payload);
      if (payload.type === "message") socket.send(JSON.stringify({ type: "message", message: { ...base, id: "reply", sequence: 3, attendeeId: "fixture-self", displayName: "You", role: "attendee", content: payload.content, parentId: payload.parentId } }));
      if (payload.type === "reaction") {
        reactionActive = !reactionActive;
        socket.send(JSON.stringify({ type: "reaction", messageId: payload.messageId, emoji: payload.emoji, count: reactionActive ? 1 : 0, attendeeId: "fixture-self", active: reactionActive }));
      }
    });
  });
  await page.goto(`/room/${eventSlug}`);
  const setting = page.locator(".room-page");
  await expect(setting).toBeVisible();
  await expect(page.getByRole("button", { name: "Share a Flash", exact: true })).toBeVisible();
  await expect(setting).toHaveCSS("background-color", "rgb(17, 16, 25)");
  await expect(setting).toHaveCSS("background-image", "none");
  await expect(setting.locator(".night-stub img")).toBeVisible();
  await expect(setting.locator(".night-status [data-live=true]")).toHaveText("Live");
  await expect(page.locator(".room-pinned")).toContainText("Gate 2 tonight");
  await page.locator(".room-pinned summary").click();
  await expect(page.locator(".room-pinned > p")).toBeVisible();
  await page.locator(".room-pinned summary").click();

  const kofi = page.locator(".room-message").filter({ hasText: "Front left. You know the drill." }).first();
  const trigger = kofi.getByRole("button", { name: "Actions for Kofi's message" });
  await trigger.click();
  const actions = page.getByRole("toolbar", { name: "Actions for Kofi's message" });
  await expect(actions).toBeVisible();
  await expect(actions).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(actions).toHaveCSS("border-top-width", "1px");
  expect((await actions.boundingBox())!.height).toBeLessThanOrEqual(48);
  await actions.getByRole("button", { name: "Choose a reaction" }).click();
  await expect(actions.getByRole("button", { name: "React 🔥", exact: true })).toHaveCSS("font-size", "24px");
  expect(await page.locator("dialog[open]").count()).toBe(0);
  const anchored = await actions.evaluate((tray) => {
    const shelf = tray.getBoundingClientRect();
    const bubble = tray.closest(".chat-message-anchor")!.getBoundingClientRect();
    return { left: shelf.left, right: shelf.right, top: shelf.top, bottom: shelf.bottom, width: innerWidth, height: innerHeight, gap: Math.min(Math.abs(shelf.bottom - bubble.top), Math.abs(shelf.top - bubble.bottom)) };
  });
  expect(anchored.left).toBeGreaterThanOrEqual(0);
  expect(anchored.right).toBeLessThanOrEqual(anchored.width);
  expect(anchored.top).toBeGreaterThanOrEqual(0);
  expect(anchored.bottom).toBeLessThanOrEqual(anchored.height);
  expect(anchored.gap).toBeLessThanOrEqual(12);
  await actions.getByRole("button", { name: "React 🔥", exact: true }).click();
  await expect(actions).not.toBeVisible();
  const reaction = kofi.getByRole("button", { name: "🔥, 1 reactions" });
  await expect(reaction).toHaveAttribute("aria-pressed", "true");
  expect(sent).toContainEqual({ type: "reaction", messageId: "hello", emoji: "🔥" });
  await expect(reaction.locator(".chat-reaction")).toBeVisible();
  await reaction.click();
  await expect(reaction).toHaveCount(0);

  // Opening a quote or the floating picker never sends anything.
  const beforeGesture = sent.length;
  const swipe = async (bubble: ReturnType<typeof page.locator>, x: number, y = 100, end = "pointerup") => {
    const point = { pointerType: "touch", isPrimary: true, pointerId: 7, clientX: 140, clientY: 100 };
    await bubble.dispatchEvent("pointerdown", point);
    await bubble.dispatchEvent("pointermove", { ...point, clientX: x, clientY: y });
    await bubble.dispatchEvent(end, { ...point, clientX: x, clientY: y });
  };
  const incoming = kofi.locator(".room-bubble");
  const quote = page.locator(".chat-compose-reply");
  await swipe(incoming, 163);
  await swipe(incoming, 210, 175);
  await swipe(incoming, 210, 100, "pointercancel");
  await expect(quote).toHaveCount(0);
  await swipe(incoming, 210);
  await expect(quote).toContainText("Front left");
  await page.getByRole("button", { name: "Cancel reply" }).click();
  // Long press opens only the individual emoji choices.
  await kofi.locator(".room-bubble").dispatchEvent("pointerdown", { pointerType: "touch", isPrimary: true, clientX: 100, clientY: 100 });
  await expect(actions).toBeVisible();
  await kofi.locator(".room-bubble").dispatchEvent("pointerup", { pointerType: "touch", isPrimary: true });
  await expect(actions).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(actions.getByRole("button", { name: "React 🔥" })).toBeVisible();
  expect(sent).toHaveLength(beforeGesture);
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.click();
  const activeAccessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(activeAccessibility.violations).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("room-reaction-tray.png") });
  await actions.getByRole("button", { name: "Reply", exact: true }).click();
  const composer = page.getByRole("textbox", { name: "Message The Room" });
  await expect(composer).toBeFocused();
  await expect(page.locator(".chat-compose-reply")).toContainText("Front left. You know the drill.");
  await expect(page.locator(".chat-compose-field")).toHaveCSS("background-color", previewMaterial);
  await expect(kofi.locator(".room-bubble")).toHaveCSS("background-color", previewBubble);
  await composer.fill("On my way. Save me a spot.");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.locator(".room-message.own .room-bubble")).toContainText("Save me a spot.");
  expect(sent).toContainEqual({ type: "message", content: "On my way. Save me a spot.", parentId: "hello" });
  await expect(composer).toHaveValue("");
  await swipe(page.locator(".room-message.own .room-bubble"), 74);
  await expect(quote).toContainText("Save me a spot");
  await page.getByRole("button", { name: "Cancel reply" }).click();

  const layout = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    composerBottom: document.querySelector(".room-composer")!.getBoundingClientRect().bottom,
    streamHeight: document.querySelector(".room-stream")!.getBoundingClientRect().height,
    height: window.innerHeight,
  }));
  expect(layout.overflow).toBeLessThanOrEqual(1);
  expect(layout.composerBottom).toBeLessThanOrEqual(layout.height + 1);
  expect(layout.streamHeight).toBeGreaterThan(150);
  const accessibility = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  expect(accessibility.violations).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("room-conversation.png") });

  const notifications = page.getByRole("button", { name: "Room notification settings" });
  await notifications.click();
  await expect(page.getByRole("dialog", { name: "Room notifications" })).toBeVisible();
  await expect(page.getByRole("switch", { name: "Room messages", exact: true })).toBeEnabled();
  const settings = page.getByRole("dialog", { name: "Room notifications" });
  const settingsBounds = await settings.locator(".notification-panel").boundingBox();
  if (await page.evaluate(() => innerWidth < 900)) {
    const header = (await page.locator(".night-door").boundingBox())!;
    expect(settingsBounds!.y).toBeGreaterThanOrEqual(header.y + header.height);
  }
  expect(settingsBounds!.height).toBeLessThan(340);
  expect(settingsBounds!.width).toBeLessThanOrEqual(410);
  expect((await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze()).violations).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("room-notification-settings.png") });
  await page.keyboard.press("Escape");
  await expect(notifications).toBeFocused();
  const eventAlerts = page.getByRole('complementary',{name:'Event notifications'});
  const alertHelp = eventAlerts.locator('summary');
  await expect(alertHelp).toBeVisible();
  expect((await eventAlerts.boundingBox())!.height).toBeLessThanOrEqual(60);
  await expect(eventAlerts.locator('.confirmation-notifications p').first()).not.toBeVisible();
  await alertHelp.click();
  await expect(eventAlerts.locator('.confirmation-notifications p').first()).toBeVisible();
  expect((await new AxeBuilder({page}).include('.event-alert-nudge').analyze()).violations).toEqual([]);
  await page.screenshot({path:testInfo.outputPath('room-enable-alerts.png')});
  await alertHelp.click();
  await notifications.click();
  await page.getByRole('switch',{name:'Room messages',exact:true}).click();
  await expect(page.getByRole('switch',{name:'Room messages',exact:true})).toHaveAttribute('aria-checked','false');
  await expect(page.getByRole('switch',{name:'Host announcements',exact:true})).toHaveAttribute('aria-checked','true');
  expect(roomMessages).toBe(false);expect(hostUpdates).toBe(true);
});
