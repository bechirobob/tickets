import { env } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { hashToken } from '../lib/attendee-auth';
import { GET, POST } from '../app/api/customer/notifications/subscription/route';
const origin = 'https://tickets.becoreops.com';
async function fixture() {
  const id = crypto.randomUUID(), token = crypto.randomUUID(), now = new Date().toISOString();
  const slug = `updates-${id}`, future = new Date(Date.now() + 86_400_000).toISOString();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO curated_event_records (id,submission_id,slug,title,venue,area,starts_at,ends_at,vibe,price_from_minor,capacity,event_state,image_url,curation_note,status,published_at,created_at,updated_at)
      SELECT ?,?,?,title,venue,area,?,?,vibe,price_from_minor,capacity,'on_sale',image_url,curation_note,'published',?,?,? FROM curated_event_records WHERE slug='after-dark-osu'`).bind(id,id,slug,now,future,now,now,now),
    env.DB.prepare(`INSERT INTO attendee_profiles(id,normalized_email,display_name,status,created_at,updated_at) VALUES(?,?,'Private Guest','active',?,?)`).bind(id,`${id}@example.com`,now,now),
    env.DB.prepare(`INSERT INTO attendee_sessions(id,attendee_id,token_hash,expires_at,created_at,last_seen_at) VALUES(?,?,?,?,?,?)`).bind(id,id,await hashToken(token),future,now,now),
    env.DB.prepare(`INSERT INTO orders(id,reference,event_slug,quantity,face_amount_minor,booking_fee_minor,total_amount_minor,currency,customer_email,customer_phone,payment_channel,status,created_at,paid_at)
      VALUES(?,?,?,1,10000,0,10000,'GHS',?,'233000000000','card','paid',?,?)`).bind(id,id,slug,`${id}@example.com`,now,now),
    env.DB.prepare(`INSERT INTO tickets(id,order_id,event_slug,ticket_type,qr_token_hash,status,issued_at) VALUES(?,?,?,'general',?,'issued',?)`).bind(id,id,slug,id,now),
    env.DB.prepare(`INSERT INTO ticket_assignments(ticket_id,attendee_id,assigned_by,status,assigned_at) VALUES(?,?,'fixture','active',?)`).bind(id,id,now),
  ]);
  return { id, slug, now, future, cookie: `bct_attendee=${token}` };
}

const path = '/api/customer/notifications/subscription';
type Guest = Awaited<ReturnType<typeof fixture>>;
const endpointFor = (f: Guest) => `https://fcm.googleapis.com/fcm/send/${f.id}`;
async function config(f: Guest, endpoint = endpointFor(f), attendeeId = f.id) {
  const params = new URLSearchParams({ endpoint, roomOptInEvent: f.slug, roomOptInAttendeeId: attendeeId });
  const response = await GET(new Request(origin+path+'?'+params, {headers:{cookie:f.cookie}}));
  expect(response.status).toBe(200);
  return response.json();
}
async function withKeys<T>(fn: (keys: {p256dh:string;auth:string}) => Promise<T>) {
  const old = { VAPID_PUBLIC_KEY:env.VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY:env.VAPID_PRIVATE_KEY, VAPID_SUBJECT:env.VAPID_SUBJECT };
  const pair = await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  const encode = (value: Uint8Array) => btoa(String.fromCharCode(...value)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/u,'');
  const keys = {p256dh:encode(new Uint8Array(await crypto.subtle.exportKey('raw',pair.publicKey))),auth:encode(crypto.getRandomValues(new Uint8Array(16)))};
  Object.assign(env,{VAPID_PUBLIC_KEY:keys.p256dh,VAPID_PRIVATE_KEY:(await crypto.subtle.exportKey('jwk',pair.privateKey)).d!,VAPID_SUBJECT:'mailto:test@example.com'});
  try { return await fn(keys); } finally { Object.assign(env,old); }
}
function save(f: Guest, keys: {p256dh:string;auth:string}, flags: Record<string,unknown>, endpoint = endpointFor(f)) {
  return POST(new Request(origin + path,{method:'POST',headers:{cookie:f.cookie,origin,'content-type':'application/json'},body:JSON.stringify({endpoint,keys,...flags})}));
}
const optIn = (f: Guest) => ({roomOptInEvent:f.slug,roomOptInAttendeeId:f.id,roomUpdates:true});
it('only enables Room alerts after verified paid and eligible admission and preserves other device flags', async () => withKeys(async keys => {
  const f = await fixture();
  expect(await config(f)).toMatchObject({roomOptInEligible:true,deviceSubscribed:false,deviceRevoked:false});
  expect((await save(f,keys,{confirmationUpdates:true,hostUpdates:false})).status).toBe(201);
  expect((await save(f,keys,optIn(f))).status).toBe(201);
  expect((await save(f,keys,optIn(f))).status).toBe(201);
  expect(await config(f)).toMatchObject({roomOptInEligible:true,deviceSubscribed:true,roomUpdates:true,confirmationUpdates:true,hostUpdates:false});
  expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM push_subscriptions WHERE attendee_id=?').bind(f.id).first()).toEqual({count:1});
  const foreign = await fixture();
  expect((await save(foreign,keys,optIn(foreign),endpointFor(f))).status).toBe(409);
  expect(await config(f,endpointFor(f),foreign.id)).toMatchObject({roomOptInEligible:false});
}));
it.each([
  "UPDATE orders SET status='part_paid' WHERE id=?",
  "UPDATE tickets SET status='voided' WHERE id=?",
  "UPDATE ticket_assignments SET status='revoked' WHERE attendee_id=?",
  "UPDATE curated_event_records SET event_state='cancelled' WHERE id=?",
  "UPDATE curated_event_records SET ends_at='2020-01-01T00:00:00Z' WHERE id=?",
  "UPDATE curated_event_records SET archived_at='2020-01-01T00:00:00Z' WHERE id=?",
])('denies an ineligible or stale ticket: %s', async sql => withKeys(async keys => {
  const f=await fixture();
  expect(await config(f)).toMatchObject({roomOptInEligible:true});
  await env.DB.prepare(sql).bind(f.id).run();
  expect(await config(f)).toMatchObject({roomOptInEligible:false});
  expect((await save(f,keys,optIn(f))).status).toBe(409);
  expect(await env.DB.prepare('SELECT COUNT(*) AS count FROM push_subscriptions WHERE attendee_id=?').bind(f.id).first()).toEqual({count:0});
}));
it('leaves a muted or opted-out event and revoked endpoint untouched', async () => withKeys(async keys => {
  const f=await fixture();
  await env.DB.prepare('INSERT INTO notification_preferences(attendee_id,event_slug,room_messages,host_updates,muted_until,updated_at) VALUES(?,?,1,1,?,?)').bind(f.id,f.slug,f.future,f.now).run();
  expect(await config(f)).toMatchObject({roomOptInEligible:false});
  expect((await save(f,keys,optIn(f))).status).toBe(409);
  await env.DB.prepare('UPDATE notification_preferences SET muted_until=NULL,room_messages=0 WHERE attendee_id=?').bind(f.id).run();
  expect(await config(f)).toMatchObject({roomOptInEligible:false});
  expect((await save(f,keys,optIn(f))).status).toBe(409);
  await env.DB.prepare('UPDATE notification_preferences SET room_messages=1 WHERE attendee_id=?').bind(f.id).run();
  expect((await save(f,keys,{confirmationUpdates:true,hostUpdates:false})).status).toBe(201);
  await env.DB.prepare('UPDATE push_subscriptions SET revoked_at=? WHERE endpoint=?').bind(f.now,endpointFor(f)).run();
  expect(await config(f)).toMatchObject({deviceSubscribed:false,deviceRevoked:true});
  expect((await save(f,keys,optIn(f))).status).toBe(409);
  expect(await env.DB.prepare('SELECT revoked_at,room_updates FROM push_subscriptions WHERE endpoint=?').bind(endpointFor(f)).first()).toEqual({revoked_at:f.now,room_updates:0});
}));
