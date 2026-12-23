import { SHUKO_2000S, shukoSalesWithOpenEnd } from './shuko-launch';
import { preparePlatformAnnouncementChoice, bindPlatformAnnouncementVerification, prepareActivatePlatformAnnouncementVerification } from './platform-announcements';
import { deliverConfirmation } from './confirmation-delivery';
import type { AttendeeIdentity } from './attendee-auth';
import { customerEmail, emailEvent, emailParagraph, emailFlyer, emailGreeting, emailHostLine } from "./customer-email";
import { rememberEventContact, notifyRegistrationHosts } from './event-audience';
import { attendeeCookieHeader, attendeeSessionExpiry, createSecureToken, hashToken } from './attendee-auth';
import { createGateToken, hashGateToken } from './gate-pass';
import { sendEmail } from './email-delivery';
import { recordPolicyConsents } from './policies';
import { findPrimaryHost } from './event-experience';

export type RegistrationMode = 'paid' | 'rsvp' | 'interest';
export type RegistrationSettings = { eventSlug: string; title: string; venue?: string; venueMapUrl?: string | null; area?: string; imageUrl?: string | null; imageContentType?: string | null; publicArtwork?: number; scheduleLabel?: string | null; mode: RegistrationMode; capacity: number; maxPartySize: number; approvalRequired: number; roomAccess: number; scheduleStatus: string; startsAt: string; endsAt: string; eventState: string; publication: string; accepting?: number; opensAt?: string | null; closesAt?: string | null; notifyHost?: number; freeThenPaidLimit?: number; allowUndatedRsvp?: number };
export type Registration = { id: string; eventSlug: string; email: string; guestName: string; phone: string; partySize: number; kind: string; status: string; attendeeId: string | null; orderId: string | null; version: number; eventSignature: string | null };
const fields = `id, event_slug AS eventSlug, normalized_email AS email, guest_name AS guestName, phone, party_size AS partySize, kind, status, attendee_id AS attendeeId, order_id AS orderId, version, event_signature AS eventSignature`;
const timestamp = () => new Date().toISOString();
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;');
export async function registrationSettings(db: D1Database, slug: string) {
  return db.prepare(`SELECT e.slug AS eventSlug, e.title, e.venue, e.venue_map_url AS venueMapUrl, e.area, e.image_url AS imageUrl,
    (e.is_test_event=0 AND (e.status='published' OR (e.status='scheduled' AND e.scheduled_publish_at<=?))) AS publicArtwork,
    (SELECT poster_content_type FROM party_submissions WHERE id=e.submission_id) AS imageContentType, e.schedule_label AS scheduleLabel, e.schedule_status AS scheduleStatus, e.starts_at AS startsAt, e.ends_at AS endsAt, e.event_state AS eventState, e.status AS publication,
    COALESCE(s.mode, CASE WHEN e.schedule_status = 'coming_soon' THEN 'interest' ELSE 'paid' END) AS mode,
    COALESCE(s.capacity, 0) AS capacity, COALESCE(NULLIF(s.free_then_paid_limit,0),CASE WHEN e.slug='shuko-clubhouse-2000s-night' THEN 50 ELSE 0 END) AS freeThenPaidLimit, COALESCE(s.max_party_size, 1) AS maxPartySize,
    COALESCE(s.approval_required, 0) AS approvalRequired, COALESCE(s.room_access, 0) AS roomAccess, CASE WHEN e.archived_at IS NULL THEN COALESCE(s.accepting,1) ELSE 0 END AS accepting, e.sales_open_at AS opensAt, s.closes_at AS closesAt, COALESCE(s.notify_host,1) AS notifyHost, COALESCE(s.allow_undated_rsvp,0) AS allowUndatedRsvp
    FROM curated_event_records e LEFT JOIN event_registration_settings s ON s.event_slug = e.slug WHERE e.slug = ? AND e.removed_at IS NULL`).bind(timestamp(), slug).first<RegistrationSettings>();
}
export function registrationStartConfirmed(settings: Pick<RegistrationSettings, 'scheduleStatus' | 'startsAt'>) {
  return ['confirmed', 'end_pending'].includes(settings.scheduleStatus) && Number.isFinite(Date.parse(settings.startsAt));
}
export function registrationScheduleReady(settings: RegistrationSettings) {
  return registrationStartConfirmed(settings) || (settings.scheduleStatus === 'coming_soon' && settings.allowUndatedRsvp === 1);
}
export function registrationsOpen(settings: RegistrationSettings) {
  return settings.accepting !== 0 && (!settings.opensAt || settings.opensAt <= timestamp()) && (!settings.closesAt || settings.closesAt > timestamp()) && settings.publication === 'published' && !['cancelled', 'postponed'].includes(settings.eventState)
    && (settings.mode === 'rsvp' ? registrationScheduleReady(settings) && (settings.scheduleStatus === 'coming_soon' || settings.startsAt > timestamp()) : settings.scheduleStatus === 'coming_soon' || settings.endsAt > timestamp());
}
export function registrationShareState(settings: RegistrationSettings | null) {
  if (!settings) return {ready:false,mode:'paid',reason:'Choose an available event.'};
  const mode=settings.mode;
  if (settings.publication !== 'published') return {ready:false,mode,reason:'Publish this event before sharing registration.'};
  if (['cancelled','postponed'].includes(settings.eventState)) return {ready:false,mode,reason:'Registration is unavailable while this event is cancelled or postponed.'};
  if (mode === 'rsvp' && !registrationScheduleReady(settings)) return {ready:false,mode,reason:'Confirm the event date and start time before opening RSVP.'};
  if (mode === 'paid' && settings.scheduleStatus !== 'confirmed' && !shukoSalesWithOpenEnd(settings.eventSlug,settings.scheduleStatus)) return {ready:false,mode,reason:'Confirm the event date and end time before opening paid registration.'};
  if (!registrationsOpen(settings)) return {ready:false,mode,reason:'Registration is closed. Check the opening switch, deadline and event date.'};
  return {ready:true,mode,reason:''};
}
function signature(s: RegistrationSettings) { return JSON.stringify([s.scheduleStatus, s.startsAt, s.endsAt, s.eventState, s.mode]); }
export async function readRegistration(db: D1Database, id: string) { return db.prepare(`SELECT ${fields} FROM event_registrations WHERE id = ?`).bind(id).first<Registration>(); }

async function prepareDirectClaim(db: D1Database, input: {email: string; phone: string; guestName: string}, now: string, newId: string, identity?: AttendeeIdentity | null) {
  const attendeeId = identity?.attendeeId ?? `rsvp_att_${crypto.randomUUID()}`;
  const token = createSecureToken();
  // Every write depends on this request's random ID, including duplicate submissions.
  const statements = identity ? [] : [
    db.prepare(`INSERT INTO attendee_profiles (id,normalized_email,phone,display_name,status,created_at,updated_at)
      SELECT ?,?,?,?,'active',?,? WHERE EXISTS (SELECT 1 FROM event_registrations WHERE id=?)`)
      .bind(attendeeId,input.email,input.phone,input.guestName.slice(0,50),now,now,newId),
    db.prepare(`INSERT INTO attendee_sessions (id,attendee_id,token_hash,expires_at,created_at,last_seen_at)
      SELECT ?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM event_registrations WHERE id=?)`)
      .bind(crypto.randomUUID(),attendeeId,await hashToken(token),attendeeSessionExpiry(),now,now,newId),
  ];
  statements.push(db.prepare('UPDATE event_registrations SET attendee_id=?,device_claimed_at=? WHERE id=? AND attendee_id IS NULL').bind(attendeeId,now,newId));
  return { statements, attendeeId, cookie: identity ? undefined : attendeeCookieHeader(token) };
}

export class FreePlacesTaken extends Error {
  constructor(limit: number) { super(`All ${limit} free spots are taken. Choose paid tickets instead.`); }
}

export async function requestRegistration(db: D1Database, input: { eventSlug: string; email: string; guestName: string; phone: string; partySize: number; announcementsOptIn?: boolean; platformAnnouncementsOptIn?: boolean; acquisitionSource?: string }, origin: string, directRsvp = false, identity?: AttendeeIdentity | null) {
  // Keep recovery tied to the email on this booking. A different booking email
  // receives its own scoped session, just as a new checkout claim does.
  if (identity?.normalizedEmail !== input.email) identity = null;
  const settings = await registrationSettings(db, input.eventSlug);
  const limit = settings?.freeThenPaidLimit ?? 0;
  const limited = limit > 0;
  if (limited && settings?.mode === 'paid' && registrationsOpen(settings)) throw new FreePlacesTaken(limit);
  if (!settings || !registrationsOpen(settings) || settings.mode === 'paid') throw new Error('Registration is not open for this event.');
  if (settings.mode === 'rsvp' && !registrationScheduleReady(settings)) throw new Error('RSVP opens when the event date is confirmed.');
  if (!Number.isInteger(input.partySize) || input.partySize < 1 || input.partySize > (settings.mode === 'interest' ? 1 : settings.maxPartySize)) throw new Error('Choose an allowed number of guests.');
  const now = timestamp();
  const newId = crypto.randomUUID();
  const ordinarySignup = () => db.prepare(`INSERT OR IGNORE INTO event_registrations (id, event_slug, normalized_email, guest_name, phone, party_size, kind, status, event_signature, created_at, updated_at, announcements_opt_in, acquisition_source)
    SELECT ?, ?, ?, ?, ?, ?, ?, 'unverified', ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM curated_event_records WHERE slug=? AND archived_at IS NULL AND removed_at IS NULL)`).bind(newId, input.eventSlug, input.email, input.guestName, input.phone, input.partySize, settings.mode, signature(settings), now, now, input.announcementsOptIn ? 1 : 0, input.acquisitionSource ?? 'untracked', input.eventSlug);
  // The opening allocation has no waitlist. Claim, assign, issue and switch sales
  // in a single serialized write so two guests cannot both take the last spot.
  if (limited && (!directRsvp || settings.mode !== 'rsvp' || settings.approvalRequired || input.partySize !== 1)) {
    throw new Error('One guest per free RSVP.');
  }
  const attendee = limited ? await prepareDirectClaim(db, input, now, newId, identity) : null;
  const signup = limited ? db.prepare(`INSERT OR IGNORE INTO event_registrations
      (id,event_slug,normalized_email,guest_name,phone,party_size,kind,status,event_signature,created_at,updated_at,announcements_opt_in,acquisition_source)
    SELECT ?,e.slug,?,?,?,1,'rsvp','waitlisted',?,?,?,?,?
    FROM curated_event_records e JOIN event_registration_settings s ON s.event_slug=e.slug
    WHERE e.slug=? AND e.status='published' AND e.archived_at IS NULL AND e.removed_at IS NULL
      AND e.event_state IN ('on_sale','rescheduled') AND e.starts_at>?
      AND e.schedule_status IN ('confirmed','end_pending') AND (e.sales_open_at IS NULL OR e.sales_open_at<=?)
      AND s.mode='rsvp' AND s.accepting=1 AND s.approval_required=0 AND s.max_party_size=1
      AND (s.closes_at IS NULL OR s.closes_at>?) AND s.capacity=? AND COALESCE(NULLIF(s.free_then_paid_limit,0),CASE WHEN e.slug='shuko-clubhouse-2000s-night' THEN 50 ELSE 0 END)=s.capacity
      AND (SELECT COALESCE(SUM(party_size),0) FROM event_registrations
           WHERE event_slug=e.slug AND status IN ('confirmed','waitlisted')) < s.capacity`)
    .bind(newId,input.email,input.guestName,input.phone,signature(settings),now,now,input.announcementsOptIn ? 1 : 0,
      input.acquisitionSource ?? 'untracked',input.eventSlug,now,now,now,limit) : ordinarySignup();
  const [inserted] = await db.batch([
    signup,
    ...(attendee?.statements ?? []),
    ...(limited ? await confirmationStatements(db, { id: newId, eventSlug: input.eventSlug, partySize: 1 }, now, limit) : []),
    ...(settings.mode === 'rsvp' ? preparePlatformAnnouncementChoice(db, { email: input.email, source: 'rsvp', sourceId: newId, optedIn: input.platformAnnouncementsOptIn === true, verifiedEmail: identity?.emailVerified === true }) : []),
  ]);
  const reg = await db.prepare(`SELECT ${fields} FROM event_registrations WHERE event_slug = ? AND normalized_email = ?`).bind(input.eventSlug, input.email).first<Registration>();
  if (limited && !reg && (await registrationSettings(db, input.eventSlug))?.mode === 'paid') throw new FreePlacesTaken(limit);
  if (!reg) throw new Error('Registration could not be saved. Try again.');
  await recordPolicyConsents({ db, subjectType: 'registration', subjectId: reg.id, actorEmail: input.email, policyKeys: ['purchase', 'privacy'] });
  if (directRsvp && settings.mode === 'rsvp') {
    // A new submission proves ownership only of this request, never of other
    // bookings under the typed email. A duplicate must not mint access.
    let cookie: string | undefined;
    if (inserted.meta.changes === 1 && reg.id === newId) {
      const claim = attendee ?? await prepareDirectClaim(db, input, now, newId, identity);
      if (!attendee) await db.batch(claim.statements);
      reg.attendeeId = claim.attendeeId;
      cookie = claim.cookie;
      if (limited && reg.status === 'confirmed') await queueConfirmation(newId);
    }
    if (!limited) {
      await db.prepare(`UPDATE event_registrations SET status = ?, version = version + 1, updated_at = ? WHERE id = ? AND status = 'unverified'`)
        .bind(settings.approvalRequired ? 'requested' : 'waitlisted', now, reg.id).run();
      await promoteRegistrations(db, reg.eventSlug);
    }
    const consent=await db.prepare('SELECT announcements_opt_in AS optedIn,created_at AS createdAt FROM event_registrations WHERE id=?').bind(reg.id).first<{optedIn:number;createdAt:string}>();
    await rememberEventContact(db,{eventSlug:reg.eventSlug,email:reg.email,guestName:reg.guestName,source:'rsvp',consentedAt:consent?.optedIn ? consent.createdAt : null});
    const current = await readRegistration(db, reg.id);
    if (current?.status === 'confirmed' && !current.orderId) await confirmRegistration(db, reg.id);
    if (current) await notifyRegistrationHosts(db, { eventSlug: reg.eventSlug, sourceId: reg.id, guestName: reg.guestName, status: current.status, guests: reg.partySize });
    if (current && inserted.meta.changes === 1 && input.platformAnnouncementsOptIn === true && identity?.emailVerified !== true) {
      // Optional proof must never turn a successful RSVP into a failed booking.
      try { await sendRegistrationAccess(db, current, settings.title, origin); }
      catch { console.error(JSON.stringify({ message: 'Optional announcement verification could not be queued' })); }
    }
    return { mode: settings.mode, cookie, canManage: Boolean(cookie || (identity && reg.attendeeId === identity.attendeeId)) };
  }
  await sendRegistrationAccess(db, reg, settings.title, origin);
  return { mode: settings.mode };
}
export async function sendRegistrationAccess(db: D1Database, reg: Registration, title: string, origin: string, confirmPlatformAnnouncements = false) {
  const recent = await db.prepare(`SELECT COUNT(*) AS count FROM registration_access_grants WHERE registration_id = ? AND created_at > ?`).bind(reg.id, new Date(Date.now() - 15 * 60000).toISOString()).first<{ count: number }>();
  if ((recent?.count ?? 0) >= 3) return;
  const token = createSecureToken(), grantId = crypto.randomUUID();
  await db.prepare(`INSERT INTO registration_access_grants (id, registration_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`)
    .bind(grantId, reg.id, await hashToken(token), new Date(Date.now() + 20 * 60000).toISOString(), timestamp()).run();
  const confirmsAnnouncements = await bindPlatformAnnouncementVerification(db, { email: reg.email, grantType: 'registration', grantId, ...(confirmPlatformAnnouncements ? { explicitPreference: true as const } : { sourceId: reg.id }) });
  const url = `${origin}/rsvp/access#token=${encodeURIComponent(token)}`;
  const optionalUpdates = confirmsAnnouncements && reg.kind === 'rsvp' && reg.status !== 'unverified';
  const subject = optionalUpdates ? "Confirm your BeCore Tickets email updates" : `Confirm your email · ${title}`;
  const announcementDisclosure = confirmsAnnouncements && !optionalUpdates ? "Confirming this link also confirms the BeCore Tickets email updates you chose. You can unsubscribe at any time." : "";
  const intro = optionalUpdates
    ? "Your RSVP is already saved. Confirm the BeCore Tickets email updates you chose. Email updates are optional and aren’t needed for your RSVP."
    : "Confirm this is your email to continue your registration. One tap, then back to the plan.";
  const note = optionalUpdates
    ? "This private link expires in 20 minutes. You can unsubscribe at any time. If you did not request these updates, you can ignore this email."
    : "This private link expires in 20 minutes. A place is only reserved after your RSVP is confirmed. If you did not request this, you can ignore it.";
  const text = optionalUpdates
    ? `Hi ${reg.guestName.trim() || 'there'},\n\n${intro}\n\n${title}\n${url}\n\n${note}`
    : `Hi ${reg.guestName.trim() || 'there'},\n\nConfirm your email to view your registration for ${title}. One tap, then back to the plan:\n${url}\n\nThis link expires in 20 minutes. A place is only reserved after your RSVP is confirmed. If you did not request this, you can ignore it.${announcementDisclosure ? `\n\n${announcementDisclosure}` : ""}`;
  const html = customerEmail({
    title: "One quick check.",
    preheader: optionalUpdates ? "Your RSVP is saved. Confirm the optional BeCore Tickets updates you chose." : `Confirm your email to continue with ${title}.`,
    body: emailParagraph(`${emailGreeting(reg.guestName)} ${intro}`) + emailEvent({ title }) + (announcementDisclosure ? emailParagraph(announcementDisclosure) : ""),
    action: { label: "Confirm my email", url },
    note,
  });
  await sendEmail({ db, kind: 'registration_access', recipient: reg.email, subject, text, html, idempotencyKey: `registration-access/${await hashToken(token)}` });
}

// Capacity is reserved atomically, including guests who have not verified an
// email. Passes require a verified inbox or proof of the original submission.
// A unique order and deterministic ticket IDs make retries harmless.
export async function confirmRegistration(db: D1Database, id: string) {
  const reg = await readRegistration(db, id);
  if (!reg) return false;
  const openingLimit = (await registrationSettings(db, reg.eventSlug))?.freeThenPaidLimit ?? 0;
  const [changed] = await db.batch(await confirmationStatements(db, reg, timestamp(), openingLimit));
  if (changed.meta.changes === 1) await queueConfirmation(id);
  return changed.meta.changes === 1;
}

async function queueConfirmation(id: string) {
  const { env } = await import('cloudflare:workers');
  try { await env.EMAIL_DELIVERY_QUEUE?.send({ deliveryId: `registration-confirmation:${id}` }); }
  catch { console.error(JSON.stringify({ message: 'RSVP confirmation awaits scheduled retry', registrationId: id })); }
}

async function confirmationStatements(db: D1Database, reg: Pick<Registration, 'id' | 'eventSlug' | 'partySize'>, now: string, openingLimit=0) {
  const { id } = reg;
  const orderId = `rsvp_${reg.id}`;
  const confirmed = `EXISTS (SELECT 1 FROM event_registrations WHERE id = ? AND status = 'confirmed' AND attendee_id IS NOT NULL AND (verified_at IS NOT NULL OR device_claimed_at IS NOT NULL))`;
  const statements = [db.prepare(`UPDATE event_registrations SET status = 'confirmed', version = version + 1, updated_at = ?
    WHERE id = ? AND kind = 'rsvp' AND status = 'waitlisted'
    AND EXISTS (SELECT 1 FROM event_registration_settings s JOIN curated_event_records e ON e.slug = s.event_slug
      WHERE s.event_slug = event_registrations.event_slug AND s.mode = 'rsvp' AND e.status = 'published' AND e.archived_at IS NULL AND ((e.schedule_status IN ('confirmed', 'end_pending') AND e.starts_at > ?) OR (e.schedule_status = 'coming_soon' AND s.allow_undated_rsvp = 1))
      AND e.event_state IN ('on_sale', 'sold_out', 'rescheduled')
      AND (s.approval_required = 0 OR event_registrations.approved_at IS NOT NULL)
      AND event_registrations.party_size <= s.max_party_size
      AND (SELECT COALESCE(SUM(party_size), 0) FROM event_registrations r WHERE r.event_slug = s.event_slug AND r.status = 'confirmed') + event_registrations.party_size <= s.capacity)
    AND NOT EXISTS (SELECT 1 FROM event_registrations earlier JOIN event_registration_settings s ON s.event_slug = earlier.event_slug
      WHERE earlier.event_slug = event_registrations.event_slug AND earlier.status = 'waitlisted'
      AND (s.approval_required = 0 OR earlier.approved_at IS NOT NULL)
      AND (earlier.created_at < event_registrations.created_at OR (earlier.created_at = event_registrations.created_at AND earlier.id < event_registrations.id)))`)
    .bind(now, id, now),
    db.prepare(`UPDATE event_registrations SET order_id = ? WHERE id = ? AND status = 'confirmed' AND attendee_id IS NOT NULL AND (verified_at IS NOT NULL OR device_claimed_at IS NOT NULL)`).bind(orderId, id),
    db.prepare(`INSERT OR IGNORE INTO orders (id, reference, event_slug, ticket_type, quantity, unit_quantity, face_amount_minor, booking_fee_minor, total_amount_minor, currency, customer_email, customer_phone, customer_name, payment_channel, payment_provider, status, created_at, paid_at)
      SELECT ?, ?, event_slug, 'RSVP', party_size, party_size, 0, 0, 0, 'GHS', normalized_email, phone, guest_name, 'rsvp', 'rsvp', 'paid', ?, ? FROM event_registrations WHERE id = ? AND status = 'confirmed' AND attendee_id IS NOT NULL AND (verified_at IS NOT NULL OR device_claimed_at IS NOT NULL)`)
      .bind(orderId, `RSVP-${reg.id}`, now, now, id),
  ];
  for (let index = 0; index < reg.partySize; index++) {
    const ticketId = `${orderId}:${index}`;
    const token = createGateToken();
    statements.push(db.prepare(`INSERT OR IGNORE INTO tickets (id, order_id, event_slug, ticket_type, qr_token_hash, status, issued_at, admission_number)
      SELECT ?, ?, ?, 'RSVP', ?, 'issued', ?, ? WHERE ${confirmed}`).bind(ticketId, orderId, reg.eventSlug, await hashGateToken(token), now, index + 1, id));
    statements.push(db.prepare(`INSERT OR IGNORE INTO ticket_gate_credentials (ticket_id, token, issued_at) SELECT ?, ?, ? WHERE ${confirmed}`).bind(ticketId, token, now, id));
    statements.push(db.prepare(`INSERT OR IGNORE INTO ticket_assignments (ticket_id, attendee_id, assigned_by, status, assigned_at)
      SELECT ?, attendee_id, 'rsvp', 'active', ? FROM event_registrations WHERE id=? AND ${confirmed}`).bind(ticketId, now, id, id));
  }
  statements.push(db.prepare(`UPDATE orders SET status = 'paid' WHERE id = ? AND payment_provider = 'rsvp' AND ${confirmed}`).bind(orderId, id));
  statements.push(db.prepare(`UPDATE tickets SET status = 'issued' WHERE order_id = ? AND status = 'voided' AND ${confirmed}`).bind(orderId, id));
  statements.push(
    db.prepare(`INSERT INTO guest_entries (id,event_slug,guest_name,guest_email,guest_phone,admission_count,kind,note,status,created_by,created_at)
      SELECT 'rsvp:'||id,event_slug,guest_name,normalized_email,phone,party_size,'guest_list','RSVP','expected','system:rsvp',? FROM event_registrations
      WHERE id=? AND status='confirmed' AND verified_at IS NULL AND device_claimed_at IS NULL
      ON CONFLICT(id) DO UPDATE SET guest_name=excluded.guest_name,admission_count=excluded.admission_count WHERE guest_entries.status='expected'`).bind(now,id),
    db.prepare(`UPDATE tickets SET status='checked_in',checked_in_at=(SELECT checked_in_at FROM guest_entries WHERE id=?),checked_in_gate='Guest list'
      WHERE order_id=? AND status='issued' AND EXISTS (SELECT 1 FROM guest_entries WHERE id=? AND status='checked_in')`).bind(`rsvp:${id}`,orderId,`rsvp:${id}`),
    db.prepare(`UPDATE guest_entries SET status='cancelled' WHERE id=? AND status='expected' AND EXISTS (SELECT 1 FROM event_registrations WHERE id=? AND (verified_at IS NOT NULL OR device_claimed_at IS NOT NULL))`).bind(`rsvp:${id}`,id),
  );
  if (openingLimit > 0) {
    statements.push(
      db.prepare(`UPDATE event_registration_settings SET mode='paid',updated_at=?
        WHERE event_slug=? AND mode='rsvp' AND capacity>0 AND capacity=COALESCE(NULLIF(free_then_paid_limit,0),CASE WHEN event_slug='shuko-clubhouse-2000s-night' THEN 50 ELSE 0 END) AND EXISTS
          (SELECT 1 FROM event_registrations WHERE id=? AND status='confirmed')
        AND (SELECT SUM(party_size) FROM event_registrations WHERE event_slug=? AND status='confirmed')=capacity`)
        .bind(now,reg.eventSlug,id,reg.eventSlug),
      db.prepare(`UPDATE curated_event_records SET price_from_minor=COALESCE((SELECT MIN(price_minor) FROM event_ticket_tiers WHERE event_slug=curated_event_records.slug AND status<>'hidden'),price_from_minor),updated_at=?
        WHERE slug=? AND changes()=1`).bind(now,reg.eventSlug),
    );
  }
  return statements;
}

export async function promoteRegistrations(db: D1Database, eventSlug: string) {
  const rows = await db.prepare(`SELECT r.id FROM event_registrations r JOIN event_registration_settings s ON s.event_slug = r.event_slug
    WHERE r.event_slug = ? AND r.status = 'waitlisted' AND (s.approval_required = 0 OR r.approved_at IS NOT NULL) ORDER BY r.created_at, r.id LIMIT 30`).bind(eventSlug).all<{ id: string }>();
  for (const row of rows.results) { if (!(await confirmRegistration(db, row.id))) break; }
}
export async function claimRegistration(db: D1Database, token: string, confirmPlatformAnnouncements = false) {
  const grant = await db.prepare(`SELECT id, registration_id AS registrationId FROM registration_access_grants WHERE token_hash = ? AND claimed_session_id IS NULL AND expires_at > ?`)
    .bind(await hashToken(token), timestamp()).first<{ id: string; registrationId: string }>();
  if (!grant) throw new Error('This link has expired or was already used. Request another from the event page.');
  const reg = await readRegistration(db, grant.registrationId);
  if (!reg) throw new Error('Registration not found.');
  const settings = await registrationSettings(db, reg.eventSlug);
  if (!settings || (reg.status === 'unverified' && !registrationsOpen(settings))) throw new Error('This event is not accepting registrations.');
  const existing = await db.prepare(`SELECT id, status FROM attendee_profiles WHERE normalized_email = ? AND email_verified_at IS NOT NULL`).bind(reg.email).first<{ id: string; status: string }>();
  if (existing?.status === 'suspended') throw new Error('This account cannot register.');
  const attendeeId = existing?.id ?? `member_${(await hashToken(reg.email)).slice(0, 32)}`;
  const sessionId = crypto.randomUUID(), sessionToken = createSecureToken(), now = timestamp();
  const owns = `EXISTS (SELECT 1 FROM registration_access_grants WHERE id = ? AND claimed_session_id = ?)`;
  const [claimed] = await db.batch([
    db.prepare(`UPDATE registration_access_grants SET claimed_session_id = ? WHERE id = ? AND claimed_session_id IS NULL AND expires_at > ?`).bind(sessionId, grant.id, now),
    db.prepare(`INSERT INTO attendee_profiles (id, normalized_email, phone, display_name, email_verified_at, status, created_at, updated_at)
      SELECT ?, ?, ?, ?, ?, 'active', ?, ? WHERE ${owns} ON CONFLICT(id) DO NOTHING`)
      .bind(attendeeId, reg.email, reg.phone, reg.guestName.slice(0, 50), now, now, now, grant.id, sessionId),
    db.prepare(`INSERT INTO attendee_sessions (id, attendee_id, token_hash, expires_at, created_at, last_seen_at)
      SELECT ?, ?, ?, ?, ?, ? WHERE ${owns}`).bind(sessionId, attendeeId, await hashToken(sessionToken), attendeeSessionExpiry(), now, now, grant.id, sessionId),
    db.prepare(`UPDATE ticket_assignments SET attendee_id=?, assigned_at=? WHERE attendee_id=? AND ticket_id IN (SELECT id FROM tickets WHERE order_id=?) AND ${owns}`)
      .bind(attendeeId,now,reg.attendeeId,reg.orderId ?? `rsvp_${reg.id}`,grant.id,sessionId),
    db.prepare(`INSERT OR IGNORE INTO attendee_notifications (id,attendee_id,event_slug,kind,title,body,url,source_id,created_at)
      SELECT lower(hex(randomblob(16))),?,event_slug,kind,title,body,url,source_id,created_at FROM attendee_notifications
      WHERE attendee_id=? AND kind='registration_update' AND instr(source_id,?)=1 AND ${owns}`)
      .bind(attendeeId,reg.attendeeId,`registration-update/${reg.id}/`,grant.id,sessionId),
    db.prepare(`UPDATE event_registrations SET attendee_id = ?, verified_at = COALESCE(verified_at, ?),
      status = CASE WHEN status = 'unverified' THEN CASE WHEN kind = 'interest' THEN 'interested' WHEN ? = 1 THEN 'requested' ELSE 'waitlisted' END ELSE status END,
      version = version + CASE WHEN status = 'unverified' THEN 1 ELSE 0 END, updated_at = ? WHERE id = ? AND ${owns}`)
      .bind(attendeeId, now, settings.approvalRequired, now, reg.id, grant.id, sessionId),
    ...prepareActivatePlatformAnnouncementVerification(db, { grantType: 'registration', grantId: grant.id, attendeeId, sessionId, confirmAnnouncements: confirmPlatformAnnouncements }),
  ]);
  if (claimed.meta.changes !== 1) throw new Error('This link was already used. Request another from the event page.');
  const consent = await db.prepare('SELECT announcements_opt_in AS optedIn, created_at AS createdAt FROM event_registrations WHERE id=?').bind(reg.id).first<{optedIn:number;createdAt:string}>();
  await rememberEventContact(db,{eventSlug:reg.eventSlug,email:reg.email,guestName:reg.guestName,source:reg.kind,consentedAt:consent?.optedIn ? consent.createdAt : null});
  await promoteRegistrations(db, reg.eventSlug);
  // A host may already have reserved a place before this legacy access claim.
  if (reg.status === 'confirmed') await confirmRegistration(db, reg.id);
  const registration=await readRegistration(db,reg.id);
  if(registration) await notifyRegistrationHosts(db,{eventSlug:reg.eventSlug,sourceId:reg.id,guestName:reg.guestName,status:registration.status,guests:reg.partySize});
  return { registration, cookie: attendeeCookieHeader(sessionToken) };
}
export async function cancelRegistration(db: D1Database, id: string) {
  const reg = await readRegistration(db, id);
  if (!reg) throw new Error('Registration not found.');
  const now = timestamp();
  const [result] = await db.batch([
    db.prepare(`UPDATE event_registrations SET status = 'cancelled', version = version + 1, updated_at = ? WHERE id = ? AND status IN ('interested', 'requested', 'waitlisted', 'confirmed')
      AND NOT EXISTS (SELECT 1 FROM tickets WHERE order_id = event_registrations.order_id AND status = 'checked_in') AND NOT EXISTS (SELECT 1 FROM guest_entries WHERE id='rsvp:'||event_registrations.id AND status='checked_in')`).bind(now, id),
    db.prepare(`UPDATE tickets SET status = 'voided' WHERE order_id = ? AND status = 'issued' AND EXISTS (SELECT 1 FROM event_registrations WHERE id = ? AND status = 'cancelled')`).bind(reg.orderId, id),
    db.prepare(`UPDATE guest_entries SET status='cancelled' WHERE id=? AND status='expected' AND EXISTS (SELECT 1 FROM event_registrations WHERE id=? AND status='cancelled')`).bind(`rsvp:${id}`,id),
    db.prepare(`UPDATE orders SET status = 'expired' WHERE id = ? AND payment_provider = 'rsvp' AND EXISTS (SELECT 1 FROM event_registrations WHERE id = ? AND status = 'cancelled')`).bind(reg.orderId, id),
  ]);
  if (reg.kind === 'interest') await db.prepare('UPDATE event_audience_contacts SET unsubscribed_at=? WHERE event_slug=? AND email=?').bind(now,reg.eventSlug,reg.email).run();
  if (!result.meta.changes && reg.status !== 'cancelled') throw new Error('This registration cannot be cancelled after check-in.');
  const { env } = await import('cloudflare:workers');
  if (reg.attendeeId) await env.THE_ROOM.getByName(reg.eventSlug).suspendAttendee(reg.attendeeId);
  await promoteRegistrations(db, reg.eventSlug);
}
export const registrationStatusText: Record<string, string> = { unverified: 'Check your email', interested: 'You’re in for updates. Book a spot when the date drops.', requested: 'Waiting for the host’s nod.', waitlisted: 'Full house for now. You’re on the waitlist.', confirmed: 'You’re on the list. Your passes are in My Nights.', cancelled: 'Your RSVP is cancelled. Catch you at the next one.', declined: 'The host couldn’t fit you in this time.' };
export async function processRegistrations(env: Cloudflare.Env, origin: string, registrationId?: string) {
  if (!registrationId) {
  const events = await env.DB.prepare(`SELECT DISTINCT event_slug AS slug FROM event_registrations WHERE status IN ('waitlisted', 'interested')`).all<{ slug: string }>();
  for (const event of events.results) {
    await promoteRegistrations(env.DB, event.slug);
    const s = await registrationSettings(env.DB, event.slug);
    if (!s || s.publication !== 'published') continue;
    await env.DB.prepare(`UPDATE event_registrations SET event_signature = ?, version = version + 1, updated_at = ? WHERE event_slug = ? AND status = 'interested' AND event_signature <> ?`)
      .bind(signature(s), timestamp(), event.slug, signature(s)).run();
  }
  }
  // Include current Shuko passes whose confirmation completed by push alone before email became mandatory.
  const rows = await env.DB.prepare(`SELECT ${fields} FROM event_registrations
    WHERE (? IS NULL OR id=?) AND status NOT IN ('unverified','requested')
      AND (verified_at IS NOT NULL OR device_claimed_at IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM curated_event_records e WHERE e.slug = event_registrations.event_slug AND e.removed_at IS NOT NULL)
      AND (version > notified_version OR (
        (event_slug=? OR EXISTS (SELECT 1 FROM event_registration_settings s WHERE s.event_slug=event_registrations.event_slug AND s.free_then_paid_limit>0)) AND kind='rsvp' AND status='confirmed'
        AND EXISTS (SELECT 1 FROM curated_event_records e WHERE e.slug=event_registrations.event_slug
          AND e.status='published' AND e.archived_at IS NULL AND e.event_state IN ('on_sale','sold_out','rescheduled') AND e.starts_at>?)
        AND EXISTS (SELECT 1 FROM confirmation_deliveries d
          WHERE d.id='registration-update/' || event_registrations.id || '/' || event_registrations.version AND d.status='push')
      ))
    ORDER BY updated_at LIMIT 40`).bind(registrationId ?? null, registrationId ?? null, SHUKO_2000S, timestamp()).all<Registration>();
  if (!registrationId && env.EMAIL_DELIVERY_QUEUE && rows.results.length) {
    await env.EMAIL_DELIVERY_QUEUE.sendBatch(rows.results.map(reg => ({ body: { deliveryId: `registration-confirmation:${reg.id}` } })));
    return;
  }
  for (const reg of rows.results) {
    const s = await registrationSettings(env.DB, reg.eventSlug);
    if (!s) continue;
    const detail = reg.status === 'interested' ? `${registrationStatusText.interested} ${s.scheduleStatus === 'coming_soon' ? 'The date is still to be announced.' : `The event is scheduled for ${new Intl.DateTimeFormat('en-GB', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Africa/Accra' }).format(new Date(s.startsAt))}, Accra time.`} ${s.eventState === 'cancelled' ? 'The event has been cancelled.' : s.mode === 'rsvp' ? 'RSVP is now available on the event page.' : 'Check the event page for current booking details.'}` : registrationStatusText[reg.status];
    const confirmedRsvp = reg.kind === 'rsvp' && reg.status === 'confirmed';
    const cinco = confirmedRsvp && reg.eventSlug === 'puro-exceso-20261024';
    const shuko = confirmedRsvp && (s.freeThenPaidLimit ?? 0) > 0;
    const requireEmail = cinco || shuko;
    const key = `registration-update/${reg.id}/${reg.version}`;
    const queued = await env.DB.prepare(`SELECT 1 AS found FROM delivery_events WHERE kind = 'registration_update' AND json_extract(payload_json, '$.idempotencyKey') = ? LIMIT 1`).bind(key).first();
    const email = async () => {
      if (queued) return;
      const confirmed = reg.status === 'confirmed';
      const when = registrationStartConfirmed(s) ? `${new Intl.DateTimeFormat('en-GH', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Africa/Accra' }).format(new Date(s.startsAt))} (Accra time)` : s.scheduleLabel || 'Date to be announced';
      const venue = [s.venue, s.area].filter(Boolean).join(', ');
      const venueMapUrl = cinco && s.venueMapUrl?.startsWith('https://') ? s.venueMapUrl : null;
      const eventUrl = `${origin}/event/${encodeURIComponent(reg.eventSlug)}`;
      const actionUrl = confirmed ? `${origin}/my-nights/${encodeURIComponent(reg.eventSlug)}?view=passes` : eventUrl;
      const host = confirmed && s.publicArtwork === 1 ? await findPrimaryHost(env.DB, reg.eventSlug) : null;
      const intro = confirmed ? [emailHostLine(host), `We’ve confirmed ${reg.partySize === 1 ? '1 place' : `${reg.partySize} places`} for you. No payment required.`, 'The group chat has one less excuse.'].filter(Boolean).join(' ') : detail;
      const nextStep = confirmed ? 'Show each guest’s current QR at the door.' : '';
      const note = confirmed ? 'Keep your passes private. On another device? Recover them with the email used for this RSVP.' : 'You can manage your registration in My Nights.';
      const html = customerEmail({
        title: confirmed ? 'You’re on the list.' : 'An update for you.',
        preheader: confirmed ? `${reg.partySize} ${reg.partySize === 1 ? 'place' : 'places'} confirmed for ${s.title}.` : detail,
        body: emailParagraph(`${emailGreeting(reg.guestName)} ${escape(intro)}`) + emailFlyer({ url: s.imageUrl, title: s.title, isPublic: s.publicArtwork === 1, contentType: s.imageContentType }) + emailEvent({ title: s.title, when, venue }) + (venueMapUrl ? emailParagraph(`<a href="${escape(venueMapUrl)}" style="color:#301d2c;text-decoration:underline">Get directions</a>`) : '') + (nextStep ? emailParagraph(nextStep) : ''),
        action: { label: confirmed ? 'View your passes' : 'View event details', url: actionUrl },
        note,
      });
      await sendEmail({ db: env.DB, kind: 'registration_update', deliveryId: shuko ? key : undefined, recipient: reg.email, subject: `${s.title} · ${confirmed ? 'RSVP confirmed' : 'Registration update'}`, text: `Hi ${reg.guestName.trim() || 'there'},\n\n${intro}\n\n${s.title}\n${when}\n${venue}${venueMapUrl ? `\nDirections: ${venueMapUrl}` : ''}\n\n${nextStep}\n\n${actionUrl}\n\n${note}\n\nNeed a hand? tickets@becoreops.com`, html, idempotencyKey: key });
    };
    if (reg.kind === 'rsvp') {
      const channel = await deliverConfirmation({ env, id: key, attendeeId: reg.attendeeId,
        payload: { kind: 'registration_update', eventSlug: reg.eventSlug, sourceId: key, tag: `rsvp-${reg.id}`,
          title: reg.status === 'confirmed' ? 'Your RSVP is confirmed' : 'Your RSVP has an update', body: detail,
          url: reg.status === 'confirmed' ? `/my-nights/${reg.eventSlug}?view=passes` : '/my-nights?view=rsvps' }, email, requireEmail, skipPush: Boolean(queued) });
      if (channel === 'pending') continue;
      if (shuko && channel === 'push') {
        // A completed push won't be sent again. The stable outbox ID prevents duplicate emails on concurrent retries.
        await email();
        await env.DB.prepare("UPDATE confirmation_deliveries SET status='email', completed_at=? WHERE id=? AND status='push'")
          .bind(timestamp(), key).run();
      }
    } else await email();
    await env.DB.prepare('UPDATE event_registrations SET notified_version = ? WHERE id = ? AND notified_version < ?').bind(reg.version, reg.id, reg.version).run();
  }
}
