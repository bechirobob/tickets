import { env } from "cloudflare:test";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { GET as myNights } from "../app/api/customer/my-nights/route";
import { GET as paymentSettings, PATCH as publishPaymentSettings } from "../app/api/admin/events/table-payments/route";
import { createStaffSession, type StaffRole } from "../lib/admin-session";
import { POST as claim } from "../app/api/customer/session/route";
import { POST as recoverBooking } from "../app/api/customer/recovery/claim/route";
import { POST as checkout } from "../app/api/payments/initialize/route";
import { POST as payBalance } from "../app/api/payments/installments/route";
import { POST as callback } from "../app/api/payments/seevplus/webhook/route";
import { expireReservations } from "../lib/payment-operations";
import { verifyInstallmentPayment } from "../lib/seev-installments";
import { createSecureToken, hashToken } from "../lib/attendee-auth";
import { verifyOrderPayment } from "../lib/seevplus";
import { tableBalancePath, tableDepositMinor } from "../lib/event-table-payment-policy";
const SHUKO_EVENT = "shuko-clubhouse";
const TEST_EVENT = "another-vip-event";
const SHUKO_BALANCE_DEADLINE = "2026-12-04T21:00:00.000Z";
const SHUKO_BALANCE_PATH = tableBalancePath(SHUKO_EVENT);

const origin = "https://tickets.becoreops.com";
const runtime = env as unknown as Cloudflare.Env;
const beforeDeadline = new Date("2026-12-03T12:00:00Z");
const afterDeadline = new Date("2026-12-04T21:01:00Z");
const secret = "synthetic-shuko-signing-key";
const checkoutSessions = new Map<string, { reference: string; amount: number; redirect_url: string; channels: string[]; meta: { reference: string } }>();
const pendingProviderLookups = new Set<string>();
const publishedTiers = [
  ["single", 20_000, 1, 200], ["pair", 30_000, 2, 50], ["bundle-for-3", 50_000, 3, 3], ["bundle-for-5", 90_000, 5, 2],
  ["table-for-3", 400_000, 3, 8],
  ["table-for-4", 500_000, 4, 6], ["table-for-5", 700_000, 5, 4],
] as const;

beforeAll(async () => {
  await env.DB.prepare(`INSERT INTO booking_fee_rules
    (id,percentage_basis_points,scope,scope_id,effective_at,created_at,created_by)
    VALUES ('shuko-six-percent-fixture',600,'event',?,?,?,'test')`)
    .bind(SHUKO_EVENT, "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z").run();
  for (const slug of [SHUKO_EVENT, TEST_EVENT, "routing-control-event"]) {
    await env.DB.prepare(`INSERT INTO curated_event_records
      (id,submission_id,slug,title,venue,area,starts_at,ends_at,vibe,price_from_minor,capacity,
       event_state,image_url,curation_note,status,published_at,created_at,updated_at,schedule_status)
      VALUES (?,?,?,'Payment Test','Test Venue','Accra','2026-12-05T21:00:00.000Z','2026-12-05T21:00:00.000Z',
        'Test',20000,400,'on_sale','https://example.com/test.jpg','Payment test event','published',?,?,?,?)`)
      .bind(slug, slug, slug, beforeDeadline.toISOString(), beforeDeadline.toISOString(), beforeDeadline.toISOString(), slug === SHUKO_EVENT ? "end_pending" : "confirmed").run();
    for (const [code, price, admissions, units] of publishedTiers) {
      await env.DB.prepare(`INSERT INTO event_ticket_tiers
        (id,event_slug,code,name,description,price_minor,admissions_per_unit,capacity_admissions,max_units_per_order,status,sort_order,created_at,updated_at,room_badge,is_table)
        VALUES (?,?,?,?,?,?,?,?,?,'available',0,?,?,?,?)`)
        .bind(`${slug}:${code}`, slug, code, code, "Test tier", price, admissions, admissions * units, admissions <= 2 ? 10 : 1,
          beforeDeadline.toISOString(), beforeDeadline.toISOString(), code.startsWith("table-") || code === "pair" ? "VIP" : null, Number(code.startsWith("table-"))).run();
    }
  }
});

beforeEach(async () => {
  vi.setSystemTime(beforeDeadline);
  Object.assign(runtime, { SEEV_MOMO_VERIFIED: "true", SEEV_ENABLED: "true",
    SEEV_ENVIRONMENT: "sandbox", SEEV_CHECKOUT_API_KEY: "synthetic-checkout-key", SEEV_WEBHOOK_SECRET: secret });
  for (const slug of [SHUKO_EVENT, TEST_EVENT]) {
    await env.DB.prepare(`INSERT OR REPLACE INTO event_table_payment_settings
       (event_slug,momo_provider,deposit_tier_ids_json,balance_due_at,revision,updated_at)
       VALUES (?,'seevplus',?,?,?,?)`).bind(slug, JSON.stringify(publishedTiers.filter(tier => tier[0].startsWith("table-")).map(tier => `${slug}:${tier[0]}`)),
        SHUKO_BALANCE_DEADLINE, crypto.randomUUID(), beforeDeadline.toISOString()).run();
  }
  checkoutSessions.clear();
  pendingProviderLookups.clear();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://api.seevplus.com/api/v1/developer/payments")) {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        const reference = `PAY-SHUKO-${crypto.randomUUID()}`;
        checkoutSessions.set(reference, { ...body, reference });
        return Response.json({ success: true, data: { reference, amount: body.amount, currency: "GHS", env: "sandbox", checkout_url: `https://pay.seevplus.com/${reference}` } });
      }
      const reference = decodeURIComponent(url.split("/").at(-1)!);
      const payment = checkoutSessions.get(reference);
      if (!payment) throw new Error("Unknown mock Seev reference.");
      return Response.json({ success: true, data: { id: `TX-${reference}`, reference, status: pendingProviderLookups.has(reference) ? "pending" : "completed", amount: payment.amount, currency: "GHS", env: "sandbox" } });
    }
    if (url.startsWith("https://api.paystack.co/")) {
      if (url.includes("/transaction/verify/")) {
        const reference = decodeURIComponent(url.split("/").at(-1)!);
        const order = await env.DB.prepare("SELECT total_amount_minor AS amount,payment_environment AS domain FROM orders WHERE reference=?")
          .bind(reference).first<{amount:number;domain:string}>();
        if (!order) throw new Error("Unknown mock Paystack reference.");
        return Response.json({ status: true, data: { ...order, id: 17, reference, status: "success", currency: "GHS", channel: "mobile_money" } });
      }
      const body = JSON.parse(String(init?.body ?? "{}"));
      return Response.json({ status: true, data: { reference: body.reference, status: "pay_offline", authorization_url: "https://checkout.paystack.com/shuko-mock" } });
    }
    throw new Error("Unexpected outbound request in isolated payment test.");
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  for (const key of ["SEEV_MOMO_VERIFIED", "SEEV_ENABLED", "SEEV_ENVIRONMENT", "SEEV_CHECKOUT_API_KEY", "SEEV_WEBHOOK_SECRET"] as const) delete runtime[key];
});

function request(path: string, body: Record<string, unknown>, extra?: Record<string, string>) {
  return new Request(origin + path, { method: "POST", headers: { origin, "content-type": "application/json", ...extra }, body: JSON.stringify(body) });
}

function initialize(tier: string, overrides: Record<string, unknown> = {}, key = crypto.randomUUID()) {
  return request("/api/payments/initialize", {
    eventSlug: SHUKO_EVENT, ticketTierId: tier, quantity: 1, email: `${key}@example.test`, phone: "233200000000",
    fullName: "Fixture Buyer", paymentMethod: "mobile_money", network: "mtn", acceptedPolicies: true, ...overrides,
  }, { "idempotency-key": key });
}

async function signedCallback(reference: string, completedAt: string, eventId = crypto.randomUUID()) {
  const body = JSON.stringify({ event: "payment.succeeded", env: "sandbox", data: { transaction: { reference, env: "sandbox", status: "completed", updatedAt: completedAt } } });
  const timestamp = Math.floor(Date.now() / 1000);
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${body}`));
  const signature = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,"0")).join("");
  return callback(new Request(origin + "/api/payments/seevplus/webhook", {
    method: "POST", body, headers: { "x-seev-timestamp": String(timestamp), "x-seev-signature-current": `v1=${signature}`, "x-seev-event-id": eventId },
  }));
}

async function deposit(eventSlug = SHUKO_EVENT, tier = "table-for-3") {
  const response = await checkout(initialize(tier, { eventSlug, paymentProvider: "seevplus", paymentChoice: "installment" }));
  expect(response.status).toBe(200);
  const result = await response.json<{ reference: string; amountDueMinor: number; totalAmountMinor: number }>();
  expect(result.amountDueMinor).toBe(tableDepositMinor(result.totalAmountMinor));
  const first = [...checkoutSessions.values()].find((value) => value.meta.reference === result.reference)!;
  const second = await signedCallback(first.reference, beforeDeadline.toISOString());
  expect(second.status).toBe(200);
  const order = (await env.DB.prepare("SELECT id,status FROM orders WHERE reference=?").bind(result.reference).first<{id:string;status:string}>())!;
  expect(order.status).toBe("part_paid");
  const redirect = new URL(first.redirect_url);
  const session = await claim(request("/api/customer/session", { reference: result.reference, claim: redirect.searchParams.get("claim") }));
  expect(await session.json()).toMatchObject({ signedIn: true, balanceUrl: tableBalancePath(eventSlug) });
  const cookie = session.headers.get("set-cookie")!.split(";")[0];
  return { order, result, first, cookie };
}

async function tickets(orderId: string) {
  return (await env.DB.prepare("SELECT id FROM tickets WHERE order_id=? ORDER BY admission_number").bind(orderId).all<{id:string}>()).results.map(row=>row.id);
}

async function openBalance(orderId: string, cookie: string) {
  const response = await payBalance(request("/api/payments/installments", { orderId, choice: "balance" }, {
    cookie, "idempotency-key": crypto.randomUUID(),
  }));
  expect(response.status).toBe(200);
  const result = await response.json<{authorizationUrl:string;amountDueMinor:number}>();
  const reference = new URL(result.authorizationUrl).pathname.slice(1);
  return { ...result, reference };
}

it("routes new Shuko singles, pairs and full tables to SeevCash, keeps cards and other events on Paystack, and replays an older Paystack MoMo attempt", async () => {
  runtime.SEEV_ENABLED = "false";
  runtime.SEEV_MOMO_VERIFIED = "false";
  const old = initialize("single", { paymentProvider: "paystack" });
  const started = await checkout(old.clone() as Request);
  expect(started.status).toBe(200);
  const { reference } = await started.json<{reference:string}>();
  runtime.SEEV_MOMO_VERIFIED = "true";
  const replay = await checkout(old.clone() as Request);
  expect(replay.headers.get("idempotency-replayed")).toBe("true");
  expect((await verifyOrderPayment(runtime, reference)).result).toBe("paid");
  expect(await env.DB.prepare("SELECT status,payment_provider FROM orders WHERE reference=?").bind(reference).first()).toEqual({status:"paid",payment_provider:"paystack"});
  for (const [tier, price, admissions] of publishedTiers) {
    const momo = await checkout(initialize(tier, { paymentProvider: "seevplus" }));
    const payment = await momo.json<{ authorizationUrl: string; reference: string }>();
    expect(payment.authorizationUrl).toMatch(/^https:\/\/pay\.seevplus\.com\//);
    const providerReference = new URL(payment.authorizationUrl).pathname.slice(1);
    expect((await signedCallback(providerReference, beforeDeadline.toISOString())).status).toBe(200);
    expect(await env.DB.prepare("SELECT status,payment_provider,face_amount_minor,booking_fee_minor,quantity FROM orders WHERE reference=?").bind(payment.reference).first())
      .toEqual({status:"paid",payment_provider:"seevplus",face_amount_minor:price,booking_fee_minor:Math.round(price * 0.06),quantity:admissions});
  }
  expect((await checkout(initialize("pair", { paymentProvider: "paystack" }))).status).toBe(409);
  expect((await checkout(initialize("table-for-3", { paymentProvider: "seevplus", paymentMethod: "card" }))).status).toBe(409);
  expect((await checkout(initialize("table-for-3", { paymentProvider: "paystack", paymentMethod: "card" }))).status).toBe(200);
  expect((await checkout(initialize("single", { eventSlug: "routing-control-event", paymentProvider: "paystack" }))).status).toBe(200);
  expect((await checkout(initialize("single", { eventSlug: "routing-control-event", paymentProvider: "seevplus" }))).status).toBe(503);
  expect(checkoutSessions.size).toBe(publishedTiers.length);
  expect([...checkoutSessions.values()].every(item => item.channels.join() === "mobile_money")).toBe(true);
});

it("reserves a table without issuing tickets, queues one receipt, and accepts an on-time balance with delayed duplicate confirmations after rollback", async () => {
  const { order, result, first, cookie } = await deposit();
  expect(await tickets(order.id)).toEqual([]);
  expect((await signedCallback(first.reference, beforeDeadline.toISOString())).status).toBe(200);
  const receipts = await env.DB.prepare("SELECT payload_json AS payload FROM delivery_events WHERE order_id=? AND kind='installment_receipt'").bind(order.id).all<{payload:string}>();
  expect(receipts.results).toHaveLength(1);
  expect(receipts.results[0].payload).toContain(SHUKO_BALANCE_PATH);
  expect(receipts.results[0].payload).toContain("reservation receipt");
  runtime.SEEV_MOMO_VERIFIED = "false";
  runtime.SEEV_ENABLED = "false";
  expect((await checkout(initialize("table-for-3", { paymentProvider: "paystack", paymentChoice: "installment" }))).status).toBe(400);
  expect((await checkout(initialize("single", { paymentProvider: "paystack" }))).status).toBe(200);
  const balance = await openBalance(order.id, cookie);
  expect(balance.amountDueMinor).toBe(result.totalAmountMinor - result.amountDueMinor);
  vi.setSystemTime(afterDeadline);
  const charge = (await env.DB.prepare("SELECT id FROM installment_charges WHERE provider_reference=?").bind(balance.reference).first<{id:string}>())!;
  expect(await verifyInstallmentPayment(env.DB, charge.id, runtime)).toMatchObject({ result: "review" });
  expect(await tickets(order.id)).toEqual([]);
  const timely = "2026-12-04T20:59:00Z";
  const eventId = crypto.randomUUID();
  pendingProviderLookups.add(balance.reference);
  expect((await signedCallback(balance.reference, timely, eventId)).status).toBe(503);
  pendingProviderLookups.delete(balance.reference);
  const responses = await Promise.all([signedCallback(balance.reference, timely, eventId), signedCallback(balance.reference, timely, eventId)]);
  expect(responses.map(response => response.status)).toEqual([200, 200]);
  const issued = await tickets(order.id);
  expect(issued).toHaveLength(3);
  expect((await signedCallback(balance.reference, timely)).status).toBe(200);
  expect(await tickets(order.id)).toEqual(issued);
  expect(await env.DB.prepare("SELECT status, failure_reason FROM orders WHERE id=?").bind(order.id).first()).toEqual({ status: "paid", failure_reason: null });
});

it("rejects non-table deposits and sends a late verified balance to staff review without releasing the table or issuing tickets", async () => {
  for (const tier of ["single", "pair", "bundle-for-3", "bundle-for-5"]) {
    expect((await checkout(initialize(tier, { paymentProvider: "seevplus", paymentChoice: "installment" }))).status).toBe(400);
  }
  const { order } = await deposit();
  const buyer = (await env.DB.prepare("SELECT customer_email AS email FROM orders WHERE id=?").bind(order.id).first<{email:string}>())!;
  const recovery = createSecureToken();
  await env.DB.prepare(`INSERT INTO attendee_recovery_grants (id,normalized_email,token_hash,expires_at,created_at)
    VALUES (?,?,?,?,?)`).bind(crypto.randomUUID(),buyer.email,await hashToken(recovery),"2026-12-03T12:20:00.000Z",beforeDeadline.toISOString()).run();
  const recovered = await recoverBooking(request("/api/customer/recovery/claim",{token:recovery}));
  expect(await recovered.json()).toMatchObject({redirectTo:SHUKO_BALANCE_PATH});
  const cookie = recovered.headers.get("set-cookie")!.split(";")[0];
  const balance = await openBalance(order.id, cookie);
  vi.setSystemTime(afterDeadline);
  expect(Date.now()).toBeGreaterThan(Date.parse(SHUKO_BALANCE_DEADLINE));
  expect((await checkout(initialize("table-for-3", { paymentProvider: "seevplus", paymentChoice: "installment" }))).status).toBe(400);
  expect((await signedCallback(balance.reference, afterDeadline.toISOString())).status).toBe(200);
  expect((await signedCallback(balance.reference, afterDeadline.toISOString())).status).toBe(200);
  await expireReservations(env.DB, afterDeadline.toISOString());
  expect(await env.DB.prepare("SELECT status FROM inventory_reservations WHERE order_id=?").bind(order.id).first()).toEqual({ status: "consumed" });
  expect(await env.DB.prepare("SELECT state FROM installment_charges WHERE provider_reference=?").bind(balance.reference).first()).toEqual({ state: "review" });
  expect(await env.DB.prepare("SELECT status,failure_reason FROM orders WHERE id=?").bind(order.id).first()).toMatchObject({ status: "part_paid", failure_reason: expect.stringContaining("staff review") });
  expect(await tickets(order.id)).toEqual([]);
  expect((await payBalance(request("/api/payments/installments", { orderId: order.id, choice: "balance" }, { cookie, "idempotency-key": crypto.randomUUID() }))).status).toBe(409);
});

it("uses the same deposit, buyer receipt and balance flow on a second event", async () => {
  const { order, result, cookie } = await deposit(TEST_EVENT);
  const wallet = await myNights(new Request(origin + "/api/customer/my-nights", { headers: { cookie } }));
  expect(await wallet.json()).toMatchObject({
    nights: [{ eventSlug: TEST_EVENT, ticketCount: 0, roomAccess: false, purchased: false, tableBalanceDue: true }],
  });
  const balance = await openBalance(order.id, cookie);
  expect(balance.amountDueMinor).toBe(result.totalAmountMinor - result.amountDueMinor);
  expect(checkoutSessions.get(balance.reference)?.redirect_url).toBe(origin + tableBalancePath(TEST_EVENT));
  expect(await tickets(order.id)).toEqual([]);
  expect((await signedCallback(balance.reference, beforeDeadline.toISOString())).status).toBe(200);
  expect(await tickets(order.id)).toHaveLength(3);
});

async function staffCookie(role: StaffRole) {
  const id = crypto.randomUUID();
  const now = beforeDeadline.toISOString();
  await env.DB.prepare(`INSERT INTO staff_accounts(id,normalized_email,display_name,role,password_hash,password_salt,password_iterations,must_change_password,status,password_changed_at,created_at,created_by,updated_at)
    VALUES(?,?,'Payment test',?,'test','test',600000,0,'active',?,?,'test',?)`)
    .bind(id, `${id}@example.test`, role, now, now, now).run();
  return `bct_staff=${await createStaffSession(env.DB, { id })}`;
}

it("limits Box Office publishing to authorized staff and current, same-event table tiers even when other tiers have VIP badges", async () => {
  const endpoint = origin + "/api/admin/events/table-payments?event=" + TEST_EVENT;
  const owner = await staffCookie("owner");
  const curator = await staffCookie("curator");
  const state = await (await paymentSettings(new Request(endpoint, { headers: { cookie: owner } }))).json<{settings:{revision:string}}>();
  const body = { revision: state.settings.revision, momoProvider: "seevplus", tableDepositTierIds: [`${TEST_EVENT}:table-for-3`], balanceDueAt: SHUKO_BALANCE_DEADLINE };
  const patch = (payload: typeof body, cookie = owner, requestOrigin = origin) => publishPaymentSettings(new Request(endpoint, {
    method: "PATCH", headers: { cookie, origin: requestOrigin, "content-type": "application/json" }, body: JSON.stringify(payload),
  }));
  expect((await patch(body, curator)).status).toBe(403);
  expect((await patch(body, owner, "https://wrong.example.test")).status).toBe(403);
  expect((await patch({ ...body, tableDepositTierIds: [`${SHUKO_EVENT}:table-for-3`] })).status).toBe(409);
  expect((await patch({ ...body, tableDepositTierIds: [`${TEST_EVENT}:pair`] })).status).toBe(409);
  expect((await patch({ ...body, balanceDueAt: "2026-12-05T21:00:00Z" })).status).toBe(400);
  runtime.SEEV_MOMO_VERIFIED = "false";
  expect((await patch(body)).status).toBe(409);
  runtime.SEEV_MOMO_VERIFIED = "true";
  expect((await patch(body)).status).toBe(200);
  expect((await patch(body)).status).toBe(409);
  const audits = await env.DB.prepare("SELECT action,target_id FROM operational_audit_events WHERE action='events.table_payments_published' AND target_id=?")
    .bind(TEST_EVENT).all();
  expect(audits.results).toHaveLength(1);
});

it("accepts an explicit custom table, rejects new deposits after removing table status, and honors the saved balance", async () => {
  await env.DB.prepare("UPDATE event_ticket_tiers SET code='back-booth',name='Back Booth' WHERE id=?").bind(`${TEST_EVENT}:table-for-3`).run();
  try {
    const { order, cookie } = await deposit(TEST_EVENT, "back-booth");
    await env.DB.prepare("UPDATE event_ticket_tiers SET is_table=0 WHERE id=?").bind(`${TEST_EVENT}:table-for-3`).run();
    expect((await checkout(initialize("back-booth", { eventSlug: TEST_EVENT, paymentProvider: "seevplus", paymentChoice: "installment" }))).status).toBe(400);
    expect((await checkout(initialize("back-booth", { eventSlug: TEST_EVENT, paymentProvider: "seevplus" }))).status).toBe(200);
    expect(await tickets(order.id)).toEqual([]);
    const balance = await openBalance(order.id, cookie);
    expect((await signedCallback(balance.reference, beforeDeadline.toISOString())).status).toBe(200);
    expect(await tickets(order.id)).toHaveLength(3);
  } finally {
    await env.DB.prepare("UPDATE event_ticket_tiers SET code='table-for-3', name='table-for-3', is_table=1 WHERE id=?").bind(`${TEST_EVENT}:table-for-3`).run();
  }
});
