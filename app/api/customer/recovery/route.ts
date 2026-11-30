import { limitRequestBody } from '../../../../lib/request-body';
import { readRegistration, registrationSettings, sendRegistrationAccess } from '../../../../lib/registrations';
import { hashToken } from "../../../../lib/attendee-auth";
import { issueRecoveryGrant } from "../../../../lib/email-delivery";
import { hashToken as hashStaffToken, mutationHasValidOrigin, requestMetadata, recordSecurityEvent } from "../../../../lib/admin-session";
import { enforceRateLimit } from "../../../../lib/security-controls";
import { recordProductMetric } from "../../../../lib/product-analytics";
import { recoverableTickets } from '../../../../lib/ticket-recovery';
import { shukoReservations } from '../../../../lib/shuko-reservations';

const GENERIC_MESSAGE = "If that email has tickets or registrations, a secure access link is on the way.";

export async function POST(request: Request) {
  const bounded = await limitRequestBody(request);
  if (bounded instanceof Response) return bounded;
  request = bounded;

  if (!mutationHasValidOrigin(request)) return Response.json({ message: GENERIC_MESSAGE }, { status: 202, headers: { "cache-control": "no-store" } });
  const body: unknown = await request.json().catch(() => null);
  const confirmPlatformAnnouncements = Boolean(body && typeof body === "object" && "confirmPlatformAnnouncements" in body && body.confirmPlatformAnnouncements === true);
  const normalizedEmail = body && typeof body === "object" && "email" in body && typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  if (normalizedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(normalizedEmail)) {
    return Response.json({ message: GENERIC_MESSAGE }, { status: 202, headers: { "cache-control": "no-store" } });
  }
  const { env } = await import("cloudflare:workers");
  const metadata = requestMetadata(request);
  const [ipRateAllowed, customerRateAllowed] = await Promise.all([
    enforceRateLimit(env.PUBLIC_WRITE_RATE_LIMITER, `recovery-ip:${await hashStaffToken(metadata.ip || "anonymous")}`),
    enforceRateLimit(env.PUBLIC_WRITE_RATE_LIMITER, `recovery-customer:${await hashStaffToken(normalizedEmail)}`),
  ]);
  if (!ipRateAllowed || !customerRateAllowed) {
    await recordSecurityEvent(env.DB, { kind: "rate_limited", subject: normalizedEmail || metadata.ip, path: "/api/customer/recovery", requestId: metadata.requestId });
    return Response.json({ message: GENERIC_MESSAGE }, { status: 202, headers: { "cache-control": "no-store" } });
  }
  await recordProductMetric(env.DB, "recovery_requested");
  const ip = request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
  const ipHash = ip ? await hashToken(ip) : null;
  const since = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const recent = await env.DB.prepare(`
    SELECT COUNT(*) AS count FROM attendee_recovery_grants
    WHERE created_at > ? AND (normalized_email = ? OR (? IS NOT NULL AND requested_ip_hash = ?))
  `).bind(since, normalizedEmail, ipHash, ipHash).first<{ count: number }>();
  if ((recent?.count ?? 0) >= 3) {
    return Response.json({ message: GENERIC_MESSAGE }, { status: 202, headers: { "cache-control": "no-store" } });
  }
  const active = await env.DB.prepare(`SELECT t.id ${recoverableTickets} LIMIT 1`).bind(normalizedEmail, normalizedEmail).first()
    ?? (await shukoReservations(env.DB, normalizedEmail)).results[0];
  if (active) {
    await issueRecoveryGrant({
      db: env.DB,
      normalizedEmail,
      origin: new URL(request.url).origin,
      kind: "ticket_recovery",
      requestedIp: ip,
      ttlMinutes: 20,
      confirmPlatformAnnouncements,
    });
  }
  if (!active) {
    const row = await env.DB.prepare("SELECT id FROM event_registrations WHERE normalized_email = ? ORDER BY updated_at DESC LIMIT 1").bind(normalizedEmail).first<{ id: string }>();
    const reg = row ? await readRegistration(env.DB, row.id) : null;
    const settings = reg ? await registrationSettings(env.DB, reg.eventSlug) : null;
    if (reg && settings) await sendRegistrationAccess(env.DB, reg, settings.title, new URL(request.url).origin, confirmPlatformAnnouncements);
  }
  return Response.json({ message: GENERIC_MESSAGE }, { status: 202, headers: { "cache-control": "no-store" } });
}
