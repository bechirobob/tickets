import { env } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { GET, POST } from "../app/api/admin/orders/route";
import { createStaffSession, type StaffRole } from "../lib/admin-session";
import { fulfillInstallmentEntitlements } from "../lib/installment-entitlements";
import { creditVerifiedInstallment, readInstallmentBalance, reserveInstallmentCharge } from "../lib/installment-ledger";
import { verifyInstallmentPayment } from "../lib/seev-installments";

const origin = "https://tickets.becoreops.com";
const date = (offset = 0) => new Date(Date.now() + offset).toISOString();
const db = env.DB;
const email = "buyer@example.test";

afterEach(() => vi.restoreAllMocks());

async function staff(role: StaffRole = "finance") {
  const id = crypto.randomUUID();
  await db.prepare(`INSERT INTO staff_accounts (id,normalized_email,display_name,role,password_hash,password_salt,password_iterations,must_change_password,status,password_changed_at,created_at,created_by,updated_at)
    VALUES (?,?,'Staff fixture',?,'fixture','fixture',600000,0,'active',?,?,'fixture',?)`)
    .bind(id, `${id}@example.test`, role, date(), date(), date()).run();
  return { id, cookie: "bct_staff=" + await createStaffSession(db, { id }) };
}

async function booking(isBalance = false, table = true) {
  const id = crypto.randomUUID(), reference = `BOOK-${id}`, chargeId = `charge-${id}`;
  const providerReference = `PAY-${id}`, transactionId = `TX-${id}`, event = `event-${id}`;
  const created = date(-600_000), expires = date(600_000), cutoff = date(-120_000);
  await db.batch([
    db.prepare(`INSERT INTO curated_event_records(id,submission_id,slug,title,venue,area,starts_at,ends_at,vibe,
        price_from_minor,capacity,event_state,image_url,curation_note,status,published_at,created_at,updated_at)
      VALUES(?,?,?,'Table refund review','Test venue','Accra',?,?,'night',10000,10,'on_sale','https://example.test/test.jpg','A test event','published',?,?,?)`)
      .bind(event, event, event, cutoff, expires, created, created, created),
    db.prepare(`INSERT INTO event_ticket_tiers(id,event_slug,code,name,description,price_minor,admissions_per_unit,capacity_admissions,max_units_per_order,status,sort_order,created_at,updated_at)
      VALUES(?,?,'vip','VIP table','One admission',10000,1,10,1,'available',0,?,?)`).bind(event, event, created, created),
    db.prepare(`INSERT INTO orders(id,reference,event_slug,ticket_type,ticket_tier_id,quantity,face_amount_minor,booking_fee_minor,total_amount_minor,currency,customer_email,customer_phone,payment_channel,payment_provider,payment_environment,status,created_at,reservation_expires_at)
      VALUES(?,?,?,'vip',?,1,10000,0,10000,'GHS',?,'233000000000','mobile_money:mtn','seevplus','sandbox','payment_pending',?,?)`)
      .bind(id, reference, event, event, email, created, expires),
    db.prepare(`INSERT INTO inventory_reservations(order_id,event_slug,ticket_tier_id,unit_quantity,admission_count,status,expires_at,created_at,updated_at)
      VALUES(?,?,?,1,1,'held',?,?,?)`).bind(id, event, event, expires, created, created),
    db.prepare(`INSERT INTO installment_plans VALUES(?,?,'seevplus','sandbox',?,'GHS',10000,4000,?)`)
      .bind(id, email, JSON.stringify(table ? { tableBalanceDueAt: cutoff } : {}), created),
  ]);
  const charge = (key: string, amount: number) => db.prepare(`INSERT INTO installment_charges(id,order_id,idempotency_hash,request_hash,amount_minor,state,created_at)
    VALUES(?,?,?,'request',?,'pending',?)`).bind(key, id, key, amount, created);
  if (isBalance) {
    const depositId = `deposit-${id}`, depositRef = `PAY-deposit-${id}`;
    await db.batch([
      charge(depositId, 4000),
      db.prepare(`UPDATE installment_charges SET provider_reference=? WHERE id=?`).bind(depositRef, depositId),
      db.prepare(`INSERT INTO seev_table_completion_proofs (charge_id, provider_reference, completed_at_ms) VALUES (?,?,?)`)
        .bind(depositId, depositRef, Date.parse(created)),
    ]);
    expect(await creditVerifiedInstallment(db, { chargeId: depositId, providerReference: depositRef,
      transactionId: `TX-deposit-${id}`, environment: "sandbox", currency: "GHS", amountMinor: 4000 })).toBe("confirmed");
    expect(await fulfillInstallmentEntitlements(db, id)).toMatchObject({ result: "part_paid" });
  }
  const amount = isBalance ? 6000 : 4000;
  await db.batch([
    charge(chargeId, amount),
    db.prepare(`UPDATE installment_charges SET provider_reference=? WHERE id=?`).bind(providerReference, chargeId),
    db.prepare(`INSERT INTO installment_checkout_sessions(charge_id,request_json,created_at) VALUES(?,'{}',?)`).bind(chargeId, created),
  ]);
  return { id, reference, chargeId, providerReference, transactionId, amount, cutoff };
}

type Booking = Awaited<ReturnType<typeof booking>>;
async function captured(item: Booking) {
  const provider = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(Response.json({ success: true, data: {
    reference: item.providerReference, id: item.transactionId, status: "completed", amount: item.amount, currency: "GHS", env: "sandbox",
  } })).mockRejectedValue(new Error("Unexpected outbound request"));
  // This fixture's cutoff is already in the past. Without signed timing, the
  // verified capture must stay in review rather than crediting the ledger.
  expect(await verifyInstallmentPayment(db, item.chargeId, { ...env, SEEV_ENVIRONMENT: "sandbox" } as Cloudflare.Env))
    .toEqual({ result: "review" });
  expect(provider).toHaveBeenCalledTimes(1);
  provider.mockClear();
  return provider;
}

function details(item: Booking, extra: Record<string, unknown> = {}) {
  return { action: "record_provider_case", operationId: crypto.randomUUID(), orderId: item.id, chargeId: item.chargeId,
    kind: "refund", status: "completed", caseReference: `REFUND-${crypto.randomUUID()}`, amountMinor: item.amount,
    evidenceAt: date(), confirmed: true, ...extra };
}
function post(cookie: string, body: unknown, from = origin) {
  return POST(new Request(`${origin}/api/admin/orders`, { method: "POST",
    headers: { cookie, origin: from, "content-type": "application/json" }, body: JSON.stringify(body) }));
}
async function reject(cookie: string, body: unknown, status: number, error: RegExp, from?: string) {
  const response = await post(cookie, body, from);
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: expect.stringMatching(error) });
}

it.each([false, true])("records captured table funds without credit, entitlements, or inventory changes (balance=%s)", async isBalance => {
  const item = await booking(isBalance), { cookie, id: actor } = await staff();
  const provider = await captured(item);
  const input = details(item);
  const orderState = () => db.prepare(`SELECT status,payment_verified_at,refunded_amount_minor,refund_status FROM orders WHERE id=?`).bind(item.id).first();
  const reservation = () => db.prepare(`SELECT status FROM inventory_reservations WHERE order_id=?`).bind(item.id).first();
  const before = await orderState();
  const status = isBalance ? "consumed" : "held";
  expect(await reservation()).toEqual({ status });
  const response = await post(cookie, input);
  expect(response.status).toBe(200);
  const saved = await response.json();
  expect(saved).toMatchObject({ result: "provider_case_recorded", case: { id: input.operationId, chargeId: item.chargeId,
    orderId: item.id, caseReference: input.caseReference, amountMinor: item.amount } });
  expect(await (await post(cookie, input)).json()).toEqual(saved);
  const listed = await (await GET(new Request(`${origin}/api/admin/orders?q=${item.reference}`, { headers: { cookie } }))).json();
  expect(listed).toMatchObject({ orders: [{ installment: { collectedMinor: isBalance ? 4000 : 0,
    charges: expect.arrayContaining([expect.objectContaining({ id: item.chargeId, state: "review", reviewCapture: {
      transactionId: item.transactionId, canRecord: true, remainingMinor: 0,
      refunds: [expect.objectContaining({ caseReference: input.caseReference, amountMinor: item.amount })],
    } })]) }, providerCases: [] }] });
  expect(await db.prepare(`SELECT actor_account_id AS actor,target_type AS type,target_id AS target,detail FROM operational_audit_events WHERE request_id=?`)
    .bind(input.operationId).all()).toMatchObject({ results: [{ actor, type: "installment_charge", target: item.chargeId,
      detail: expect.stringContaining(item.id) }] });
  expect(await orderState()).toEqual(before);
  expect(await reservation()).toEqual({ status });
  expect(await db.prepare(`SELECT COUNT(*) AS n FROM payment_refunds WHERE order_id=?`).bind(item.id).first()).toEqual({ n: 0 });
  const replay = () => creditVerifiedInstallment(db, { chargeId: item.chargeId, providerReference: item.providerReference,
    transactionId: item.transactionId, environment: "sandbox", currency: "GHS", amountMinor: item.amount });
  await expect(replay()).resolves.toBe("review");
  // Even subsequently recovered on-time proof cannot credit a refunded capture.
  await db.prepare(`INSERT INTO seev_table_completion_proofs (charge_id, provider_reference, completed_at_ms) VALUES (?,?,?)`)
    .bind(item.chargeId, item.providerReference, Date.parse(item.cutoff) - 1_000).run();
  await expect(replay()).rejects.toThrow(/review/);
  await expect(reserveInstallmentCharge(db, { orderId: item.id, buyerEmail: email, id: "another-attempt", idempotencyHash: "another-attempt",
    requestHash: "another", choice: "balance" })).rejects.toThrow(/review/);
  await fulfillInstallmentEntitlements(db, item.id);
  expect(await reservation()).toEqual({ status });
  expect(await readInstallmentBalance(db, item.id)).toMatchObject({ collectedMinor: isBalance ? 4000 : 0, underReview: 1, roomEligible: false, admissionEligible: false });
  expect(await db.prepare(`SELECT COUNT(*) AS n FROM tickets WHERE order_id=?`).bind(item.id).first()).toEqual({ n: 0 });
  expect(provider).not.toHaveBeenCalled();
});

it("rejects unauthorized writes, wrong order/charge pair, uncaptured, and unscoped states", async () => {
  const item = await booking(), other = await booking(), nonTable = await booking(false, false);
  await captured(item);
  const { cookie } = await staff();
  await reject("", details(item), 403, /Finance access/);
  await reject((await staff("gate")).cookie, details(item), 403, /Finance access/);
  await reject(cookie, details(item), 403, /not accepted/, "https://unrelated.example.test");
  await reject(cookie, details(item, { orderId: other.id }), 404, /Charge not found/i);
  await reject(cookie, details(other), 409, /verified captured table/i);
  await db.prepare(`UPDATE installment_charges SET state='review' WHERE id=?`).bind(other.chargeId).run();
  await reject(cookie, details(other), 409, /verified captured table/i);
  await db.prepare(`UPDATE installment_charges SET state='review',provider_transaction_id=? WHERE id=?`).bind(nonTable.transactionId, nonTable.chargeId).run();
  await reject(cookie, details(nonTable), 409, /verified captured table/i);
  await reject(cookie, details(item, { status: "pending", evidenceAt: null }), 400, /completed refund/i);
  await reject(cookie, details(item, { status: "closed_unpaid", evidenceAt: null, confirmedNoRefund: true }), 400, /completed refund/i);
  await reject(cookie, details(item, { confirmed: false }), 400, /confirm/);
  await reject(cookie, details(item, { evidenceAt: date(-1_200_000) }), 400, /before this charge/);
  await reject(cookie, details(item, { amountMinor: 0 }), 400, /valid refund amount/);
  await reject(cookie, details(item, { amountMinor: 0.1 }), 400, /valid refund amount/);
  await db.prepare(`UPDATE orders SET status='paid' WHERE id=?`).bind(item.id).run();
  await reject(cookie, details(item), 409, /verified captured table/i);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM installment_review_refunds WHERE charge_id IN (?,?,?)")
    .bind(item.chargeId, other.chargeId, nonTable.chargeId).first()).toEqual({ n: 0 });
});

it("rejects duplicate provider evidence across orders and pending order refund work; concurrent partials share the gross cap", async () => {
  const item = await booking(true), other = await booking(true);
  await captured(item);
  await captured(other);
  const { cookie } = await staff();
  const ordinary = { ...details(item), chargeId: undefined, expectedVersion: 0, status: "pending", evidenceAt: null, amountMinor: 4000 };
  expect((await post(cookie, ordinary)).status).toBe(200);
  await reject(cookie, details(item), 409, /pending refund/);
  expect((await post(cookie, { ...ordinary, operationId: crypto.randomUUID(), expectedVersion: 1, status: "closed_unpaid", confirmedNoRefund: true })).status).toBe(200);
  await reject(cookie, details(item, { caseReference: ordinary.caseReference }), 409, /case reference/);
  await reject(cookie, details(item, { amountMinor: 6001 }), 409, /captured amount/);
  const input = details(item, { amountMinor: 3500 });
  const replays = await Promise.all([post(cookie, input), post(cookie, input)]);
  expect(replays.map(response => response.status)).toEqual([200, 200]);
  await reject(cookie, details(item, { operationId: input.operationId, amountMinor: 3000 }), 409, /already used/);
  await reject(cookie, details(other, { caseReference: `  ${input.caseReference.toLowerCase()}  ` }), 409, /case reference/);
  await reject(cookie, { ...details(other, { caseReference: input.caseReference.toLowerCase(), amountMinor: 1000 }), chargeId: undefined, expectedVersion: 0 }, 409, /case reference/);
  await reject(cookie, { ...details(other, { operationId: input.operationId, amountMinor: 1000 }), chargeId: undefined, expectedVersion: 0 }, 409, /already used/);
  const competing = await Promise.all([post(cookie, details(item, { amountMinor: 2500 })), post(cookie, details(item, { amountMinor: 2500 }))]);
  expect(competing.map(response => response.status).sort()).toEqual([200, 409]);
  await reject(cookie, details(item, { amountMinor: 1 }), 409, /captured amount/);
  expect(await db.prepare(`SELECT COUNT(*) AS n FROM operational_audit_events WHERE target_type='installment_charge' AND target_id=?`).bind(item.chargeId).first()).toEqual({ n: 2 });
});

it("keeps provider-refund reservations and the total verified gross cap intact", async () => {
  const item = await booking(true);
  await captured(item);
  const { cookie } = await staff();
  const refundId = crypto.randomUUID();
  await db.prepare(`INSERT INTO payment_refunds(id,order_id,amount_minor,status,reason,requested_by,requested_at,updated_at)
    VALUES(?,?,1000,'processing','fixture','fixture',?,?)`).bind(refundId, item.id, date(), date()).run();
  await reject(cookie, details(item), 409, /pending refund/);
  expect(await db.prepare(`SELECT status FROM payment_refunds WHERE id=?`).bind(refundId).first()).toEqual({ status: "processing" });
  await db.batch([
    db.prepare(`UPDATE payment_refunds SET status='processed' WHERE id=?`).bind(refundId),
    db.prepare(`UPDATE orders SET refunded_amount_minor=1000 WHERE id=?`).bind(item.id),
    db.prepare(`INSERT INTO provider_operation_records(id,order_id,provider,kind,status,version,case_reference,amount_minor,currency,evidence_at,recorded_by,recorded_at)
      VALUES(?,?,'seevplus','refund','completed',1,'PRIOR-REFUND',4000,'GHS',?,'finance',?)`).bind(crypto.randomUUID(), item.id, date(), date()),
  ]);
  await reject(cookie, details(item, { amountMinor: 5001 }), 409, /captured amount/);
  expect((await post(cookie, details(item, { amountMinor: 5000 }))).status).toBe(200);
  expect(await db.prepare(`SELECT refunded_amount_minor AS amount FROM orders WHERE id=?`).bind(item.id).first()).toEqual({ amount: 1000 });
});
