import { env } from 'cloudflare:test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { POST as webhook } from '../app/api/payments/seevplus/webhook/route';
import { fulfillInstallmentEntitlements } from '../lib/installment-entitlements';
import { TABLE_BALANCE_REVIEW } from '../lib/installment-ledger';
import { recoverInstallmentPayment, recoverInstallmentPayments, verifyInstallmentPayment } from '../lib/seev-installments';

const runtime = env as unknown as Cloudflare.Env;
const api = 'https://api.seevplus.com/api/v1/developer/payments';
const endpoint = 'https://tickets.example.test/api/payments/seevplus/webhook';
const secret = 'fixture-only-not-a-provider-credential';
const iso = (ms: number) => new Date(ms).toISOString();
const start = Date.parse('2026-12-10T21:00:00.000Z');
const booked = start - 60_000;

beforeEach(() => {
  vi.setSystemTime(booked);
  runtime.SEEV_ENVIRONMENT = 'sandbox';
  runtime.SEEV_WEBHOOK_SECRET = secret;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete runtime.SEEV_ENVIRONMENT;
  delete runtime.SEEV_WEBHOOK_SECRET;
});

async function booking(isTable = true) {
  const id = crypto.randomUUID(), deposit = `${id}-deposit`, balance = `${id}-balance`;
  const ref = `PAY-${balance}`, email = `${id}@example.test`, txId = `checkout-${balance}`;
  const now = iso(booked), deadline = iso(start);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO curated_event_records(id,submission_id,slug,title,venue,area,starts_at,ends_at,vibe,price_from_minor,capacity,event_state,image_url,curation_note,status,published_at,created_at,updated_at)
      VALUES(?,?,?,'Mock table','Venue','Accra',?,?,'Night',10000,1,'on_sale','https://example.test/cover','Fixture for payment recovery.','published',?,?,?)`)
      .bind(id,id,id,deadline,iso(start+3600_000),now,now,now),
    env.DB.prepare(`INSERT INTO event_ticket_tiers(id,event_slug,code,name,description,price_minor,admissions_per_unit,capacity_admissions,max_units_per_order,status,sort_order,created_at,updated_at)
      VALUES(?,?,'table','VIP Table','One table',10000,1,1,1,'available',0,?,?)`).bind(id,id,now,now),
    env.DB.prepare(`INSERT INTO orders(id,reference,event_slug,ticket_tier_id,quantity,face_amount_minor,booking_fee_minor,total_amount_minor,currency,customer_email,customer_phone,customer_name,payment_channel,payment_provider,payment_environment,status,reservation_expires_at,created_at)
      VALUES(?,?,?,?,1,10000,0,10000,'GHS',?,'233000000000','Table Buyer','mobile_money','seevplus','sandbox','payment_pending',?,?)`)
      .bind(id,id,id,id,email,deadline,now),
    env.DB.prepare(`INSERT INTO inventory_reservations(order_id,event_slug,ticket_tier_id,unit_quantity,admission_count,status,expires_at,created_at,updated_at)
      VALUES(?,?,?,1,1,'held',?,?,?)`).bind(id,id,id,deadline,now,now),
    env.DB.prepare(`INSERT INTO installment_plans VALUES(?,?,'seevplus','sandbox',?,'GHS',10000,4000,?)`)
      .bind(id,email,isTable ? JSON.stringify({ tableBalanceDueAt: deadline }) : '{}',now),
    env.DB.prepare(`INSERT INTO installment_charges(id,order_id,idempotency_hash,request_hash,amount_minor,state,created_at)
      VALUES(?,?,?,'fixture',4000,'pending',?)`).bind(deposit,id,deposit,now),
    env.DB.prepare(`UPDATE installment_charges SET state='confirmed',provider_reference=?,provider_transaction_id=?,confirmed_at=? WHERE id=?`)
      .bind(`PAY-${deposit}`,`checkout-${deposit}`,now,deposit),
    env.DB.prepare(`INSERT INTO installment_charges(id,order_id,idempotency_hash,request_hash,amount_minor,state,created_at,provider_reference)
      VALUES(?,?,?,'fixture',6000,'pending',?,?)`).bind(balance,id,balance,now,ref),
    env.DB.prepare(`INSERT INTO installment_checkout_sessions(charge_id,request_json,created_at) VALUES(?,'{}',?)`).bind(balance,now),
  ]);
  expect((await fulfillInstallmentEntitlements(env.DB,id)).result).toBe('part_paid');
  return { id, balance, ref, txId };
}
type Booking = Awaited<ReturnType<typeof booking>>;

async function signed(order: Booking, updatedAt: string, options: { id?: string; headerId?: string; status?: string; event?: string; unsigned?: boolean; environment?: string; legacy?: boolean } = {}) {
  const timestamp = Math.floor(Date.now()/1000), environment = options.environment ?? 'sandbox';
  const raw = JSON.stringify({ id: options.legacy ? undefined : options.id ?? crypto.randomUUID(), event: options.event ?? 'payment.succeeded', env: environment,
    data: { transaction: { reference: order.ref, env: environment, status: options.status ?? 'completed', updatedAt } } });
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${timestamp}.${raw}`)));
  const signature = [...bytes].map(byte => byte.toString(16).padStart(2,'0')).join('');
  const headers = { 'x-seev-timestamp': String(timestamp), 'x-seev-signature': `v1=${options.unsigned ? '0'.repeat(64) : signature}`,
    ...(options.headerId ? { 'x-seev-event-id': options.headerId } : {}) };
  return new Request(endpoint,{method:'POST',headers,body:raw});
}

function verifiedResponse(order: Booking, overrides: Record<string, unknown> = {}) {
  return Response.json({success:true,data:{id:order.txId,reference:order.ref,status:'completed',amount:6000,final_amount:6000,currency:'GHS',env:'sandbox',...overrides}});
}

function provider(order: Booking) {
  const requests = vi.fn(async (url: string) => {
    if (url === `${api}/${order.ref}`) return verifiedResponse(order);
    if (url === 'https://api.resend.com/emails') return Response.json({id:'local-mock-receipt'});
    throw new Error(`Unexpected mock request: ${url}`);
  });
  vi.stubGlobal('fetch',requests);
  return { requests };
}

const proof = (order: Booking) => env.DB.prepare('SELECT provider_reference AS ref, completed_at_ms AS ms, conflicted FROM seev_table_completion_proofs WHERE charge_id=?').bind(order.balance).first();

async function expectBalance(order: Booking, state: 'pending'|'review'|'confirmed') {
  const charge = await env.DB.prepare('SELECT state,provider_transaction_id AS tx FROM installment_charges WHERE id=?').bind(order.balance).first();
  expect(charge).toEqual({state,tx:state === 'pending' ? null : order.txId});
  expect(await env.DB.prepare('SELECT status, failure_reason AS reason FROM orders WHERE id=?').bind(order.id).first())
    .toEqual({status:state === 'confirmed' ? 'paid' : 'part_paid', reason:state === 'review' ? TABLE_BALANCE_REVIEW : null});
  expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM tickets WHERE order_id=?').bind(order.id).first())
    .toEqual({count:state === 'confirmed' ? 1 : 0});
  expect(await env.DB.prepare('SELECT status FROM inventory_reservations WHERE order_id=?').bind(order.id).first()).toEqual({status:'consumed'});
}

it('reconciles an on-time balance after a temporary verification outage without another delivery', async () => {
  const order = await booking();
  const mock = provider(order);
  vi.setSystemTime(start-20_000);
  mock.requests.mockResolvedValueOnce(Response.json({success:false},{status:502}));
  expect((await webhook(await signed(order,iso(start-21_000)))).status).toBe(503);
  expect(await proof(order)).toEqual({ref:order.ref,ms:start-21_000,conflicted:0});
  await expectBalance(order,'pending');

  vi.setSystemTime(start+20_000);
  expect(await recoverInstallmentPayments(runtime)).toEqual({checked:1,failed:0});
  await expectBalance(order,'confirmed');
});

it('lets an in-flight recovery use proof saved after that recovery acquired its lease', async () => {
  const order = await booking();
  const mock = provider(order);
  vi.setSystemTime(start-500);
  let release!: () => void;
  let entered!: () => void;
  const lookup = new Promise<void>(resolve => { entered=resolve; });
  const blocked = new Promise<void>(resolve => { release=resolve; });
  mock.requests.mockImplementationOnce(async () => {
    entered();
    await blocked;
    return verifiedResponse(order);
  });
  const polling = recoverInstallmentPayment(runtime,order.balance);
  try {
    await lookup;
    vi.setSystemTime(start+1000);
    expect((await webhook(await signed(order,iso(start-600)))).status).toBe(200);
    expect(await proof(order)).toEqual({ref:order.ref,ms:start-600,conflicted:0});
    expect(mock.requests).toHaveBeenCalledTimes(1);
  } finally { release(); await polling; }
  await expectBalance(order,'confirmed');
});

it('rejects a conflicting body under the same signed event ID instead of accepting a new unsigned header key', async () => {
  const order = await booking();
  const mock = provider(order);
  const eventId = crypto.randomUUID();
  vi.setSystemTime(start+1000);
  mock.requests.mockResolvedValueOnce(Response.json({success:false},{status:502}));
  expect((await webhook(await signed(order,iso(start-100),{id:eventId}))).status).toBe(503);
  const event = () => env.DB.prepare('SELECT id,payload_hash FROM payment_events WHERE reference=?').bind(order.balance).first();
  const initialEvent = await event();
  expect(initialEvent).toMatchObject({id:`seevplus:${eventId}`});
  expect((await webhook(await signed(order,iso(start),{id:eventId,headerId:'alternate'}))).status).toBe(400);
  expect(await proof(order)).toEqual({ref:order.ref,ms:start-100,conflicted:0});
  expect((await webhook(await signed(order,iso(start),{id:eventId}))).status).toBe(409);
  expect(mock.requests).toHaveBeenCalledTimes(1);
  expect(await event()).toEqual(initialEvent);
  expect(await proof(order)).toEqual({ref:order.ref,ms:start-100,conflicted:1});
  expect((await verifyInstallmentPayment(env.DB,order.balance,runtime)).result).toBe('review');
  await expectBalance(order,'review');
});

it('retries an identical signed delivery after cutoff and still requires matching provider verification', async () => {
  const order = await booking();
  const mock = provider(order);
  const id = crypto.randomUUID(), timestamp = iso(start-21_000);
  vi.setSystemTime(start-20_000);
  mock.requests.mockResolvedValueOnce(verifiedResponse(order,{final_amount:5999}));
  expect((await webhook(await signed(order,timestamp,{id,headerId:id}))).status).toBe(503);
  await expectBalance(order,'pending');

  vi.setSystemTime(start+20_000);
  expect((await webhook(await signed(order,timestamp,{id}))).status).toBe(200);
  await expectBalance(order,'confirmed');
  const calls = mock.requests.mock.calls.length;
  expect((await webhook(await signed(order,timestamp,{id}))).status).toBe(200);
  expect(mock.requests).toHaveBeenCalledTimes(calls);
  await expectBalance(order,'confirmed');
});

it('cannot attach a rejected cross-charge replay to either charge', async () => {
  const first = await booking(), other = await booking();
  const id = crypto.randomUUID();
  const mock = provider(first);
  vi.setSystemTime(start+1000);
  mock.requests.mockResolvedValueOnce(Response.json({success:false},{status:502}));
  expect((await webhook(await signed(first,iso(start-1000),{id}))).status).toBe(503);
  expect((await webhook(await signed(other,iso(start),{id}))).status).toBe(409);
  expect(await proof(first)).toEqual({ref:first.ref,ms:start-1000,conflicted:0});
  expect(await proof(other)).toBeNull();
  expect(mock.requests).toHaveBeenCalledTimes(1);
  expect((await verifyInstallmentPayment(env.DB,first.balance,runtime)).result).toBe('paid');
  provider(other);
  expect((await verifyInstallmentPayment(env.DB,other.balance,runtime)).result).toBe('review');
  await expectBalance(other,'review');
});

it('treats a verified completion exactly at event start as late', async () => {
  const order = await booking();
  provider(order);
  vi.setSystemTime(start+1000);
  expect((await webhook(await signed(order,iso(start)))).status).toBe(200);
  expect(await proof(order)).toEqual({ref:order.ref,ms:start,conflicted:0});
  await expectBalance(order,'review');
});

it('replays a legacy hash-matched event and stores proof without trusting its unsigned delivery ID', async () => {
  const order = await booking();
  provider(order);
  vi.setSystemTime(start+1000);
  const delivery = await signed(order,iso(start-1000),{legacy:true,headerId:'alternate'});
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(await delivery.clone().text()));
  const hash = [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2,'0')).join('');
  await env.DB.prepare(`INSERT INTO payment_events(id,event_type,reference,received_at,payload_hash) VALUES(?,'seevplus.payment.succeeded',?,?,?)`)
    .bind(`seevplus:legacy-${order.id}`,order.balance,iso(start-1000),hash).run();
  expect((await webhook(delivery)).status).toBe(200);
  expect(await env.DB.prepare('SELECT id FROM payment_events WHERE reference=?').bind(order.balance).all())
    .toMatchObject({results:[{id:`seevplus:sha256:${hash}`}]});
  expect(await proof(order)).toEqual({ref:order.ref,ms:start-1000,conflicted:0});
  await expectBalance(order,'confirmed');
});

it('revisits captured review in cron when valid proof arrives during its existing lease', async () => {
  const order = await booking();
  const mock = provider(order);
  vi.setSystemTime(start+1000);
  expect((await recoverInstallmentPayment(runtime,order.balance)).result).toBe('review');
  await expectBalance(order,'review');
  expect((await webhook(await signed(order,iso(start-1000)))).status).toBe(200);
  expect(mock.requests).toHaveBeenCalledTimes(1);
  await expectBalance(order,'review');

  vi.setSystemTime(start+32_000);
  expect(await recoverInstallmentPayments(runtime)).toEqual({checked:1,failed:0});
  await expectBalance(order,'confirmed');
});

it.each([[-1000,1000],[1000,-1000]])('holds conflicting signed completion evidence regardless of arrival order (%s, %s)', async (first,second) => {
  const order = await booking();
  const mock = provider(order);
  vi.setSystemTime(start+2000);
  mock.requests.mockResolvedValueOnce(verifiedResponse(order,{status:'pending'}));
  expect((await webhook(await signed(order,iso(start+first)))).status).toBe(503);
  expect((await webhook(await signed(order,iso(start+second)))).status).toBe(200);
  expect((await webhook(await signed(order,iso(start+first)))).status).toBe(200);
  expect(await proof(order)).toEqual({ref:order.ref,ms:start+first,conflicted:1});
  expect(mock.requests).toHaveBeenCalledTimes(1);

  vi.setSystemTime(start+33_000);
  expect(await recoverInstallmentPayments(runtime)).toEqual({checked:1,failed:0});
  await expectBalance(order,'review');
  vi.setSystemTime(start+64_000);
  expect(await recoverInstallmentPayments(runtime)).toEqual({checked:0,failed:0});
});

it('never saves unsigned, wrong-environment, pre-checkout, future, malformed or non-completion evidence', async () => {
  const order = await booking();
  const mock = provider(order);
  vi.setSystemTime(start+1000);
  const valid = iso(start-1000);
  expect((await webhook(await signed(order,valid,{unsigned:true}))).status).toBe(401);
  expect((await webhook(await signed(order,valid,{environment:'production'}))).status).toBe(400);
  expect(mock.requests).not.toHaveBeenCalled();
  for (const [timestamp,options] of [
    [iso(booked-1),{}], [iso(start+1001),{}], ['2026-12-10T24:00:00Z',{}], ['not-a-time',{}],
    [valid,{event:'payment.failed'}], [valid,{status:'failed'}],
  ] as const) {
    expect((await webhook(await signed(order,timestamp,options))).status).toBe(200);
    expect(await proof(order)).toBeNull();
  }
  await expectBalance(order,'review');
});

it('does not store table completion proof for a legacy installment plan', async () => {
  const order = await booking(false);
  provider(order);
  vi.setSystemTime(start+1000);
  expect((await webhook(await signed(order,iso(start-1000)))).status).toBe(200);
  expect(await proof(order)).toBeNull();
  await expectBalance(order,'confirmed');
});
