import { prepareActivatePlatformAnnouncementVerification } from "../../../../../lib/platform-announcements";
import { limitRequestBody } from '../../../../../lib/request-body';
import { attendeeCookieHeader, attendeeSessionExpiry, createSecureToken, hashToken } from '../../../../../lib/attendee-auth';
import { mutationHasValidOrigin } from '../../../../../lib/admin-session';
import { accessLanding, customerAccessHeaders, readAccessToken, recoverableTickets } from '../../../../../lib/ticket-recovery';
import { tableBalancePath } from '../../../../../lib/event-table-payment-policy';
import { tableReservations } from '../../../../../lib/table-reservations';

export function GET(request: Request) { return accessLanding(request, 'recovery'); }

export async function POST(request: Request) {
  const bounded = await limitRequestBody(request, 512);
  if (bounded instanceof Response) return bounded;
  request = bounded;
  const headers = customerAccessHeaders();
  const invalid = () => Response.json({ error: 'That link has expired or already been used. Request a fresh one in My Nights.' }, { status: 400, headers });
  if (!mutationHasValidOrigin(request)) return Response.json({ error: 'This ticket request was not accepted.' }, { status: 403, headers });
  const choice = await request.clone().json().catch(() => null) as { confirmPlatformAnnouncements?: unknown } | null;
  const token = await readAccessToken(request);
  if (!token) return invalid();
  const { env } = await import('cloudflare:workers');
  const now = new Date().toISOString();
  const grant = await env.DB.prepare(`SELECT id, normalized_email AS email FROM attendee_recovery_grants
    WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?`).bind(await hashToken(token), now).first<{ id: string; email: string }>();
  if (!grant) return invalid();
  const existing = await env.DB.prepare('SELECT id,display_name AS name,phone,status FROM attendee_profiles WHERE normalized_email=? AND email_verified_at IS NOT NULL LIMIT 1')
    .bind(grant.email).first<{ id: string; name: string; phone: string | null; status: string }>();
  if (existing?.status === 'suspended') return invalid();
  // Recovery includes booking history; a direct pass link also needs the public
  // event page's visibility rules and the wallet's active event states.
  const tickets = await env.DB.prepare(`SELECT t.id,t.event_slug AS eventSlug,t.status AS ticketStatus,
    EXISTS (SELECT 1 FROM curated_event_records e WHERE e.slug=t.event_slug AND e.archived_at IS NULL AND e.removed_at IS NULL
      AND (e.status='published' OR (e.status='scheduled' AND e.scheduled_publish_at<=?))
      AND e.event_state IN ('on_sale','sold_out','rescheduled')) AS eventAvailable,
    COALESCE(holder.display_name,o.customer_name) AS name,COALESCE(holder.phone,o.customer_phone) AS phone ${recoverableTickets} ORDER BY t.issued_at DESC,t.id LIMIT 500`)
    .bind(now, grant.email, grant.email).all<{ id: string; eventSlug: string; ticketStatus: string; eventAvailable: number; name: string | null; phone: string | null }>();
  const reservation = (await tableReservations(env.DB, grant.email)).results[0];
  const buyer = tickets.results[0] ?? reservation;
  if (!buyer) return invalid();
  const attendeeId = existing?.id ?? `member_${(await hashToken(grant.email)).slice(0, 32)}`;
  const displayName = (existing?.name || buyer.name || grant.email.split('@')[0]?.replace(/[._-]+/gu, ' ') || 'Guest').slice(0, 50);
  const sessionToken = createSecureToken(), sessionId = crypto.randomUUID();
  const owns = `EXISTS (SELECT 1 FROM attendee_recovery_grants WHERE id = ? AND claimed_session_id = ?)`;
  const [claimed] = await env.DB.batch([
    env.DB.prepare('UPDATE attendee_recovery_grants SET used_at=?,claimed_session_id=? WHERE id=? AND used_at IS NULL AND expires_at>?')
      .bind(now, sessionId, grant.id, now),
    env.DB.prepare(`INSERT INTO attendee_profiles (id,normalized_email,phone,display_name,email_verified_at,status,created_at,updated_at)
      SELECT ?,?,?,?,?,'active',?,? WHERE ${owns} ON CONFLICT(id) DO UPDATE SET email_verified_at=COALESCE(attendee_profiles.email_verified_at,excluded.email_verified_at),updated_at=excluded.updated_at`)
      .bind(attendeeId, grant.email, existing?.phone ?? buyer.phone, displayName, now, now, now, grant.id, sessionId),
    env.DB.prepare(`UPDATE attendee_sessions SET revoked_at=? WHERE revoked_at IS NULL AND attendee_id IN (SELECT id FROM attendee_profiles WHERE normalized_email=? AND id<>?) AND ${owns}`)
      .bind(now, grant.email, attendeeId, grant.id, sessionId),
    ...tickets.results.map(ticket => env.DB.prepare(`INSERT INTO ticket_assignments (ticket_id,attendee_id,assigned_by,status,assigned_at)
      SELECT ?,?,?,'active',? WHERE ${owns} AND EXISTS (SELECT 1 ${recoverableTickets} AND t.id=?)
      ON CONFLICT(ticket_id) DO UPDATE SET attendee_id=excluded.attendee_id,assigned_by=excluded.assigned_by,status='active',assigned_at=excluded.assigned_at,revoked_at=NULL`)
      .bind(ticket.id, attendeeId, `recovery:${grant.id}`, now, grant.id, sessionId, grant.email, grant.email, ticket.id)),
    env.DB.prepare(`UPDATE event_registrations SET attendee_id=?, verified_at=COALESCE(verified_at,?), updated_at=?
      WHERE normalized_email=? AND ${owns} AND (device_claimed_at IS NOT NULL OR verified_at IS NOT NULL)`)
      .bind(attendeeId,now,now,grant.email,grant.id,sessionId),
    env.DB.prepare(`INSERT OR IGNORE INTO attendee_notifications (id,attendee_id,event_slug,kind,title,body,url,source_id,created_at)
      SELECT lower(hex(randomblob(16))),?,o.event_slug,'purchase_confirmation','Your ticket is confirmed',
        'Your QR ticket and receipt are ready in My Nights.','/my-nights/'||o.event_slug||'?view=passes','payment-confirmation/'||o.id,?
      FROM orders o WHERE o.payment_provider<>'rsvp' AND o.status IN ('paid','part_paid') AND ${owns}
        AND EXISTS (SELECT 1 FROM tickets t JOIN ticket_assignments a ON a.ticket_id=t.id WHERE t.order_id=o.id AND a.attendee_id=? AND a.status='active')`)
      .bind(attendeeId,now,grant.id,sessionId,attendeeId),
    env.DB.prepare(`INSERT OR IGNORE INTO attendee_notifications (id,attendee_id,event_slug,kind,title,body,url,source_id,created_at)
      SELECT lower(hex(randomblob(16))),?,event_slug,'registration_update','Your RSVP is confirmed',
        'Your passes are in My Nights.','/my-nights/'||event_slug||'?view=passes','registration-update/'||id||'/'||version,?
      FROM event_registrations WHERE attendee_id=? AND status='confirmed' AND ${owns}`)
      .bind(attendeeId,now,attendeeId,grant.id,sessionId),
    env.DB.prepare(`INSERT INTO attendee_sessions (id,attendee_id,token_hash,expires_at,created_at,last_seen_at)
      SELECT ?,?,?,?,?,? WHERE ${owns}`)
      .bind(sessionId, attendeeId, await hashToken(sessionToken), attendeeSessionExpiry(), now, now, grant.id, sessionId),
    ...prepareActivatePlatformAnnouncementVerification(env.DB, { grantType: "recovery", grantId: grant.id, attendeeId, sessionId, confirmAnnouncements: choice?.confirmPlatformAnnouncements === true }),
  ]);
  if (claimed.meta.changes !== 1) return invalid();
  const eventSlugs = new Set(tickets.results.map(ticket => ticket.eventSlug));
  const redirectTo = reservation ? tableBalancePath(reservation.eventSlug) : eventSlugs.size === 1 && tickets.results.some(ticket => ticket.eventAvailable && ['issued', 'checked_in'].includes(ticket.ticketStatus))
    ? `/my-nights/${encodeURIComponent(tickets.results[0].eventSlug)}?view=passes&recovered=1`
    : '/my-nights?recovered=1';
  return Response.json({ redirectTo }, { headers: { ...headers, 'set-cookie': attendeeCookieHeader(sessionToken) } });
}
