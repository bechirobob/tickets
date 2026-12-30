import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { POST as initializePayment } from "../app/api/payments/initialize/route";
import { refreshExpiredPreviewEvents } from "../lib/preview-events";
import { GET as bookingFeeQuote } from "../app/api/config/booking-fee/route";
import { findCuratedEvent, findPublicRoomEvent, getPublicEvents } from "../app/events";
import { discoveryFaceMinor, discoveryOffer } from "../lib/event-pricing";

const eventSlug = "inventory-payment-test";

function paymentRequest(slug: string, ticketTierId: string, quantity = 1, network = "mtn", paymentMethod: "mobile_money" | "card" = "mobile_money") {
  return new Request("https://tickets.becoreops.com/api/payments/initialize", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://tickets.becoreops.com" },
    body: JSON.stringify({ eventSlug: slug, ticketTierId, quantity, email: "buyer@example.com", phone: "233000000000", fullName: "Ticket Buyer", paymentMethod, network: paymentMethod === "mobile_money" ? network : undefined, acceptedPolicies: true }),
  });
}

beforeAll(async () => {
  await refreshExpiredPreviewEvents(env.DB);
  const now = new Date().toISOString();
  const startsAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
  const endsAt = new Date(new Date(startsAt).getTime() + 6 * 60 * 60 * 1000).toISOString();
  await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO curated_event_records (
        id, submission_id, slug, title, venue, venue_map_url, area, starts_at, ends_at,
        vibe, price_from_minor, capacity, sales_open_at, sales_close_at,
        age_restriction, lineup, event_state, image_url, curation_note, status,
        published_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'on_sale', ?, ?, 'published', ?, ?, ?)
    `).bind("payment-event", "payment-submission", eventSlug, "Inventory Payment Test", "Test Venue", "https://maps.google.com/?q=Test+Venue", "Accra", startsAt, endsAt, "Late night", 12_000, 200, now, startsAt, "18+", "Test DJ", "https://example.com/test.jpg", "A real database event used to verify payment selection behavior.", now, now, now),
    ...[
      ["general", "General admission", 12_000, 1, 100, 10],
      ["vip", "VIP", 25_000, 1, 50, 10],
      ["table-for-5", "Table for 5", 180_000, 5, 50, 2],
      ["last-two", "Last two", 12_000, 1, 2, 1],
    ].map(([code, name, price, admissions, capacity, limit], index) => env.DB.prepare(`
      INSERT INTO event_ticket_tiers (
        id, event_slug, code, name, description, price_minor, admissions_per_unit,
        capacity_admissions, max_units_per_order, status, sales_open_at, sales_close_at,
        sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'Test tier', ?, ?, ?, ?, 'available', ?, ?, ?, ?, ?)
    `).bind(`payment-tier-${code}`, eventSlug, code, name, price, admissions, capacity, limit, now, startsAt, index, now, now)),
  ]);
});

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as { reference?: string };
    if (String(url) === "https://api.resend.com/emails") return Response.json({ id: crypto.randomUUID() });
    if (String(url).endsWith("/transaction/initialize")) {
      return Response.json({ status: true, message: "Authorization URL created", data: { reference: body.reference, authorization_url: "https://checkout.paystack.com/test-session" } });
    }
    return Response.json({ status: true, message: "Charge attempted", data: { reference: body.reference, status: "pay_offline", display_text: "Approve the prompt on your phone" } });
  }));
});

afterEach(() => vi.unstubAllGlobals());

describe("payment ticket validation", () => {
  it("blocks switching the Shuko checkout to Seev or crypto before creating an order", async () => {
    for (const input of [{paymentProvider:"seevplus",paymentMethod:"mobile_money"},{paymentProvider:"paystack",paymentMethod:"crypto"}]) {
      const request = new Request("https://tickets.becoreops.com/api/payments/initialize", {
        method:"POST",
        headers:{"content-type":"application/json",origin:"https://tickets.becoreops.com"},
        body:JSON.stringify({eventSlug:"shuko-clubhouse",acceptedPolicies:true,...input}),
      });
      const reply = await initializePayment(request);
      expect(reply.status).toBe(400);
      expect(await reply.json()).toMatchObject({error:"Choose Paystack MoMo or card for Shuko Clubhouse."});
    }
    expect(await env.DB.prepare("SELECT 1 FROM orders WHERE event_slug='shuko-clubhouse'").first()).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("accepts Paystack MoMo and card for a confirmed Shuko start with no public end", async () => {
    const slug = "shuko-clubhouse";
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO curated_event_records
        (id,submission_id,slug,title,venue,venue_map_url,area,starts_at,ends_at,vibe,price_from_minor,capacity,sales_open_at,sales_close_at,age_restriction,lineup,event_state,image_url,curation_note,status,published_at,created_at,updated_at,schedule_status)
        SELECT 'shuko:test','shuko:submission',?,'Shuko Clubhouse',venue,venue_map_url,area,starts_at,ends_at,vibe,20000,368,sales_open_at,sales_close_at,age_restriction,lineup,event_state,image_url,curation_note,status,published_at,created_at,updated_at,'end_pending'
        FROM curated_event_records WHERE slug=?`).bind(slug,eventSlug),
      env.DB.prepare(`INSERT INTO event_ticket_tiers
        (id,event_slug,code,name,description,price_minor,admissions_per_unit,capacity_admissions,max_units_per_order,status,sales_open_at,sales_close_at,sort_order,created_at,updated_at)
        SELECT 'shuko:table',?,'table-for-3','Table for 3','3 tickets included',400000,3,24,1,status,sales_open_at,sales_close_at,0,created_at,updated_at
        FROM event_ticket_tiers WHERE id='payment-tier-general'`).bind(slug),
    ]);
    const event = await findCuratedEvent(slug);
    expect(event).toMatchObject({endsAt:null,ticketTiers:[{status:"available",admissionsPerUnit:3}]});
    expect(discoveryOffer(event!)).toEqual({label:"From GH₵4,000",action:"Event details",href:"/event/shuko-clubhouse"});
    for (const [method,email] of [["mobile_money","momo@example.test"],["card","card@example.test"]] as const) {
      const base = paymentRequest(slug,"table-for-3",1,"mtn",method);
      const request = new Request(base.url,{method:"POST",headers:base.headers,body:JSON.stringify({...await base.json<Record<string, unknown>>(),email})});
      const response = await initializePayment(request);
      expect(response.status).toBe(200);
    }
    const orders = await env.DB.prepare("SELECT face_amount_minor AS face, quantity, payment_provider AS provider FROM orders WHERE event_slug=?").bind(slug).all();
    expect(orders.results).toEqual([{face:400000,quantity:3,provider:"paystack"},{face:400000,quantity:3,provider:"paystack"}]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM installment_plans p JOIN orders o ON o.id=p.order_id WHERE o.event_slug=?").bind(slug).first()).toEqual({count:0});
  });
  it("rejects checkout when archive wins after the initial event read", async () => {
    const batch = env.DB.batch.bind(env.DB);
    const intercepted = vi.spyOn(env.DB, 'batch').mockImplementationOnce(async statements => {
      await env.DB.prepare('UPDATE curated_event_records SET archived_at=? WHERE slug=?').bind(new Date().toISOString(),eventSlug).run();
      return batch(statements);
    });
    try {
      const response = await initializePayment(paymentRequest(eventSlug, 'general'));
      expect(response.status).toBe(409);
      expect(await env.DB.prepare('SELECT 1 FROM orders WHERE event_slug=?').bind(eventSlug).first()).toBeNull();
      expect(await env.DB.prepare('SELECT 1 FROM inventory_reservations WHERE event_slug=?').bind(eventSlug).first()).toBeNull();
      expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    } finally { intercepted.mockRestore(); await env.DB.prepare('UPDATE curated_event_records SET archived_at=NULL WHERE slug=?').bind(eventSlug).run(); }
  });

  it("loads Room metadata without changing public event fields or checkout tiers", async () => {
    const checkout = await findCuratedEvent(eventSlug);
    const room = await findPublicRoomEvent(eventSlug);
    expect(checkout?.ticketTiers.length).toBeGreaterThan(0);
    expect(room).toEqual({ title: checkout!.title, fullDate: checkout!.fullDate, time: checkout!.time, image: checkout!.image });
    expect(await findPublicRoomEvent("not-published")).toBeNull();
  });

  it("replays the original payment without a second reservation or provider call", async () => {
    const request = paymentRequest(eventSlug, "general");
    request.headers.set("idempotency-key", crypto.randomUUID());
    const first = await initializePayment(request.clone() as Request);
    const replay = await initializePayment(request.clone() as Request);
    expect(first.status).toBe(200);
    expect(replay.headers.get("idempotency-replayed")).toBe("true");
    expect(await replay.json()).toEqual(await first.json());
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
    const changed = await request.json() as Record<string, unknown>;
    changed.quantity = 2;
    expect((await initializePayment(new Request(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(changed) }))).status).toBe(409);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it("serializes simultaneous attempts sharing an idempotency key", async () => {
    const request = paymentRequest(eventSlug, "general");
    request.headers.set("idempotency-key", crypto.randomUUID());
    const responses = await Promise.all([initializePayment(request.clone() as Request), initializePayment(request.clone() as Request)]);
    expect(responses.every((response) => [200, 409].includes(response.status))).toBe(true);
    expect(responses.some((response) => response.status === 200)).toBe(true);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it("keeps an ambiguous provider outcome pending and safe to retry", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Network failure"); }));
    const request = paymentRequest(eventSlug, "general");
    request.headers.set("idempotency-key", crypto.randomUUID());
    const response = await initializePayment(request.clone() as Request);
    expect(response.status).toBe(202);
    const data = await response.json() as { reference: string; nextUrl: string };
    expect(data.nextUrl).toContain("pending=1");
    expect(await env.DB.prepare("SELECT status FROM orders WHERE reference = ?").bind(data.reference).first()).toMatchObject({ status: "payment_pending" });
    expect(await env.DB.prepare("SELECT r.status FROM inventory_reservations r JOIN orders o ON o.id = r.order_id WHERE o.reference = ?").bind(data.reference).first()).toMatchObject({ status: "held" });
    expect((await initializePayment(request.clone() as Request)).status).toBe(202);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed JSON and wrong-type fields without starting payment", async () => {
    for (const body of ["{", "null", "[]", JSON.stringify({ acceptedPolicies: true, eventSlug: 42 }), JSON.stringify({ acceptedPolicies: true, email: {} })]) {
      const request = paymentRequest(eventSlug, "general");
      expect((await initializePayment(new Request(request.url, { method: "POST", headers: request.headers, body }))).status).toBe(400);
    }
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it.each(["invalid-json", "upstream-503"])("keeps %s responses pending instead of asserting no charge", async (failure) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(failure === "invalid-json" ? "not JSON" : "Unavailable", { status: failure === "invalid-json" ? 200 : 503 })));
    const response = await initializePayment(paymentRequest(eventSlug, "general"));
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ pending: true });
    expect(vi.mocked(fetch).mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("does not reopen an expired reservation when the original key is replayed", async () => {
    const request = paymentRequest(eventSlug, "general");
    request.headers.set("idempotency-key", crypto.randomUUID());
    const first = await (await initializePayment(request.clone() as Request)).json() as { reference: string };
    await env.DB.prepare("UPDATE orders SET reservation_expires_at = '2020-01-01' WHERE reference = ?").bind(first.reference).run();
    expect((await initializePayment(request.clone() as Request)).status).toBe(410);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it("quotes the event-specific fee and refuses a changed checkout total", async () => {
    const id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO booking_fee_rules (id, scope, scope_id, percentage_basis_points, effective_at, created_at, created_by) VALUES (?, 'event', ?, 1100, '2020-01-01', ?, 'test')").bind(id, eventSlug, new Date().toISOString()).run();
    const quote = await bookingFeeQuote(new Request(`https://tickets.becoreops.com/api/config/booking-fee?event=${eventSlug}`));
    expect(await quote.json()).toMatchObject({ percentage: 11 });
    const advertised = await findCuratedEvent(eventSlug);
    expect(advertised?.bookingFeeBasisPoints).toBe(1100);
    expect(discoveryFaceMinor(advertised!)).toBe(12000);
    expect((await getPublicEvents()).find((event) => event.slug === eventSlug)?.bookingFeeBasisPoints).toBe(1100);
    const request = paymentRequest(eventSlug, "general");
    const body = await request.json() as Record<string, unknown>;
    body.expectedTotalMinor = 12000;
    const response = await initializePayment(new Request(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(body) }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ feeBasisPoints: 1100, retryable: true });
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
    await env.DB.prepare("DELETE FROM booking_fee_rules WHERE id = ?").bind(id).run();
  });
  it("accepts every database-backed advertised tier and initializes the provider", async () => {
    for (const tier of ["general", "vip", "table-for-5"]) {
      const response = await initializePayment(paymentRequest(eventSlug, tier));
      expect(response.status, tier).toBe(200);
      await expect(response.json()).resolves.toMatchObject({ nextUrl: expect.stringMatching(/^\/payment\/return\?/u), displayText: "Approve the prompt on your phone" });
    }
  });

  it("uses Paystack's direct Ghana MoMo provider codes for live events", async () => {
    for (const [network, provider] of [["mtn", "mtn"], ["telecel", "vod"], ["at", "atl"]] as const) {
      const response = await initializePayment(paymentRequest(eventSlug, "general", 1, network));
      expect(response.status).toBe(200);
      const [url, init] = vi.mocked(fetch).mock.calls.at(-1)!;
      const body = JSON.parse(String(init?.body)) as { mobile_money: { phone: string; provider: string }; currency: string };
      expect(String(url)).toBe("https://api.paystack.co/charge");
      expect(body).toMatchObject({ currency: "GHS", mobile_money: { phone: "233000000000", provider } });
      await expect(response.json()).resolves.toMatchObject({ nextUrl: expect.not.stringContaining("checkout.paystack") });
    }
  });

  it("uses Paystack hosted checkout for card payments without collecting card details", async () => {
    const response = await initializePayment(paymentRequest(eventSlug, "general", 1, "mtn", "card"));
    expect(response.status).toBe(200);
    const [url, init] = vi.mocked(fetch).mock.calls.at(-1)!;
    const body = JSON.parse(String(init?.body)) as { reference: string; channels: string[]; callback_url: string; metadata: string; mobile_money?: unknown };
    expect(String(url)).toBe("https://api.paystack.co/transaction/initialize");
    expect(body.channels).toEqual(["card"]);
    expect(body.mobile_money).toBeUndefined();
    expect(body.callback_url).toMatch(/^https:\/\/tickets\.becoreops\.com\/payment\/return\?/u);
    expect(JSON.parse(body.metadata)).toMatchObject({ eventSlug, paymentMethod: "card" });
    await expect(response.json()).resolves.toMatchObject({ authorizationUrl: "https://checkout.paystack.com/test-session" });
    const order = await env.DB.prepare("SELECT payment_channel AS paymentChannel FROM orders WHERE reference = ?")
      .bind(body.reference).first<{ paymentChannel: string }>();
    expect(order?.paymentChannel).toBe("card");
  });

  it("uses Paystack hosted checkout so test events can complete visibly", async () => {
    // Explicit isolated fixture: retired production previews stay unpublished.
    await env.DB.prepare("UPDATE curated_event_records SET status = 'published' WHERE slug = 'after-dark-osu'").run();
    await env.DB.prepare("UPDATE event_ticket_tiers SET status = 'available' WHERE event_slug = 'after-dark-osu'").run();
    await refreshExpiredPreviewEvents(env.DB);
    const response = await initializePayment(paymentRequest("after-dark-osu", "general", 1, "mtn"));
    expect(response.status).toBe(200);
    const [url, init] = vi.mocked(fetch).mock.calls.at(-1)!;
    const body = JSON.parse(String(init?.body)) as { channels: string[]; callback_url: string; metadata: string };
    expect(String(url)).toBe("https://api.paystack.co/transaction/initialize");
    expect(body.channels).toEqual(["mobile_money"]);
    expect(body.callback_url).toMatch(/^https:\/\/tickets\.becoreops\.com\/payment\/return\?/u);
    expect(JSON.parse(body.metadata)).toMatchObject({ eventSlug: "after-dark-osu", network: "mtn" });
    await expect(response.json()).resolves.toMatchObject({ authorizationUrl: "https://checkout.paystack.com/test-session" });
  });

  it("rejects unknown events and ticket tiers", async () => {
    expect((await initializePayment(paymentRequest("not-a-real-event", "general"))).status).toBe(400);
    expect((await initializePayment(paymentRequest(eventSlug, "backstage"))).status).toBe(400);
  });

  it("rejects unknown payment methods", async () => {
    const request = paymentRequest(eventSlug, "general");
    const body = await request.json() as Record<string, unknown>;
    body.paymentMethod = "cash";
    const response = await initializePayment(new Request(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(body) }));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "Choose an available payment method." });
  });

  it("keeps already-open General Admission checkouts compatible during deployment", async () => {
    const request = paymentRequest(eventSlug, "general");
    const body = await request.json() as Record<string, unknown>;
    delete body.ticketTierId;
    const response = await initializePayment(new Request(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(body) }));
    expect(response.status).toBe(200);
  });

  it("atomically prevents three buyers from reserving the last two admissions", async () => {
    const responses = await Promise.all([
      initializePayment(paymentRequest(eventSlug, "last-two")),
      initializePayment(paymentRequest(eventSlug, "last-two")),
      initializePayment(paymentRequest(eventSlug, "last-two")),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 200, 409]);
    const allocated = await env.DB.prepare(`
      SELECT COALESCE(SUM(admission_count), 0) AS count
      FROM inventory_reservations reservation
      JOIN event_ticket_tiers tier ON tier.id = reservation.ticket_tier_id
      WHERE tier.event_slug = ? AND tier.code = 'last-two' AND reservation.status = 'held'
    `).bind(eventSlug).first<{ count: number }>();
    expect(allocated?.count).toBe(2);
  });
});

describe("Shuko Clubhouse 2000s Night", () => {
  const slug = "shuko-clubhouse-2000s-night";
  const request = (n: number, partySize = 1) => new Request("https://tickets.becoreops.com/api/registrations", {
    method: "POST", headers: { "content-type": "application/json", origin: "https://tickets.becoreops.com" },
    body: JSON.stringify({ eventSlug: slug, email: `guest${n}@example.test`, guestName: "Test guest", phone: "233000000001", partySize, acceptedTerms: true }),
  });

  // Process after the switch to paid, including an earlier push-only receipt.
  async function verifyFreeConfirmations() {
    const { processRegistrations } = await import("../lib/registrations");
    const now = new Date().toISOString();
    const origin = "https://tickets.becoreops.com";
    const guests = await env.DB.prepare("SELECT id, normalized_email AS email, version FROM event_registrations WHERE event_slug=? ORDER BY normalized_email")
      .bind(slug).all<{id:string; email:string; version:number}>();
    const [prior, ...rest] = guests.results;
    await env.DB.batch([
      env.DB.prepare("UPDATE event_registrations SET notified_version=version WHERE id=?").bind(prior.id),
      env.DB.prepare("INSERT INTO confirmation_deliveries(id,status,created_at,completed_at) VALUES(?,'push',?,?)")
        .bind(`registration-update/${prior.id}/${prior.version}`,now,now),
    ]);
    const push = vi.spyOn(await import("../lib/notifications"), "confirmationNotice").mockResolvedValue(1);
    try {
      push.mockResolvedValueOnce(0).mockResolvedValueOnce(0); // First new guest has no push subscription.
      for (const guest of rest) await processRegistrations(env,origin,guest.id);
      const sendBatch = vi.fn(async () => {});
      const scheduled = { ...env, EMAIL_DELIVERY_QUEUE: { sendBatch } } as unknown as Cloudflare.Env;
      await processRegistrations(scheduled, origin);
      expect(sendBatch).toHaveBeenCalledWith([{body:{deliveryId:`registration-confirmation:${prior.id}`}}]);
      await Promise.all([processRegistrations(env,origin,prior.id),processRegistrations(env,origin,prior.id)]);
      await processRegistrations(env,origin,rest[0].id);
      await processRegistrations(scheduled, origin);
      expect(sendBatch).toHaveBeenCalledTimes(1);
      expect(push.mock.calls.filter(call => call[3] !== false)).toHaveLength(49);
      const emails = await env.DB.prepare("SELECT recipient, status, payload_json AS payload FROM delivery_events WHERE kind='registration_update' ORDER BY recipient")
        .all<{recipient:string; status:string; payload:string}>();
      expect(emails.results.map(row => row.recipient)).toEqual(guests.results.map(guest => guest.email));
      for (const row of emails.results) {
        expect(row.status).toBe('sent');
        const message = JSON.parse(row.payload);
        expect(message.subject).toBe("Shuko Clubhouse 2000s Night · RSVP confirmed");
        expect(message.text).toContain(`${origin}/my-nights/${slug}?view=passes`);
      }
    } finally { push.mockRestore(); }
  }

  it("issues the 50th free pass once, emails every confirmed guest, switches stale RSVP links and caps paid reservations at another 200", async () => {
    const { POST: register } = await import("../app/api/registrations/route");
    const { registrationSettings, registrationShareState } = await import("../lib/registrations");
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO curated_event_records
        (id,submission_id,slug,title,venue,area,starts_at,ends_at,vibe,price_from_minor,capacity,sales_open_at,sales_close_at,
        event_state,image_url,curation_note,status,published_at,created_at,updated_at,schedule_status)
        SELECT 'clubhouse:2000s','clubhouse:listing',?,'Shuko Clubhouse 2000s Night',venue,area,starts_at,starts_at,vibe,0,250,
        sales_open_at,starts_at,event_state,image_url,curation_note,status,published_at,created_at,updated_at,'end_pending'
        FROM curated_event_records WHERE slug=?`).bind(slug,eventSlug),
      env.DB.prepare(`INSERT INTO event_registration_settings(event_slug,mode,capacity,max_party_size,approval_required,closes_at,updated_at)
        SELECT slug,'rsvp',50,1,0,starts_at,updated_at FROM curated_event_records WHERE slug=?`).bind(slug),
      env.DB.prepare(`INSERT INTO event_ticket_tiers
        (id,event_slug,code,name,description,price_minor,admissions_per_unit,capacity_admissions,max_units_per_order,status,sales_close_at,created_at,updated_at)
        SELECT 'clubhouse:general',slug,'general','General admission','One guest',20000,1,200,10,'available',starts_at,created_at,updated_at
        FROM curated_event_records WHERE slug=?`).bind(slug),
      env.DB.prepare(`INSERT INTO booking_fee_rules (id,percentage_basis_points,scope,scope_id,effective_at,created_at,created_by)
        VALUES ('test-fee',500,'event',?,?,?,'test')`).bind(slug,now,now),
    ]);
    const event = (await findCuratedEvent(slug))!;
    expect(discoveryOffer(event)).toMatchObject({ label: "Free RSVP · First 50", href: `/rsvp/${slug}` });
    expect((await initializePayment(paymentRequest(slug,"general"))).ok).toBe(false);
    expect((await register(request(1, 2))).ok).toBe(false);
    for (let i=1; i<=49; i++) expect((await register(request(i))).status).toBe(202);
    expect((await register(request(1))).headers.get("set-cookie")).toBeNull();
    expect((await registrationSettings(env.DB,slug))?.mode).toBe("rsvp");
    const final = await Promise.all([register(request(50)),register(request(51))]);
    expect(final.map(r=>r.status).sort()).toEqual([202,409]);
    expect(final.find(r=>r.status===409)!.headers.get("set-cookie")).toBeNull();
    expect((await register(request(52))).status).toBe(409);
    expect(await env.DB.prepare("SELECT status,COUNT(*) AS n FROM event_registrations WHERE event_slug=? GROUP BY status").bind(slug).all().then(r=>r.results)).toEqual([{status:"confirmed",n:50}]);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM tickets WHERE event_slug=? AND status='issued'").bind(slug).first("n")).toBe(50);
    expect(registrationShareState(await registrationSettings(env.DB,slug))).toMatchObject({ready:true,mode:"paid"});
    await verifyFreeConfirmations();
    const paid = (await findCuratedEvent(slug))!;
    expect(paid.priceFromMinor).toBe(20000);
    expect(discoveryOffer(paid)).toEqual({label:"From GH₵200",action:"Get tickets",href:`/checkout/${slug}`});
    await env.DB.prepare(`INSERT INTO inventory_reservations (order_id,event_slug,ticket_tier_id,unit_quantity,admission_count,status,expires_at,created_at,updated_at)
      VALUES ('test-consumed',?,'clubhouse:general',199,199,'consumed',?,?,?)`).bind(slug,now,now,now).run();
    expect((await initializePayment(paymentRequest(slug,"general",2))).ok).toBe(false);
    const responses = await Promise.all([1,2].map(async n=>{
      const base=paymentRequest(slug,"general",1,"mtn","card");
      return initializePayment(new Request(base.url,{method:"POST",headers:base.headers,body:JSON.stringify({...await base.json<Record<string,unknown>>(),email:`buyer${n}@example.test`})}));
    }));
    expect(responses.filter(r=>r.ok)).toHaveLength(1);
    const calls=vi.mocked(fetch).mock.calls.filter(([url])=>String(url).endsWith("/transaction/initialize"));
    expect(calls).toHaveLength(1);
    expect(Number(JSON.parse(String(calls[0][1]?.body)).amount)).toBe(21000);
    expect(await env.DB.prepare("SELECT SUM(admission_count) AS n FROM inventory_reservations WHERE event_slug=?").bind(slug).first("n")).toBe(200);
    expect((await findCuratedEvent(slug))!.ticketTiers[0].remainingAdmissions).toBe(0);
  },30000);
});

describe("new production full-payment MoMo", () => {
  const runtime = env as unknown as Cloudflare.Env;
  beforeEach(() => {
    const config = {
      ENVIRONMENT: "production", PAYSTACK_SECRET_KEY: "sk_live_fixture_only",
      SEEV_ENABLED: "true", SEEV_ENVIRONMENT: "production",
      SEEV_CHECKOUT_API_KEY: "fixture", SEEV_WEBHOOK_SECRET: "fixture",
    };
    const original = Object.fromEntries(Object.keys(config).map(key => [key, Reflect.get(runtime, key)]));
    Object.assign(runtime, config);
    return () => { Object.assign(runtime, original); };
  });

  it.each([["mtn","mtn"],["telecel","vod"],["at","atl"]])("routes %s through Paystack once and preserves the quoted amount", async (network, provider) => {
    const req = paymentRequest(eventSlug, "general", 2, network);
    const body = { ...await req.json() as object, paymentProvider: "paystack" };
    req.headers.set("idempotency-key", crypto.randomUUID());
    const send = () => initializePayment(new Request(req.url, { method: "POST", headers: req.headers, body: JSON.stringify(body) }));
    const response = await send();
    expect(response.status).toBe(200);
    const { reference, nextUrl } = await response.json() as { reference: string; nextUrl: string };
    expect(nextUrl).toContain(`reference=${reference}`);
    expect((await send()).status).toBe(200);
    const calls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).startsWith("https://api.paystack.co/"));
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe("https://api.paystack.co/charge");
    const payload = JSON.parse(String(calls[0][1]?.body));
    const order = await env.DB.prepare("SELECT * FROM orders WHERE reference=?").bind(reference).first();
    expect(order).toMatchObject({payment_provider:"paystack", payment_channel:`mobile_money:${network}`, paystack_reference:reference, payment_environment:"live", status:"payment_pending", face_amount_minor:24000});
    expect(payload).toMatchObject({reference, amount:24000 + Number(order?.booking_fee_minor), currency:"GHS", mobile_money:{provider}, metadata:{eventSlug,network,orderId:order?.id}});
    expect(payload.amount).toBe(order?.total_amount_minor);
    expect(await env.DB.prepare("SELECT 1 FROM seev_checkout_sessions WHERE order_id=?").bind(order?.id).first()).toBeNull();
  });

  it.each(["expired", "payment_pending"])("preserves a %s Seev order and blocks cross-provider payment", async status => {
    const email = `unresolved-${status}@example.com`;
    const id = crypto.randomUUID();
    await env.DB.prepare(`INSERT INTO orders (id, reference, event_slug, ticket_type, quantity, face_amount_minor,
      booking_fee_minor, total_amount_minor, currency, customer_email, customer_phone, payment_channel,
      payment_provider, status, created_at) VALUES (?,?,?,'general',1,12000,900,12900,'GHS',?,'233000000000',
      'mobile_money','seevplus',?,?)`).bind(id,id,eventSlug,email,status,new Date().toISOString()).run();
    const req = paymentRequest(eventSlug, "general");
    const body = { ...await req.json() as object, paymentProvider:"paystack", email };
    const response = await initializePayment(new Request(req.url,{method:"POST",headers:req.headers,body:JSON.stringify(body)}));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error:expect.stringContaining("still pending")});
    expect(fetch).not.toHaveBeenCalled();
    expect((await env.DB.prepare("SELECT payment_provider, status FROM orders WHERE customer_email=?").bind(email).all()).results)
      .toEqual([{payment_provider:"seevplus",status}]);
  });

  it("rejects a stale Seev form without reserving or sending a charge", async () => {
    const req = paymentRequest(eventSlug, "general");
    const body = { ...await req.json() as object, paymentProvider:"seevplus", network:undefined, email:"stale@example.com" };
    const response = await initializePayment(new Request(req.url,{method:"POST",headers:req.headers,body:JSON.stringify(body)}));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({error:expect.stringContaining("Refresh checkout")});
    expect(fetch).not.toHaveBeenCalled();
    expect(await env.DB.prepare("SELECT 1 FROM orders WHERE event_slug=? AND customer_email=?").bind(eventSlug,body.email).first()).toBeNull();
  });
});
