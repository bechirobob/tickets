import { limitRequestBody } from '../../../lib/request-body';
import { resolveRsvpSource } from '../../../lib/rsvp-analytics';
import { mutationHasValidOrigin, requestMetadata } from '../../../lib/admin-session';
import { hashToken, readAttendeeIdentity } from '../../../lib/attendee-auth';
import { enforceRateLimit } from '../../../lib/security-controls';
import { FreePlacesTaken, requestRegistration } from '../../../lib/registrations';
export async function POST(request: Request) {
  const bounded = await limitRequestBody(request);
  if (bounded instanceof Response) return bounded;
  request = bounded;

  if (!mutationHasValidOrigin(request)) return Response.json({ error: 'This registration was not accepted.' }, { status: 403 });
  const body = await request.json().catch(() => null) as { source?: unknown; ref?: unknown; acceptedTerms?: boolean; announcementsOptIn?: boolean; platformAnnouncementsOptIn?: boolean; eventSlug?: string; email?: string; guestName?: string; phone?: string; partySize?: number } | null;
  if (!body || typeof body !== 'object' || body.acceptedTerms !== true) return Response.json({ error: 'Accept the event terms and privacy notice.' }, { status: 400 });
  for (const key of ['eventSlug', 'email', 'guestName', 'phone'] as const) if (typeof body[key] !== 'string' || body[key]!.length > 254) return Response.json({ error: 'Check your registration details.' }, { status: 400 });
  const input = { eventSlug: (body.eventSlug ?? '').trim(), email: (body.email ?? '').trim().toLowerCase(), guestName: (body.guestName ?? '').trim(), phone: (body.phone ?? '').trim(), partySize: body.partySize ?? 0, announcementsOptIn: body.announcementsOptIn === true, platformAnnouncementsOptIn: body.platformAnnouncementsOptIn === true };
  if (!/^[a-z0-9-]{1,80}$/u.test(input.eventSlug) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(input.email) || input.guestName.length < 2 || input.guestName.length > 120 || input.phone.length > 40) return Response.json({ error: 'Add your name and a valid email address.' }, { status: 400 });
  const { env } = await import('cloudflare:workers');
  const ip = requestMetadata(request).ip ?? 'unknown';
  const allowed = await Promise.all([enforceRateLimit(env.PUBLIC_WRITE_RATE_LIMITER, `registration-ip:${await hashToken(ip)}`), enforceRateLimit(env.PUBLIC_WRITE_RATE_LIMITER, `registration-email:${await hashToken(input.email)}`)]);
  if (allowed.some(value => !value)) return Response.json({ error: 'Give it a minute before trying again.' }, { status: 429 });
  let result: Awaited<ReturnType<typeof requestRegistration>>;
  try { result = await requestRegistration(env.DB, { ...input, acquisitionSource: await resolveRsvpSource(env.DB, input.eventSlug, body.source, body.ref) }, new URL(request.url).origin, true, await readAttendeeIdentity(env.DB, request.headers.get("cookie"))); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : 'Registration could not be saved.' }, { status: error instanceof FreePlacesTaken ? 409 : 400 }); }
  return Response.json({ canManage: result.canManage === true, message: result.mode === 'rsvp' ? 'RSVP received. Outfit planning starts now.' : 'Check your email to confirm your updates.' }, { status: 202, headers: { 'cache-control': 'no-store', ...(result.cookie ? { 'set-cookie': result.cookie } : {}) } });
}
