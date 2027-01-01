import { env } from 'cloudflare:test';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { requestRegistration, claimRegistration, readRegistration, cancelRegistration, processRegistrations, registrationSettings, registrationsOpen } from '../lib/registrations';
import { notifyRoomMessage } from '../lib/notifications';
import { readAttendeeRoomAccess, readAttendeeIdentity } from '../lib/attendee-auth';
import { adminCookieHeader, createStaffSession } from '../lib/admin-session';
import { POST as passes } from '../app/api/customer/tickets/route';
import { GET as nights } from '../app/api/customer/my-nights/route';
import { POST as checkIn } from '../app/api/admin/check-in/route';
import { POST as customerAction, GET as registrationList } from '../app/api/customer/registrations/route';
import { POST as hostAction, GET as hostList } from '../app/api/admin/registrations/route';
import { POST as recovery } from '../app/api/customer/recovery/route';
import { POST as signup } from '../app/api/registrations/route';
const origin = 'https://tickets.becoreops.com';
const slug = 'after-dark-osu';
function req(path: string, body: unknown, cookie = '') { return new Request(`${origin}${path}`, { method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
async function access(email: string, partySize = 1) {
  await requestRegistration(env.DB, { eventSlug: slug, email, guestName: 'RSVP Guest', phone: '', partySize }, origin);
  const delivery = await env.DB.prepare("SELECT payload_json AS payload FROM delivery_events WHERE kind = 'registration_access' AND recipient = ? ORDER BY created_at DESC LIMIT 1").bind(email).first<{ payload: string }>();
  const token = (JSON.parse(delivery!.payload).text as string).match(/#token=([^\s]+)/)![1];
  const reg = await env.DB.prepare('SELECT id FROM event_registrations WHERE event_slug = ? AND normalized_email = ?').bind(slug, email).first<{ id: string }>();
  return { token, id: reg!.id };
}
async function owner() {
  const id = crypto.randomUUID(), now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO staff_accounts (id, normalized_email, display_name, role, password_hash, password_salt, password_iterations, must_change_password, status, failed_login_count, password_changed_at, created_at, created_by, updated_at) VALUES (?, ?, 'RSVP Owner', 'owner', 'test', 'test', 1, 0, 'active', 0, ?, ?, 'test', ?)`)
    .bind(id, `${id}@example.com`, now, now, now).run();
  return adminCookieHeader(await createStaffSession(env.DB, { id })).split(';')[0];
}
async function configure(input: Record<string, unknown>, cookie?: string) {
  return hostAction(req('/api/admin/registrations', { eventSlug: slug, action: 'settings', mode: 'rsvp', capacity: 2, maxPartySize: 2, approvalRequired: false, roomAccess: false, ...input }, cookie ?? await owner()));
}
beforeEach(async () => {
  await env.DB.batch([
    env.DB.prepare("DELETE FROM ticket_gate_credentials WHERE ticket_id IN (SELECT id FROM tickets WHERE order_id LIKE 'rsvp_%')"),
    env.DB.prepare("DELETE FROM ticket_assignments WHERE ticket_id IN (SELECT id FROM tickets WHERE order_id LIKE 'rsvp_%')"),
    env.DB.prepare("DELETE FROM tickets WHERE order_id LIKE 'rsvp_%'"),
    env.DB.prepare("DELETE FROM orders WHERE payment_provider = 'rsvp'"),
    env.DB.prepare('DELETE FROM registration_access_grants'),
    env.DB.prepare('DELETE FROM event_registrations'),
  ]);
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ id: 'registration-email' }));
  await env.DB.prepare("UPDATE curated_event_records SET status = 'published', schedule_status = 'confirmed', event_state = 'on_sale', starts_at = ?, ends_at = ? WHERE slug = ?")
    .bind(new Date(Date.now() + 86400000).toISOString(), new Date(Date.now() + 90000000).toISOString(), slug).run();
  await env.DB.prepare("INSERT INTO event_registration_settings (event_slug, mode, capacity, max_party_size, updated_at) VALUES (?, 'rsvp', 2, 2, ?) ON CONFLICT(event_slug) DO UPDATE SET mode = 'rsvp', capacity = 2, max_party_size = 2, approval_required = 0, room_access = 0")
    .bind(slug, new Date().toISOString()).run();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
describe('RSVP admission and interest registrations', () => {
  it.each(['cancelled', 'postponed'])('keeps confirmed registrations visible without Room access when the event is %s', async (eventState) => {
    const eventSlug = `rsvp-room-${crypto.randomUUID()}`, now = new Date().toISOString();
    await env.DB.prepare(`INSERT INTO curated_event_records (id,submission_id,slug,title,venue,area,starts_at,ends_at,vibe,price_from_minor,capacity,event_state,image_url,curation_note,status,published_at,created_at,updated_at)
      SELECT ?,?,?,title,venue,area,starts_at,ends_at,vibe,0,2,'on_sale',image_url,curation_note,'published',?,?,? FROM curated_event_records WHERE slug=?`)
      .bind(eventSlug, eventSlug, eventSlug, now, now, now, slug).run();
    await env.DB.prepare("INSERT INTO event_registration_settings (event_slug,mode,capacity,max_party_size,room_access,updated_at) VALUES (?,'rsvp',2,1,1,?)").bind(eventSlug, now).run();
    const submitted = await signup(req('/api/registrations', { eventSlug, email: `rsvp-${eventState}@example.com`, guestName: 'Room Guest', phone: '', partySize: 1, acceptedTerms: true }));
    expect(submitted.status).toBe(202);
    const cookie = submitted.headers.get('set-cookie')!.split(';')[0];
    const list = () => registrationList(new Request(`${origin}/api/customer/registrations?eventSlug=${eventSlug}`, { headers: { cookie } }));
    expect(await (await list()).json()).toMatchObject({ registrations: [{ eventSlug, status: 'confirmed', roomAccess: 1 }] });
    await env.DB.prepare('UPDATE curated_event_records SET event_state=? WHERE slug=?').bind(eventState, eventSlug).run();
    const response = await list();
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store, private');
    expect(await response.json()).toMatchObject({ registrations: [{ eventSlug, status: 'confirmed', roomAccess: 0 }] });
    expect(await readAttendeeRoomAccess(env.DB, cookie, eventSlug)).toBeNull();
    const wallet = await (await passes(req('/api/customer/tickets', {}, cookie))).json() as { orders: Array<{ roomAccess: boolean }> };
    expect(wallet.orders[0].roomAccess).toBe(false);
  });
  it('blocks early RSVP submissions and opens at the exact saved GMT instant', async () => {
    const opensAt = new Date(Date.now() + 3600000).toISOString();
    await env.DB.prepare('UPDATE curated_event_records SET sales_open_at=? WHERE slug=?').bind(opensAt, slug).run();
    const settings = (await registrationSettings(env.DB, slug))!;
    expect(settings.opensAt).toBe(opensAt);
    expect(registrationsOpen(settings)).toBe(false);
    await expect(requestRegistration(env.DB, {eventSlug:slug,email:'early@example.com',guestName:'Early Guest',phone:'',partySize:1}, origin, true)).rejects.toThrow('Registration is not open');
    expect(await env.DB.prepare('SELECT id FROM event_registrations WHERE normalized_email=?').bind('early@example.com').first()).toBeNull();
    vi.useFakeTimers({toFake:['Date']});
    vi.setSystemTime(new Date(Date.parse(opensAt)-1));
    expect(registrationsOpen(settings)).toBe(false);
    vi.setSystemTime(new Date(opensAt));
    expect(registrationsOpen(settings)).toBe(true);
    vi.useRealTimers();
    await env.DB.prepare('UPDATE curated_event_records SET sales_open_at=NULL WHERE slug=?').bind(slug).run();
  });
  it('closes dated RSVP at its start and keeps only genuinely undated interest open', async () => {
    const settings = { ...(await registrationSettings(env.DB, slug))!, opensAt: null, closesAt: null,
      startsAt: '2026-10-25T14:00:00.000Z', endsAt: '2026-10-25T22:00:00.000Z' };
    vi.useFakeTimers({toFake:['Date']});
    vi.setSystemTime(new Date('2026-10-25T13:59:59.999Z'));
    expect(registrationsOpen(settings)).toBe(true);
    vi.setSystemTime(new Date(settings.startsAt));
    expect(registrationsOpen(settings)).toBe(false);
    vi.setSystemTime(new Date('2026-10-26T00:00:00.000Z'));
    expect(registrationsOpen({...settings,mode:'interest'})).toBe(false);
    expect(registrationsOpen({...settings,mode:'interest',scheduleStatus:'coming_soon'})).toBe(true);
  });
  it('verifies inbox ownership before reserving a group and issues real, zero-cost QR passes', async () => {
    const pending = await access('rsvp-group@example.com', 2);
    expect((await readRegistration(env.DB, pending.id))?.status).toBe('unverified');
    expect(await env.DB.prepare('SELECT id FROM orders WHERE id = ?').bind(`rsvp_${pending.id}`).first()).toBeNull();
    const claim = await claimRegistration(env.DB, pending.token);
    expect(claim.registration).toMatchObject({ status: 'confirmed', partySize: 2 });
    await expect(claimRegistration(env.DB, pending.token)).rejects.toThrow('expired or was already used');
    const wallet = await (await passes(req('/api/customer/tickets', {}, claim.cookie))).json() as { orders: Array<{ roomAccess: boolean; totalAmountMinor: number; tickets: Array<{ qrPayload: string }> }> };
    expect(wallet.orders[0]).toMatchObject({ roomAccess: false, totalAmountMinor: 0 });
    expect(wallet.orders[0].tickets).toHaveLength(2);
    expect(wallet.orders[0].tickets[0].qrPayload).toBeTruthy();
    expect(await readAttendeeRoomAccess(env.DB, claim.cookie, slug)).toBeNull();
    expect(await readAttendeeRoomAccess(env.DB, claim.cookie, slug, false)).not.toBeNull();
    await notifyRoomMessage(env, { eventSlug: slug, messageId: 'rsvp-private-room', senderAttendeeId: 'another-member', senderName: 'Another Member', content: 'Private Room message' });
    expect(await env.DB.prepare("SELECT id FROM attendee_notifications WHERE source_id = 'rsvp-private-room'").first()).toBeNull();
    expect((await configure({ roomAccess: true })).status).toBe(200);
    expect(await readAttendeeRoomAccess(env.DB, claim.cookie, slug)).not.toBeNull();
    await notifyRoomMessage(env, { eventSlug: slug, messageId: 'rsvp-enabled-room', senderAttendeeId: 'another-member', senderName: 'Another Member', content: 'Room now enabled' });
    expect(await env.DB.prepare("SELECT id FROM attendee_notifications WHERE source_id = 'rsvp-enabled-room'").first()).not.toBeNull();
    const gateCookie = await owner();
    const scan = () => checkIn(req('/api/admin/check-in', { code: wallet.orders[0].tickets[0].qrPayload, eventSlug: slug, gate: 'Main' }, gateCookie));
    expect((await scan()).status).toBe(200);
    expect((await scan()).status).toBe(409);
    await expect(cancelRegistration(env.DB, pending.id)).rejects.toThrow('after check-in');
  });
  it('prevents overbooking under simultaneous claims and promotes the next party after cancellation', async () => {
    const first = await access('rsvp-first@example.com', 2), second = await access('rsvp-second@example.com', 2);
    const claims = await Promise.all([claimRegistration(env.DB, first.token), claimRegistration(env.DB, second.token)]);
    const registrations = await Promise.all([readRegistration(env.DB, first.id), readRegistration(env.DB, second.id)]);
    expect(registrations.map(r => r!.status).sort()).toEqual(['confirmed', 'waitlisted']);
    const confirmed = registrations.find(r => r!.status === 'confirmed')!, waiting = registrations.find(r => r!.status === 'waitlisted')!;
    expect((await configure({ capacity: 1 })).status).toBe(409);
    expect((await configure({ mode: 'paid' })).status).toBe(409);
    await cancelRegistration(env.DB, confirmed.id);
    expect((await readRegistration(env.DB, waiting.id))?.status).toBe('confirmed');
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM tickets WHERE order_id = ? AND status = 'voided'").bind(confirmed.orderId).first()).toEqual({ count: 2 });
    const wrongCookie = claims[registrations.findIndex(r => r!.id === confirmed.id)].cookie;
    expect((await customerAction(req('/api/customer/registrations', { id: waiting.id, action: 'cancel' }, wrongCookie))).status).toBe(404);
  });
  it('requires assigned host approval and excludes anonymous roster access', async () => {
    expect((await configure({ approvalRequired: true })).status).toBe(200);
    const pending = await access('rsvp-approval@example.com');
    const claim = await claimRegistration(env.DB, pending.token);
    expect(claim.registration?.status).toBe('requested');
    const before = await passes(req('/api/customer/tickets', {}, claim.cookie));
    expect((await before.json() as { orders: unknown[] }).orders).toHaveLength(0);
    expect((await hostList(new Request(`${origin}/api/admin/registrations?eventSlug=${slug}`))).status).toBe(403);
    const response = await hostAction(req('/api/admin/registrations', { eventSlug: slug, action: 'approve', id: pending.id }, await owner()));
    expect(response.status).toBe(200);
    expect((await readRegistration(env.DB, pending.id))?.status).toBe('confirmed');
    // Rehearse the complete approval journey using the original guest session.
    await processRegistrations(env, origin);
    await processRegistrations(env, origin);
    const notice = await env.DB.prepare("SELECT payload_json AS payload FROM delivery_events WHERE kind='registration_update' AND recipient=?").bind('rsvp-approval@example.com').all<{ payload: string }>();
    expect(notice.results).toHaveLength(1);
    expect(JSON.parse(notice.results[0].payload).text).toContain('We’ve confirmed 1 place for you. No payment required.');
    expect(JSON.parse(notice.results[0].payload).text).toContain(`/my-nights/${slug}?view=passes`);
    const nightResponse = await nights(new Request(`${origin}/api/customer/my-nights`, { headers: { cookie: claim.cookie } }));
    expect(nightResponse.status).toBe(200);
    expect((await nightResponse.json() as { nights: unknown[] }).nights).toContainEqual(expect.objectContaining({ eventSlug: slug, ticketCount: 1, admissionActive: true }));
    const walletResponse = await passes(req('/api/customer/tickets', {}, claim.cookie));
    expect(walletResponse.status).toBe(200);
    const wallet = await walletResponse.json() as { orders: Array<{ tickets: Array<{ qrPayload: string }> }> };
    expect(wallet.orders).toHaveLength(1);
    expect(wallet.orders[0].tickets).toHaveLength(1);
    const code = wallet.orders[0].tickets[0].qrPayload;
    const gateCookie = await owner();
    const scan = () => checkIn(req('/api/admin/check-in', { code, eventSlug: slug, gate: 'Rehearsal' }, gateCookie));
    expect((await scan()).status).toBe(200);
    expect((await scan()).status).toBe(409);
  });
  it('keeps interest separate from admission and sends one announcement when dates change', async () => {
    expect((await configure({ mode: 'interest', capacity: 0 })).status).toBe(200);
    const pending = await access('rsvp-interest@example.com');
    const claim = await claimRegistration(env.DB, pending.token);
    expect(claim.registration).toMatchObject({ status: 'interested', orderId: null });
    expect(await readAttendeeRoomAccess(env.DB, claim.cookie, slug)).toBeNull();
    await processRegistrations(env, origin);
    const before = await env.DB.prepare("SELECT COUNT(*) AS count FROM delivery_events WHERE recipient = ? AND kind = 'registration_update'").bind('rsvp-interest@example.com').first<{ count: number }>();
    await env.DB.prepare('UPDATE curated_event_records SET starts_at = ? WHERE slug = ?').bind(new Date(Date.now() + 172800000).toISOString(), slug).run();
    await processRegistrations(env, origin); await processRegistrations(env, origin);
    expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM delivery_events WHERE recipient = ? AND kind = 'registration_update'").bind('rsvp-interest@example.com').first()).toEqual({ count: before!.count + 1 });
    expect((await readRegistration(env.DB, pending.id))?.orderId).toBeNull();
    expect((await recovery(req('/api/customer/recovery', { email: 'rsvp-interest@example.com' }))).status).toBe(202);
    expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM registration_access_grants WHERE registration_id = ?').bind(pending.id).first()).toEqual({ count: 2 });
    expect((await configure({})).status).toBe(200);
    const join = await customerAction(req('/api/customer/registrations', { action: 'join', id: pending.id, partySize: 2 }, claim.cookie));
    expect(join.status).toBe(200); expect((await readRegistration(env.DB, pending.id))?.status).toBe('confirmed');
  });
  it('does not let duplicate signup overwrite the confirmed guest or consume a second place', async () => {
    const pending = await access('rsvp-duplicate@example.com');
    await claimRegistration(env.DB, pending.token);
    await requestRegistration(env.DB, { eventSlug: slug, email: 'rsvp-duplicate@example.com', guestName: 'Changed Name', phone: '', partySize: 2 }, origin);
    expect(await readRegistration(env.DB, pending.id)).toMatchObject({ guestName: 'RSVP Guest', partySize: 1, status: 'confirmed' });
    expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM tickets WHERE order_id = ?').bind(`rsvp_${pending.id}`).first()).toEqual({ count: 1 });
  });
  it('accepts a grant only once under concurrent replay and rejects malformed or cross-origin signup', async () => {
    const pending = await access('rsvp-replay@example.com');
    const results = await Promise.allSettled([claimRegistration(env.DB, pending.token), claimRegistration(env.DB, pending.token)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect((await signup(req('/api/registrations', { acceptedTerms: true, email: 42 }))).status).toBe(400);
    expect((await signup(new Request(`${origin}/api/registrations`, { method: 'POST', headers: { origin: 'https://other.example' }, body: '{}' }))).status).toBe(403);
  });
  it('disconnects an existing Room session when the host withdraws RSVP Room access', async () => {
    expect((await configure({ roomAccess: true })).status).toBe(200);
    const pending = await access('rsvp-socket@example.com');
    const claim = await claimRegistration(env.DB, pending.token);
    const settings = (await registrationSettings(env.DB, slug))!;
    const socketSession=await env.DB.prepare('SELECT id FROM attendee_sessions WHERE attendee_id=? AND revoked_at IS NULL').bind(claim.registration!.attendeeId).first<{id:string}>();
    const response = await env.THE_ROOM.getByName(slug).fetch(new Request('https://room.internal/socket', { headers: {
      upgrade: 'websocket', 'x-bct-session-id':socketSession!.id, 'x-bct-room-authorized': '1', 'x-bct-attendee-id': claim.registration!.attendeeId!, 'x-bct-display-name': 'RSVP Guest',
      'x-bct-event-slug': slug, 'x-bct-event-title': 'RSVP Test', 'x-bct-starts-at': settings.startsAt, 'x-bct-ends-at': settings.endsAt,
      'x-bct-read-only-at': new Date(Date.now() + 172800000).toISOString(),
    } }));
    expect(response.status).toBe(101);
    const socket = response.webSocket!;
    socket.accept();
    const closed = new Promise<number>(resolve => socket.addEventListener('close', event => resolve(event.code), { once: true }));
    expect((await configure({ roomAccess: false })).status).toBe(200);
    expect(await closed).toBe(4003);
    expect(await readAttendeeRoomAccess(env.DB, claim.cookie, slug)).toBeNull();
  });
  it('uses interest for an undated event without changing its paid ticket tiers', async () => {
    await env.DB.prepare('DELETE FROM event_registration_settings WHERE event_slug = ?').bind(slug).run();
    await env.DB.prepare("UPDATE curated_event_records SET schedule_status = 'coming_soon' WHERE slug = ?").bind(slug).run();
    expect((await registrationSettings(env.DB, slug))?.mode).toBe('interest');
    const pending = await access('rsvp-undated@example.com');
    expect((await claimRegistration(env.DB, pending.token)).registration?.status).toBe('interested');
  });
});

it('allows explicitly enabled undated RSVP without exceeding capacity or unlocking other undated events', async () => {
  await env.DB.prepare("UPDATE curated_event_records SET schedule_status='coming_soon' WHERE slug=?").bind(slug).run();
  const input = (email: string) => ({eventSlug:slug,email,guestName:'October Guest',phone:'',partySize:1});
  await expect(requestRegistration(env.DB,input('blocked@example.com'),origin,true)).rejects.toThrow('not open');
  await env.DB.prepare('UPDATE event_registration_settings SET allow_undated_rsvp=1,capacity=1 WHERE event_slug=?').bind(slug).run();
  try {
    await Promise.all([
      requestRegistration(env.DB,input('october-one@example.com'),origin,true),
      requestRegistration(env.DB,input('october-two@example.com'),origin,true),
    ]);
    const counts = await env.DB.prepare('SELECT status,SUM(party_size) AS guests FROM event_registrations WHERE event_slug=? GROUP BY status').bind(slug).all<{status:string;guests:number}>();
    expect(counts.results.find(r=>r.status==='confirmed')?.guests).toBe(1);
    expect(counts.results.find(r=>r.status==='waitlisted')?.guests).toBe(1);
    expect((await configure({capacity:2})).status).toBe(200);
    await env.DB.prepare('UPDATE event_registration_settings SET accepting=0 WHERE event_slug=?').bind(slug).run();
    await expect(requestRegistration(env.DB,input('closed@example.com'),origin,true)).rejects.toThrow('not open');
  } finally {
    await env.DB.prepare('UPDATE event_registration_settings SET allow_undated_rsvp=0,accepting=1 WHERE event_slug=?').bind(slug).run();
  }
});

it('binds only a new RSVP to its originating session and never grants access to a duplicate email submission', async () => {
  await configure({approvalRequired:true});
  const input={eventSlug:slug,email:'device-owned@example.com',guestName:'Device Guest',phone:'',partySize:1,acceptedTerms:true};
  const first=await signup(req('/api/registrations',input));
  const cookie=first.headers.get('set-cookie')!;
  expect(cookie).toContain('HttpOnly');
  const reg=await env.DB.prepare('SELECT id,attendee_id AS attendeeId,verified_at AS verified FROM event_registrations WHERE normalized_email=?').bind(input.email).first<{id:string;attendeeId:string;verified:null}>();
  expect(reg?.verified).toBeNull();
  const other=await signup(req('/api/registrations',{...input,email:'separate-device-email@example.com'},cookie));
  const otherIdentity=await readAttendeeIdentity(env.DB,other.headers.get('set-cookie'));
  expect(otherIdentity?.normalizedEmail).toBe('separate-device-email@example.com');
  expect(otherIdentity?.attendeeId).not.toBe(reg!.attendeeId);
  const duplicate=await signup(req('/api/registrations',input));
  expect(duplicate.headers.get('set-cookie')).toBeNull();
  expect(await duplicate.json()).toMatchObject({canManage:false});
  expect((await signup(req('/api/registrations',input,cookie))).headers.get('set-cookie')).toBeNull();
  const before=await (await passes(req('/api/customer/tickets',{},cookie))).json() as {orders:unknown[]};
  expect(before.orders).toHaveLength(0);
  await processRegistrations(env,origin);
  expect(await env.DB.prepare("SELECT id FROM delivery_events WHERE recipient=? AND kind='registration_update'").bind(input.email).first()).toBeNull();
  await hostAction(req('/api/admin/registrations',{eventSlug:slug,action:'approve',id:reg!.id},await owner()));
  const wallet=await (await passes(req('/api/customer/tickets',{},cookie))).json() as {orders:Array<{tickets:Array<{qrPayload:string}>}>};
  expect(wallet.orders[0].tickets[0].qrPayload).toBeTruthy();
  await processRegistrations(env,origin);
  expect(await env.DB.prepare("SELECT url FROM attendee_notifications WHERE attendee_id=? AND kind='registration_update'").bind(reg!.attendeeId).first()).toEqual({url:`/my-nights/${slug}?view=passes`});
  // Inbox recovery moves only this registration's passes to the verified owner.
  const grant=await access(input.email);
  const verified=await claimRegistration(env.DB,grant.token);
  expect(verified.registration?.attendeeId).not.toBe(reg!.attendeeId);
  expect((await (await passes(req('/api/customer/tickets',{},verified.cookie))).json() as {orders:unknown[]}).orders).toHaveLength(1);
  expect((await (await passes(req('/api/customer/tickets',{},cookie))).json() as {orders:unknown[]}).orders).toHaveLength(0);
});

it('keeps verified ownership when inbox recovery races host approval', async () => {
  await configure({approvalRequired:true});
  const input={eventSlug:slug,email:'approval-recovery-race@example.com',guestName:'Racing Guest',phone:'',partySize:1,acceptedTerms:true};
  const submitted=await signup(req('/api/registrations',input));
  const deviceCookie=submitted.headers.get('set-cookie')!;
  const grant=await access(input.email),hostCookie=await owner();
  const [verified,approved]=await Promise.all([
    claimRegistration(env.DB,grant.token),
    hostAction(req('/api/admin/registrations',{eventSlug:slug,action:'approve',id:grant.id},hostCookie)),
  ]);
  expect(approved.status).toBe(200);
  const current=await readRegistration(env.DB,grant.id);
  expect(current?.status).toBe('confirmed');
  expect(await env.DB.prepare('SELECT attendee_id AS owner FROM ticket_assignments WHERE ticket_id IN (SELECT id FROM tickets WHERE order_id=?)').bind(`rsvp_${grant.id}`).first()).toEqual({owner:current!.attendeeId});
  expect((await (await passes(req('/api/customer/tickets',{},verified.cookie))).json() as {orders:unknown[]}).orders).toHaveLength(1);
  expect((await (await passes(req('/api/customer/tickets',{},deviceCookie))).json() as {orders:unknown[]}).orders).toHaveLength(0);
});


it('rejects a new RSVP when archive wins after its initial settings read', async () => {
  const batch=env.DB.batch.bind(env.DB);
  const intercepted=vi.spyOn(env.DB,'batch').mockImplementationOnce(async statements=>{
    await env.DB.prepare('UPDATE curated_event_records SET archived_at=? WHERE slug=?').bind(new Date().toISOString(),slug).run();
    return batch(statements);
  });
  try {
    await expect(requestRegistration(env.DB,{eventSlug:slug,email:'archive-race@example.com',guestName:'Guest',phone:'',partySize:1},origin)).rejects.toThrow('Registration could not be saved');
    expect(await env.DB.prepare('SELECT 1 FROM event_registrations WHERE event_slug=?').bind(slug).first()).toBeNull();
  } finally { intercepted.mockRestore(); await env.DB.prepare('UPDATE curated_event_records SET archived_at=NULL WHERE slug=?').bind(slug).run(); }
});

it('emails CINCO confirmed guests with passes and directions even when push succeeds, without approving pending RSVPs',async()=>{
  const eventSlug='puro-exceso-20261024';
  const map='https://maps.app.goo.gl/TKsDxu5i1HByJQs86?g_st=ic';
  const now=new Date().toISOString();
  await env.DB.prepare(`INSERT INTO curated_event_records(id,submission_id,slug,title,venue,venue_map_url,area,starts_at,ends_at,vibe,price_from_minor,capacity,image_url,curation_note,status,created_at,updated_at)
    SELECT ?,?,?, 'CINCO PURO EXCESO',venue,?,area,starts_at,ends_at,vibe,0,200,image_url,curation_note,'published',?,? FROM curated_event_records WHERE slug=?`)
    .bind(crypto.randomUUID(),crypto.randomUUID(),eventSlug,map,now,now,slug).run();
  await env.DB.prepare("INSERT INTO event_registration_settings(event_slug,mode,capacity,max_party_size,approval_required,updated_at) VALUES(?,'rsvp',200,2,1,?)").bind(eventSlug,now).run();
  const email='cinco-confirmed@example.com';
  await requestRegistration(env.DB,{eventSlug,email,guestName:'Cinco Guest',phone:'',partySize:2},origin);
  const accessEmail=await env.DB.prepare("SELECT payload_json AS payload FROM delivery_events WHERE kind='registration_access' AND recipient=? ORDER BY created_at DESC LIMIT 1").bind(email).first<{payload:string}>();
  const token=(JSON.parse(accessEmail!.payload).text as string).match(/#token=([^\s]+)/)![1];
  const claimed=await claimRegistration(env.DB,token);
  const id=claimed.registration!.id;
  await processRegistrations(env,origin,id);
  expect((await readRegistration(env.DB,id))?.status).toBe('requested');
  expect(await env.DB.prepare("SELECT id FROM delivery_events WHERE kind='registration_update' AND recipient=?").bind(email).first()).toBeNull();
  expect((await hostAction(req('/api/admin/registrations',{eventSlug,action:'approve',id},await owner()))).status).toBe(200);
  const originalOrder=(await readRegistration(env.DB,id))!.orderId;
  const notificationModule=await import('../lib/notifications');
  vi.spyOn(notificationModule,'confirmationNotice').mockResolvedValue(1);
  await processRegistrations(env,origin,id);
  await processRegistrations(env,origin,id);
  const messages=await env.DB.prepare("SELECT payload_json AS payload FROM delivery_events WHERE kind='registration_update' AND recipient=?").bind(email).all<{payload:string}>();
  expect(messages.results).toHaveLength(1);
  const payload=JSON.parse(messages.results[0].payload);
  expect(payload.subject).toBe('CINCO PURO EXCESO · RSVP confirmed');
  expect(payload.text).toContain('We’ve confirmed 2 places for you. No payment required.');
  expect(payload.text).toContain(`/my-nights/${eventSlug}?view=passes`);
  expect(payload.text).toContain(`Directions: ${map}`);
  expect(payload.html).toContain(`href="${map}"`);
  expect(payload.html).toContain('Get directions');
  expect((await readRegistration(env.DB,id))!.orderId).toBe(originalOrder);
  const wallet=await (await passes(req('/api/customer/tickets',{},claimed.cookie))).json() as {orders:Array<{tickets:unknown[]}>};
  expect(wallet.orders[0].tickets).toHaveLength(2);
});

it('preserves existing approved RSVP passes and Room access through cross-browser inbox recovery', async () => {
  await configure({approvalRequired:true,roomAccess:true,capacity:200,maxPartySize:1});
  const input={eventSlug:slug,email:'diagnosis@example.com',guestName:'Diagnostic Guest',phone:'',partySize:1,acceptedTerms:true};
  const submitted=await signup(req('/api/registrations',input));
  const cookie=submitted.headers.get('set-cookie')!.split(';')[0];
  const reg=await env.DB.prepare('SELECT id FROM event_registrations WHERE normalized_email=?').bind(input.email).first<{id:string}>();
  const {GET:registrationList}=await import('../app/api/customer/registrations/route');
  const scopedRequest=(query:string,session=cookie)=>new Request(origin+'/api/customer/registrations?eventSlug='+encodeURIComponent(query),{headers:{cookie:session}});
  const requested=await (await registrationList(scopedRequest(slug))).json() as {registrations:Array<{status:string;eventSlug:string}>};
  expect(requested.registrations).toEqual([expect.objectContaining({status:'requested',eventSlug:slug})]);
  expect(await (await registrationList(scopedRequest('unrelated-event'))).json()).toEqual({registrations:[]});
  expect((await registrationList(scopedRequest(slug,''))).status).toBe(401);
  expect((await hostAction(req('/api/admin/registrations',{eventSlug:slug,action:'approve',id:reg!.id},await owner()))).status).toBe(200);
  expect(await (await registrationList(scopedRequest(slug))).json()).toMatchObject({registrations:[{status:'confirmed',eventSlug:slug,roomAccess:1}]});
  const wallet=await (await passes(req('/api/customer/tickets',{},cookie))).json() as {orders:Array<{roomAccess:boolean;tickets:Array<{qrPayload:string}>}>};
  expect(wallet.orders[0].roomAccess).toBe(true);
  expect(wallet.orders[0].tickets[0].qrPayload).toBeTruthy();
  const {GET:experience}=await import('../app/api/customer/experience/[slug]/route');
  const {GET:roomAccess}=await import('../app/api/rooms/[slug]/access/route');
  const get=(path:string)=>new Request(origin+path,{headers:{cookie}});
  expect((await experience(get('/api/customer/experience/'+slug),{params:Promise.resolve({slug})})).status).toBe(200);
  const room=await roomAccess(get('/api/rooms/'+slug+'/access'),{params:Promise.resolve({slug})});
  expect(room.status).toBe(200);
  expect(await room.json()).toMatchObject({allowed:true,room:{readOnly:false}});
  const feed=await (await nights(get('/api/customer/my-nights'))).json() as {nights:Array<{eventSlug:string;roomAccess:boolean;ticketCount:number}>};
  expect(feed.nights.find(n=>n.eventSlug===slug)).toMatchObject({roomAccess:true,ticketCount:1});
  // The approval link opened without the signup cookie must require inbox proof.
  expect((await experience(new Request(origin+'/api/customer/experience/'+slug),{params:Promise.resolve({slug})})).status).toBe(401);
  const original=await env.DB.prepare('SELECT t.id,c.token FROM tickets t JOIN ticket_gate_credentials c ON c.ticket_id=t.id WHERE t.order_id=?').bind(`rsvp_${reg!.id}`).first();
  expect((await recovery(req('/api/customer/recovery',{email:input.email}))).status).toBe(202);
  const delivery=await env.DB.prepare("SELECT payload_json AS payload FROM delivery_events WHERE recipient=? AND kind='ticket_recovery' ORDER BY created_at DESC LIMIT 1").bind(input.email).first<{payload:string}>();
  const token=(JSON.parse(delivery!.payload).text as string).match(/claim\?token=([^\s]+)/)![1];
  const grant=await env.DB.prepare('SELECT created_at AS created,expires_at AS expires FROM attendee_recovery_grants WHERE normalized_email=? ORDER BY created_at DESC LIMIT 1').bind(input.email).first<{created:string;expires:string}>();
  expect(Date.parse(grant!.expires)-Date.parse(grant!.created)).toBe(20*60*1000);
  const {POST:claimRecovery}=await import('../app/api/customer/recovery/claim/route');
  const claimed=await claimRecovery(req('/api/customer/recovery/claim',{token}));
  expect(claimed.status).toBe(200);
  expect(await claimed.json()).toEqual({redirectTo:`/my-nights/${slug}?view=passes&recovered=1`});
  const recoveredCookie=claimed.headers.get('set-cookie')!.split(';')[0];
  const recoveredWallet=await (await passes(req('/api/customer/tickets',{},recoveredCookie))).json() as {orders:Array<{roomAccess:boolean;tickets:Array<{qrPayload:string}>}>};
  expect(recoveredWallet.orders[0].tickets[0].qrPayload).toBe(wallet.orders[0].tickets[0].qrPayload);
  expect(recoveredWallet.orders[0].roomAccess).toBe(true);
  expect(await env.DB.prepare('SELECT t.id,c.token FROM tickets t JOIN ticket_gate_credentials c ON c.ticket_id=t.id WHERE t.order_id=?').bind(`rsvp_${reg!.id}`).first()).toEqual(original);
  expect((await roomAccess(new Request(origin+'/api/rooms/'+slug+'/access',{headers:{cookie:recoveredCookie}}),{params:Promise.resolve({slug})})).status).toBe(200);
  expect((await claimRecovery(req('/api/customer/recovery/claim',{token}))).status).toBe(400);
  // A voided-only recovery remains on booking history, not the active pass hub.
  await env.DB.prepare("UPDATE tickets SET status='voided' WHERE order_id=?").bind(`rsvp_${reg!.id}`).run();
  const {issueRecoveryGrant}=await import('../lib/email-delivery');
  await issueRecoveryGrant({db:env.DB,normalizedEmail:input.email,origin,kind:'ticket_recovery',deliveryId:'voided-only-recovery-test'});
  const historyDelivery=await env.DB.prepare("SELECT payload_json AS payload FROM delivery_events WHERE id='voided-only-recovery-test'").first<{payload:string}>();
  const historyToken=(JSON.parse(historyDelivery!.payload).text as string).match(/claim\?token=([^\s]+)/)![1];
  const historyClaim=await claimRecovery(req('/api/customer/recovery/claim',{token:historyToken,redirectTo:'https://example.invalid/'}));
  expect(await historyClaim.json()).toEqual({redirectTo:'/my-nights?recovered=1'});
});

it('closes an opening RSVP allocation early without changing issued passes or paid tier capacity', async () => {
  const eventSlug = 'rsvp-early-close-' + crypto.randomUUID(), now = new Date().toISOString(), tierId = eventSlug + '-ga';
  await env.DB.prepare(`INSERT INTO curated_event_records (id,submission_id,slug,title,venue,area,starts_at,ends_at,vibe,price_from_minor,capacity,event_state,image_url,curation_note,status,published_at,created_at,updated_at,schedule_status)
    SELECT ?,?,?,title,venue,area,starts_at,ends_at,vibe,0,7,'on_sale',image_url,curation_note,'published',?,?,?,'confirmed' FROM curated_event_records WHERE slug=?`)
    .bind(eventSlug,eventSlug,eventSlug,now,now,now,slug).run();
  await env.DB.prepare("INSERT INTO event_registration_settings(event_slug,mode,capacity,max_party_size,approval_required,room_access,accepting,free_then_paid_limit,updated_at) VALUES (?,'rsvp',3,1,0,1,1,3,?)").bind(eventSlug,now).run();
  await env.DB.prepare(`INSERT INTO event_ticket_tiers (id,event_slug,code,name,description,price_minor,admissions_per_unit,capacity_admissions,max_units_per_order,status,sort_order,created_at,updated_at)
    VALUES (?,?,'early-bird','Early Bird','',20000,1,4,4,'available',0,?,?)`).bind(tierId,eventSlug,now,now).run();
  const book = (email:string) => requestRegistration(env.DB,{eventSlug,email,guestName:'Early Guest',phone:'',partySize:1},origin,true);
  const first = await book('early-close-first@example.com');
  const second = await book('early-close-second@example.com');
  expect(first.cookie).toBeTruthy(); expect(second.cookie).toBeTruthy();
  const wallet = async (cookie:string) => (await (await passes(req('/api/customer/tickets',{},cookie))).json() as {orders:Array<{roomAccess:boolean; tickets:Array<{qrPayload:string}>}>}).orders;
  const before = await wallet(first.cookie!);
  expect(before[0].roomAccess).toBe(true); expect(before[0].tickets).toHaveLength(1);
  const tier = () => env.DB.prepare('SELECT price_minor,capacity_admissions,status FROM event_ticket_tiers WHERE id=?').bind(tierId).first();
  const oldTier = await tier();
  const cookie = await owner();
  const close = (expectedConfirmed:number, session=cookie) => hostAction(req('/api/admin/registrations',{eventSlug,action:'close_free_opening',expectedConfirmed},session));
  // Scoped authentication and the exact count are mandatory.
  expect((await close(2,'')).status).toBe(403);
  expect((await close(1)).status).toBe(409);
  expect((await registrationSettings(env.DB,eventSlug))?.mode).toBe('rsvp');
  // Reproduce a deliberate pause before the early paid switch.
  await env.DB.prepare('UPDATE event_registration_settings SET accepting=0 WHERE event_slug=?').bind(eventSlug).run();
  expect((await close(2)).status).toBe(200);
  const saved=(await registrationSettings(env.DB,eventSlug))!;
  expect(saved).toMatchObject({mode:'paid',accepting:1,freeThenPaidLimit:2,capacity:4,roomAccess:1});
  expect(registrationsOpen(saved)).toBe(true);
  expect(await tier()).toEqual(oldTier);
  expect(await env.DB.prepare('SELECT price_from_minor FROM curated_event_records WHERE slug=?').bind(eventSlug).first()).toEqual({price_from_minor:20000});
  const after=await wallet(first.cookie!);
  expect(after[0].tickets[0].qrPayload).toBe(before[0].tickets[0].qrPayload);
  expect(after[0].roomAccess).toBe(true);
  expect((await wallet(second.cookie!))[0].tickets).toHaveLength(1);
  await expect(book('early-close-third@example.com')).rejects.toThrow();
  expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM event_registrations WHERE event_slug=? AND status='confirmed'").bind(eventSlug).first()).toEqual({count:2});
  expect((await close(2)).status).toBe(409);
  expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM operational_audit_events WHERE target_id=? AND action='registrations.close_free_opening' AND outcome='success'").bind(eventSlug).first()).toEqual({count:1});
});
