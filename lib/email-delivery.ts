import { sendTransactional, transactionalConfigured, transactionalProvider, validTransactionalId } from './transactional-email';
import { bindPlatformAnnouncementVerification } from "./platform-announcements";
import { validTeamInvite } from './organizer-team';
import { reportDeliveryAllowed } from "./organizer-reports";
import { emailBrand } from "./email-brand";
import { guestListFeeLabel, guestListSlug } from "./guest-list";
import { customerEmail, emailDetails, emailEvent, emailParagraph, emailFlyer, emailGreeting, emailHostLine } from "./customer-email";
import { createSecureToken, hashToken } from "./attendee-auth";
import { findPrimaryHost } from "./event-experience";

type DeliveryKind = "installment_receipt" | "yorkeway_welcome" | "owner_approval_request" | "host_application_decision" | "host_application_verify" | "team_invitation" | "organizer_report" | "organizer_invitation" | "organizer_signup" | "registration_access" | "registration_update" | "event_announcement" | "payment_confirmation" | "ticket_recovery" | "ticket_transfer" | "waitlist_offer" | "payment_recovery" | "support_update" | "operational_alert";

type OrderForEmail = {
  paymentProvider?: string;
  id: string;
  reference: string;
  eventSlug: string;
  customerEmail: string;
  customerName: string | null;
  faceAmountMinor: number;
  bookingFeeMinor: number;
  totalAmountMinor: number;
  currency: string;
  quantity: number;
  paidAt: string | null;
};

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#039;");
}

function money(minor: number, currency: string) {
  return new Intl.NumberFormat("en-GH", { style: "currency", currency, minimumFractionDigits: 2 }).format(minor / 100);
}

function quotaRetryAt(response:Response,name?:string) {
  if(name==='daily_quota_exceeded') {const next=new Date();next.setUTCDate(next.getUTCDate()+1);next.setUTCHours(0,1,0,0);return next.toISOString();}
  if(name==='monthly_quota_exceeded')return new Date(Date.now()+86400000).toISOString();
  const seconds=Number(response.headers.get('retry-after'));
  return new Date(Date.now()+Math.max(60,Number.isFinite(seconds)?Math.min(seconds,86400):60)*1000).toISOString();
}

/** Host RSVP alerts are push-only; guest receipts and other signup kinds are unchanged. */
async function hostRsvpEmail(db: D1Database, kind: string, key: string) {
  if (kind !== 'organizer_signup' || !key.startsWith('organizer-signup/')) return false;
  const [, slug, sourceId] = key.split('/');
  return Boolean(await db.prepare("SELECT 1 FROM event_registrations WHERE id=? AND event_slug=? AND kind='rsvp'").bind(sourceId ?? '', slug ?? '').first());
}

export async function sendEmail(input: {
  db: D1Database;
  kind: DeliveryKind;
  recipient: string;
  subject: string;
  html: string;
  text: string;
  idempotencyKey: string;
  orderId?: string;
  recoveryGrantId?: string;
  deliveryId?: string;
}) {
  if (await hostRsvpEmail(input.db, input.kind, input.idempotencyKey)) return { sent: false, reason: 'host_rsvp_push_only' as const };
  const { env } = await import("cloudflare:workers");
  const provider = transactionalProvider(env, input.kind);
  const deliveryId = input.deliveryId ?? (input.kind === "payment_confirmation" && input.orderId ? `payment-confirmation/${input.orderId}` : crypto.randomUUID());
  const now = new Date().toISOString();
  const inserted = await input.db.prepare(`
    INSERT OR IGNORE INTO delivery_events (
      id, order_id, recovery_grant_id, kind, recipient, status, attempt_count,
      payload_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'queued', 0, ?, ?, ?)
  `).bind(
    deliveryId, input.orderId ?? null, input.recoveryGrantId ?? null, input.kind, input.recipient,
    JSON.stringify({ subject: input.subject, html: input.html, text: input.text, idempotencyKey: input.idempotencyKey, provider }), now, now,
  ).run();

  if (!inserted.meta.changes) return {sent:false,reason:'already_queued' as const};
  if (!transactionalConfigured(env, provider)) {
    await input.db.prepare("UPDATE delivery_events SET status = 'failed', failure_reason = ?, attempt_count = 0, next_attempt_at = ?, updated_at = ? WHERE id = ?")
      .bind("Transactional email is not configured.", new Date(Date.now() + 5 * 60_000).toISOString(), now, deliveryId).run();
    return { sent: false, reason: "not_configured" as const };
  }

  try {
    const response = await sendTransactional(env, provider, input);
    const result = await response.json().catch(() => ({})) as { id?: string; name?: string; message?: string; error?: { message?: string } };
    if(response.status===429 || (provider === 'vps' && response.status === 503)) {
      await input.db.prepare("UPDATE delivery_events SET status='failed',attempt_count=0,next_attempt_at=?,failure_reason=?,updated_at=? WHERE id=?").bind(quotaRetryAt(response,result.name),result.message??'Email provider quota reached.',now,deliveryId).run();
      return {sent:false,reason:'provider_quota' as const};
    }
    if (!response.ok || !validTransactionalId(provider, result.id)) throw new Error(result.message ?? result.error?.message ?? "Email provider rejected the message.");
    await input.db.prepare("UPDATE delivery_events SET status = 'sent', provider_id = ?, attempt_count = 1, next_attempt_at = NULL, updated_at = ? WHERE id = ?")
      .bind(result.id, new Date().toISOString(), deliveryId).run();
    return { sent: true, providerId: result.id };
  } catch (error) {
    const failedAt = new Date();
    await input.db.prepare("UPDATE delivery_events SET status = 'failed', failure_reason = ?, attempt_count = 1, next_attempt_at = ?, updated_at = ? WHERE id = ?")
      .bind((error instanceof Error ? error.message : String(error)).slice(0, 500), new Date(failedAt.getTime() + 5 * 60 * 1000).toISOString(), failedAt.toISOString(), deliveryId).run();
    return { sent: false, reason: "provider_error" as const };
  }
}

export async function applyDeliveryWebhook(db: D1Database, input: {
  providerId: string;
  type: string;
  eventAt?: string | null;
  detail?: string | null;
}) {
  const statusByType: Record<string, string> = {
    "email.sent": "sent",
    "email.delivered": "delivered",
    "email.delivery_delayed": "delayed",
    "email.bounced": "bounced",
    "email.complained": "complained",
    "email.suppressed": "suppressed",
    "email.failed": "failed",
  };
  const status = statusByType[input.type];
  if (!status) return { updated: false };
  const now = new Date().toISOString();
  const result = await db.prepare(`
    UPDATE delivery_events SET status = ?, failure_reason = ?, provider_event_at = ?,
      next_attempt_at = CASE WHEN ? = 'failed' AND provider_id IS NULL AND attempt_count < 3
        THEN datetime('now', '+' || (attempt_count * 5) || ' minutes') ELSE NULL END,
      updated_at = ?
    WHERE provider_id = ? AND (provider_event_at IS NULL OR julianday(provider_event_at) <= julianday(?))
      AND status NOT IN ('bounced','complained','suppressed')
      AND (status<>'delivered' OR ? IN ('bounced','complained','suppressed'))
  `).bind(status, input.detail?.slice(0, 500) ?? null, input.eventAt ?? now, status, now, input.providerId,input.eventAt??now,status).run();
  return { updated: result.meta.changes === 1, status };
}

export async function retryFailedDeliveries(env: Cloudflare.Env, limit = 20, scope: 'all' | 'audience' | 'standard' | 'invitations' | 'host_applications' = 'all') {
  if (!transactionalConfigured(env, 'resend') && !transactionalConfigured(env, 'vps')) return { attempted: 0, delivered: 0 };
  const scopeSql = scope === 'host_applications' ? "kind IN ('host_application_verify','host_application_decision')" : scope === 'invitations' ? "kind IN ('organizer_invitation','team_invitation')" : scope === 'audience' ? "kind IN ('event_announcement','organizer_signup')" : scope === 'standard' ? "kind NOT IN ('event_announcement','organizer_signup')" : '1=1';
  const due = await env.DB.prepare(`
    SELECT id, kind, recovery_grant_id AS grantId, recipient, payload_json AS payloadJson, attempt_count AS attemptCount
    FROM delivery_events
    WHERE provider_id IS NULL AND kind NOT IN ('room_host_post','event_host_pass') AND (${scopeSql}) AND ((status='failed' AND attempt_count < 3 AND next_attempt_at IS NOT NULL AND julianday(next_attempt_at) <= julianday(?)) OR (status='queued' AND julianday(updated_at) < julianday('now','-5 minutes')))
    ORDER BY next_attempt_at LIMIT ?
  `).bind(new Date().toISOString(), limit).all<{ id: string; kind: DeliveryKind; grantId: string | null; recipient: string; payloadJson: string | null; attemptCount: number }>();
  let delivered = 0;
  for (const item of due.results) {
    const lease=await env.DB.prepare("UPDATE delivery_events SET status='queued',updated_at=?,next_attempt_at=NULL WHERE id=? AND provider_id IS NULL AND ((status='failed' AND next_attempt_at IS NOT NULL AND julianday(next_attempt_at)<=julianday('now')) OR (status='queued' AND julianday(updated_at)<julianday('now','-5 minutes'))) ").bind(new Date().toISOString(),item.id).run();
    if (!lease.meta.changes) continue;
    try {
      if (item.kind === 'host_application_verify') {
        const valid = await env.DB.prepare("SELECT 1 FROM host_applications WHERE verification_hash=? AND email=? AND status='awaiting_email' AND verification_expires_at>?").bind(item.grantId,item.recipient,new Date().toISOString()).first();
        if (!valid) { await env.DB.prepare("UPDATE delivery_events SET status='suppressed',payload_json=NULL,next_attempt_at=NULL WHERE id=?").bind(item.id).run(); continue; }
      }
      if (item.kind === "organizer_report" && !await reportDeliveryAllowed(env.DB,item.grantId,item.recipient)) {
        await env.DB.prepare("UPDATE delivery_events SET status='suppressed',payload_json=NULL,next_attempt_at=NULL,failure_reason='Report expired or access/preferences changed.',updated_at=? WHERE id=?")
          .bind(new Date().toISOString(),item.id).run();
        continue;
      }
      if (item.kind === 'team_invitation') {
        const valid = await env.DB.prepare(`SELECT 1 FROM organizer_team_invites i JOIN staff_accounts a ON a.id=i.account_id JOIN curated_event_records e ON e.slug=i.event_slug WHERE i.id=? AND i.account_email=? AND ${validTeamInvite}`).bind(item.grantId,item.recipient,new Date().toISOString()).first();
        if (!valid) {
          await env.DB.prepare("UPDATE delivery_events SET status='suppressed',payload_json=NULL,next_attempt_at=NULL,failure_reason='Invitation expired or access changed.',updated_at=? WHERE id=?").bind(new Date().toISOString(),item.id).run();
          continue;
        }
      }
      if (item.kind === "organizer_invitation") {
        const valid = await env.DB.prepare(`SELECT 1 FROM organizer_invitations i JOIN staff_accounts a ON a.id=i.account_id
          WHERE i.id=? AND i.used_at IS NULL AND i.expires_at>? AND a.status='active' AND a.role='organizer'
            AND a.must_change_password=1 AND a.normalized_email=i.account_email AND a.normalized_email=?
            AND a.password_hash=i.account_password_hash`).bind(item.grantId,new Date().toISOString(),item.recipient).first();
        if (!valid) {
          await env.DB.prepare("UPDATE delivery_events SET status='suppressed',payload_json=NULL,next_attempt_at=NULL,failure_reason='Invitation expired, replaced, used or access changed.',updated_at=? WHERE id=?")
            .bind(new Date().toISOString(),item.id).run();
          continue;
        }
      }
      const payload = JSON.parse(item.payloadJson ?? "{}") as { subject?: string; html?: string; text?: string; idempotencyKey?: string; provider?: 'resend' | 'vps' };
      if (!payload.subject || !payload.html || !payload.text || !payload.idempotencyKey) throw new Error("Saved delivery payload is incomplete.");
      // A lost response may already have been accepted. Never change providers,
      // including when switching configuration or replaying pre-integration rows.
      const provider = payload.provider === 'vps' ? 'vps' : 'resend';
      // Quota deferral must not send expired or cancelled invitations later.
      let accessValid = true;
      const now = new Date().toISOString();
      if (item.kind === "ticket_recovery" && item.grantId) accessValid = Boolean(await env.DB.prepare("SELECT 1 FROM attendee_recovery_grants WHERE id=? AND used_at IS NULL AND expires_at>?").bind(item.grantId, now).first());
      if (item.kind === "ticket_transfer") accessValid = Boolean(await env.DB.prepare("SELECT 1 FROM ticket_transfers WHERE id=? AND status='pending' AND expires_at>?").bind(item.grantId, now).first());
      if (item.kind === "waitlist_offer") accessValid = Boolean(await env.DB.prepare("SELECT 1 FROM event_waitlist_entries WHERE id=? AND status='offered' AND offer_expires_at>?").bind(item.grantId, now).first());
      if (item.kind === "registration_access") accessValid = Boolean(await env.DB.prepare("SELECT 1 FROM registration_access_grants WHERE token_hash=? AND claimed_session_id IS NULL AND expires_at>?").bind(payload.idempotencyKey.split('/')[1] ?? '', now).first());
      if (item.kind === "yorkeway_welcome") accessValid = now < '2027-01-01T00:00:00.000Z' && Boolean(await env.DB.prepare(`SELECT 1 FROM yorkeway_early_access s
        WHERE s.id=? AND s.status='subscribed'
          AND NOT EXISTS (SELECT 1 FROM marketing_contacts m WHERE m.email=s.email AND m.unsubscribed=1) AND NOT EXISTS (SELECT 1 FROM delivery_events d WHERE LOWER(TRIM(d.recipient))=s.email AND (d.status IN ('bounced','complained') OR (d.status='suppressed' AND d.provider_event_at IS NOT NULL)))`)
        .bind(payload.idempotencyKey.split('/')[1] ?? '').first());
      if (!accessValid) {
        await env.DB.prepare("UPDATE delivery_events SET status='suppressed',next_attempt_at=NULL,failure_reason='The access link expired or was cancelled before delivery.',updated_at=? WHERE id=?").bind(now,item.id).run();
        continue;
      }

      if (payload.idempotencyKey.startsWith('event-announcement/')) {
        const [,campaignId,contactId]=payload.idempotencyKey.split('/');
        const allowed=await env.DB.prepare(`SELECT 1 FROM event_audience_contacts a JOIN curated_event_records e ON e.slug=a.event_slug WHERE a.id=? AND a.consented_at IS NOT NULL AND a.consented_at > COALESCE(a.unsubscribed_at,'') AND NOT EXISTS (SELECT 1 FROM marketing_contacts mc WHERE mc.email=a.email AND mc.unsubscribed=1) AND e.removed_at IS NULL`).bind(contactId).first();
        if(!allowed){await env.DB.batch([
          env.DB.prepare("UPDATE delivery_events SET status='suppressed',next_attempt_at=NULL,updated_at=? WHERE id=?").bind(new Date().toISOString(),item.id),
          env.DB.prepare("UPDATE event_announcement_recipients SET status='skipped' WHERE campaign_id=? AND contact_id=?").bind(campaignId,contactId),
        ]);continue;}
      }
      if (await hostRsvpEmail(env.DB, item.kind, payload.idempotencyKey)) {
        await env.DB.prepare("UPDATE delivery_events SET status='suppressed',next_attempt_at=NULL,failure_reason='Host RSVP alerts use browser push only.',updated_at=? WHERE id=?").bind(now,item.id).run();
        continue;
      }
      if(payload.idempotencyKey.startsWith('organizer-signup/')) {
        const [,slug,,accountId]=payload.idempotencyKey.split('/');
        const allowed=await env.DB.prepare(`SELECT 1 FROM staff_event_assignments a JOIN staff_accounts s ON s.id=a.account_id JOIN curated_event_records e ON e.slug=a.event_slug LEFT JOIN event_registration_settings r ON r.event_slug=e.slug WHERE a.account_id=? AND a.event_slug=? AND s.status='active' AND s.role='organizer' AND s.normalized_email=? AND e.removed_at IS NULL AND COALESCE(r.notify_host,1)=1`).bind(accountId,slug,item.recipient).first();
        if(!allowed){await env.DB.prepare("UPDATE delivery_events SET status='suppressed',next_attempt_at=NULL WHERE id=?").bind(item.id).run();continue;}
      }
      if(/^(event-announcement|organizer-signup)\//u.test(payload.idempotencyKey))await new Promise(resolve=>setTimeout(resolve,200));
      if (!transactionalConfigured(env, provider)) {
        await env.DB.prepare("UPDATE delivery_events SET status='failed',next_attempt_at=?,failure_reason='Transactional email is not configured.',updated_at=? WHERE id=? AND status='queued'")
          .bind(new Date(Date.now() + 5 * 60_000).toISOString(),new Date().toISOString(),item.id).run();
        continue;
      }
      const response = await sendTransactional(env, provider, { recipient: item.recipient, kind: item.kind, subject: payload.subject, html: payload.html, text: payload.text, idempotencyKey: payload.idempotencyKey });
      const result = await response.json().catch(() => ({})) as { id?: string; name?:string; message?: string };
      if(response.status===429 || (provider === 'vps' && response.status === 503)) {
        await env.DB.prepare("UPDATE delivery_events SET status='failed',next_attempt_at=?,failure_reason=?,updated_at=? WHERE id=?").bind(quotaRetryAt(response,result.name),result.message??'Email provider quota reached.',new Date().toISOString(),item.id).run();continue;
      }
      if (!response.ok || !validTransactionalId(provider, result.id)) throw new Error(result.message ?? "Email retry was rejected.");
      await env.DB.prepare("UPDATE delivery_events SET status = 'sent', provider_id = ?, attempt_count = attempt_count + 1, failure_reason = NULL, next_attempt_at = NULL, updated_at = ? WHERE id = ? AND status='queued'")
        .bind(result.id, new Date().toISOString(), item.id).run();
      delivered += 1;
    } catch (error) {
      const nextAttempts = item.attemptCount + 1;
      const nextAt = nextAttempts < 3 ? new Date(Date.now() + nextAttempts * 5 * 60 * 1000).toISOString() : null;
      await env.DB.prepare("UPDATE delivery_events SET status = 'failed', attempt_count = ?, failure_reason = ?, next_attempt_at = ?, updated_at = ? WHERE id = ? AND status='queued'")
        .bind(nextAttempts, (error instanceof Error ? error.message : String(error)).slice(0, 500), nextAt, new Date().toISOString(), item.id).run();
    }
  }
  return { attempted: due.results.length, delivered };
}

export async function sendOperationalAlert(env: Cloudflare.Env, input: { source: string; severity: "warning" | "critical"; message: string; detail?: string | null }) {
  const duplicate = await env.DB.prepare(`
    SELECT id FROM system_alerts
    WHERE source = ? AND message = ? AND status != 'resolved' AND created_at >= datetime('now', '-60 minutes')
    LIMIT 1
  `).bind(input.source, input.message.slice(0, 240)).first<{ id: string }>();
  if (duplicate) return { id: duplicate.id, notified: false, duplicate: true };
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO system_alerts (id, source, severity, message, detail, status, created_at) VALUES (?, ?, ?, ?, ?, 'open', ?)`)
    .bind(id, input.source, input.severity, input.message.slice(0, 240), input.detail?.slice(0, 2000) ?? null, now).run();
  if (!env.OPS_ALERT_EMAIL) return { id, notified: false };
  const subject = `${input.severity === "critical" ? "Action needed" : "Heads up"}: ${input.message}`;
  const text = `${input.message}\n\nSource: ${input.source}\n${input.detail ?? "No extra detail."}\n\nOpen operations: https://tickets.becoreops.com/admin/operations`;
  const result = await sendEmail({
    db: env.DB,
    kind: "operational_alert",
    recipient: env.OPS_ALERT_EMAIL,
    subject,
    text,
    html: `<div style="max-width:560px;margin:auto;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#181914">${emailBrand}<p style="font-weight:700">Operations</p><h1 style="font-size:25px">${escapeHtml(input.message)}</h1><p><b>${escapeHtml(input.source)}</b></p><p>${escapeHtml(input.detail ?? "No extra detail.")}</p><p><a href="https://tickets.becoreops.com/admin/operations">Open event operations</a></p></div>`,
    idempotencyKey: `ops-alert/${id}`,
  });
  return { id, notified: result.sent };
}

export async function issueRecoveryGrant(input: {
  db: D1Database;
  normalizedEmail: string;
  origin: string;
  kind: DeliveryKind;
  order?: OrderForEmail;
  requestedIp?: string | null;
  ttlMinutes?: number;
  deliveryId?: string;
  confirmPlatformAnnouncements?: boolean;
}) {
  const token = createSecureToken();
  const grantId = crypto.randomUUID();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + (input.ttlMinutes ?? 20) * 60 * 1000).toISOString();
  const requestedIpHash = input.requestedIp ? await hashToken(input.requestedIp) : null;
  await input.db.prepare(`
    INSERT INTO attendee_recovery_grants (
      id, normalized_email, token_hash, expires_at, created_at, requested_ip_hash
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).bind(grantId, input.normalizedEmail, await hashToken(token), expiresAt, now.toISOString(), requestedIpHash).run();

  const confirmsAnnouncements = (input.order || input.confirmPlatformAnnouncements) ? await bindPlatformAnnouncementVerification(input.db, { email: input.normalizedEmail, grantType: "recovery", grantId, ...(input.confirmPlatformAnnouncements ? { explicitPreference: true as const } : { sourceId: input.order!.id }) }) : false;
  const announcementDisclosure = confirmsAnnouncements ? "Confirming this link also confirms the BeCore Tickets email updates you chose. You can unsubscribe at any time." : "";
  const recoveryUrl = `${input.origin}/api/customer/recovery/claim?token=${encodeURIComponent(token)}`;
  const name = input.order?.customerName?.trim() || "there";
  const event = input.order ? await input.db.prepare(`
    SELECT title, venue, area, image_url AS imageUrl,
      (removed_at IS NULL AND is_test_event=0 AND (status='published' OR (status='scheduled' AND scheduled_publish_at<=?))) AS publicArtwork,
      (SELECT poster_content_type FROM party_submissions WHERE id=curated_event_records.submission_id) AS imageContentType,
      schedule_label AS scheduleLabel, CASE WHEN schedule_status != 'coming_soon' THEN starts_at END AS startsAt
    FROM curated_event_records WHERE slug = ? LIMIT 1
  `).bind(now.toISOString(), input.order.eventSlug).first<{ title: string; venue: string; area: string; startsAt: string | null; scheduleLabel: string | null; imageUrl: string | null; imageContentType: string | null; publicArtwork: number }>() : null;
  const complimentary = input.order?.paymentProvider === "complimentary";
  const subject = input.kind === "payment_confirmation" && event
    ? `${event.title}: ${complimentary ? "your complimentary passes are ready" : "payment confirmed and tickets ready"}`
    : "Your Nights are ready to come back";
  const when = event ? (event.startsAt ? `${new Intl.DateTimeFormat("en-GH", { dateStyle: "full", timeStyle: "short", timeZone: "Africa/Accra" }).format(new Date(event.startsAt))} (Accra time)` : event.scheduleLabel || "Date to be announced") : "";
  const expiry = `${new Intl.DateTimeFormat("en-GH", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Accra" }).format(new Date(expiresAt))} (Accra time)`;
  const title = input.kind === "payment_confirmation" ? (complimentary ? "Your complimentary Night is ready." : "You’re going out.") : "Your nights missed you. Slightly.";
  const feeLabel = input.order?.eventSlug === guestListSlug ? guestListFeeLabel : "Booking fee";
  const receipt = input.order ? emailDetails([
    { label: "Booking reference", value: input.order.reference },
    { label: "Admissions", value: String(input.order.quantity) },
    { label: "Ticket subtotal", value: money(input.order.faceAmountMinor, input.order.currency) },
    { label: feeLabel, value: money(input.order.bookingFeeMinor, input.order.currency) },
    { label: complimentary ? "Complimentary total" : "Total paid", value: money(input.order.totalAmountMinor, input.order.currency) },
  ]) : "";
  const eventBlock = event ? emailEvent({ title: event.title, when, venue: [event.venue, event.area].filter(Boolean).join(", ") }) : "";
  const confirmation = input.kind === "payment_confirmation";
  const host = confirmation && event?.publicArtwork === 1 && input.order ? await findPrimaryHost(input.db, input.order.eventSlug) : null;
  const hostLine = emailHostLine(host);
  const intro = confirmation ? (complimentary ? "Your complimentary passes are sorted." : "Payment confirmed. Your tickets are sorted.") : "Your tickets, passes and receipts are one tap away.";
  const welcome = [hostLine, intro, confirmation ? "Now give the group chat the good news." : ""].filter(Boolean).join(" ");
  const nextStep = confirmation ? "Show each guest’s current QR at the door." : "";
  const note = `This private, one-time link expires ${expiry}. If you need a fresh one, request it from My Nights using the same email.`;
  const flyer = event ? emailFlyer({ url: event.imageUrl, title: event.title, isPublic: event.publicArtwork === 1, contentType: event.imageContentType }) : "";
  const html = customerEmail({
    title,
    preheader: confirmation ? (complimentary ? "Your complimentary passes are ready." : "Payment confirmed. Your ticket details are inside.") : "Your private link to tickets, passes and receipts.",
    body: emailParagraph(`${emailGreeting(input.order?.customerName)} ${escapeHtml(welcome)}`) + flyer + eventBlock + receipt + (nextStep ? emailParagraph(nextStep) : "") + (announcementDisclosure ? emailParagraph(announcementDisclosure) : ""),
    action: { label: "Open My Nights", url: recoveryUrl },
    note,
  });
  const plain = `${title}\n\nHi ${name},\n\n${welcome}\n\n${event ? `${event.title}\n${[event.venue, event.area].filter(Boolean).join(", ")}\n${when}\n\n` : ""}${input.order ? `Booking reference: ${input.order.reference}\nAdmissions: ${input.order.quantity}\nTicket subtotal: ${money(input.order.faceAmountMinor, input.order.currency)}\n${feeLabel}: ${money(input.order.bookingFeeMinor, input.order.currency)}\n${complimentary ? "Complimentary total" : "Total paid"}: ${money(input.order.totalAmountMinor, input.order.currency)}\n\n` : ""}${nextStep}\n\nOpen My Nights: ${recoveryUrl}\n\n${note}${announcementDisclosure ? `\n\n${announcementDisclosure}` : ""}\n\nNeed a hand? tickets@becoreops.com`;
  const idempotencyKey = `${input.kind}/${input.order?.id ?? grantId}/${grantId}`;
  return sendEmail({ db: input.db, kind: input.kind, recipient: input.normalizedEmail, subject, html, text: plain, idempotencyKey, orderId: input.order?.id, recoveryGrantId: grantId, deliveryId: input.deliveryId });
}

export async function sendTicketTransferEmail(input: {
  db: D1Database;
  transferId: string;
  recipientEmail: string;
  recipientName: string;
  senderName: string;
  eventTitle: string;
  eventDate: string;
  venue: string;
  claimUrl: string;
}) {
  const subject = `${input.senderName} sent you a ticket for ${input.eventTitle}`;
  const html = customerEmail({
    title: "A ticket for you.",
    preheader: `${input.senderName} sent you a ticket. Accept it into your own My Nights.`,
    body: emailParagraph(`${emailGreeting(input.recipientName)} <strong>${escapeHtml(input.senderName)}</strong> sent you one ticket. An excellent development.`) + emailEvent({ title: input.eventTitle, when: input.eventDate, venue: input.venue }) + emailParagraph("Accept it to move the ticket into your My Nights. The sender’s QR stops working only after you accept."),
    action: { label: "Accept my ticket", url: input.claimUrl },
    note: "Use this private link within 48 hours. If this was unexpected, ignore it and the ticket stays with the sender.",
  });
  const text = `${input.senderName} sent you a ticket for ${input.eventTitle}. An excellent development.\n${input.eventDate}\n${input.venue}\n\nAccept it: ${input.claimUrl}\n\nThe private link expires in 48 hours.`;
  return sendEmail({
    db: input.db,
    kind: "ticket_transfer",
    recipient: input.recipientEmail,
    subject,
    html,
    text,
    idempotencyKey: `ticket-transfer/${input.transferId}`,
    recoveryGrantId: input.transferId,
  });
}

export async function sendOrderConfirmation(db: D1Database, order: OrderForEmail, origin: string) {
  const existing = await db.prepare(`
    SELECT id FROM delivery_events
    WHERE order_id = ? AND kind = 'payment_confirmation'
    LIMIT 1
  `).bind(order.id).first();
  if (existing) return { sent: true, duplicate: true };
  return issueRecoveryGrant({ db, normalizedEmail: order.customerEmail.trim().toLowerCase(), origin, kind: "payment_confirmation", order, ttlMinutes: 7 * 24 * 60 });
}

export async function sendWaitlistOfferEmail(input: { db: D1Database; entryId: string; recipient: string; eventTitle: string; tierName: string; expiresAt: string; claimUrl: string }) {
  const subject = `${input.eventTitle}: a ticket found its way back`;
  const html = customerEmail({
    title: "The waitlist did its thing.",
    preheader: `${input.tierName} ticket available for ${input.eventTitle}.`,
    body: emailParagraph(`A ticket in <strong>${escapeHtml(input.tierName)}</strong> is available for you.`) + emailEvent({ title: input.eventTitle }),
    action: { label: "Take the ticket", url: input.claimUrl },
    note: `Complete payment by ${new Intl.DateTimeFormat("en-GH", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Accra" }).format(new Date(input.expiresAt))} (Accra time) to confirm your ticket. This private, one-time offer expires then.`,
  });
  const text = `${input.eventTitle}: ${input.tierName} is available.\n\nTake the ticket before ${input.expiresAt}: ${input.claimUrl}`;
  return sendEmail({ db: input.db, kind: "waitlist_offer", recipient: input.recipient, subject, html, text, idempotencyKey: `waitlist/${input.entryId}/${input.expiresAt}`, recoveryGrantId: input.entryId });
}

export async function sendAbandonedCheckoutEmail(input: { db: D1Database; orderId: string; recipient: string; eventTitle: string; eventUrl: string }) {
  const subject = `${input.eventTitle}: the payment did not finish`;
  const html = customerEmail({
    title: "That checkout left early.",
    preheader: "Your checkout was abandoned. No ticket was issued.",
    body: emailParagraph("Your payment didn’t finish, so no ticket was issued. You can start again below.") + emailEvent({ title: input.eventTitle }),
    action: { label: "Try the night again", url: input.eventUrl },
  });
  const text = `${input.eventTitle}: Paystack confirmed the checkout was abandoned. No ticket was issued. Start again: ${input.eventUrl}`;
  return sendEmail({ db: input.db, kind: "payment_recovery", recipient: input.recipient, subject, html, text, idempotencyKey: `payment-recovery/${input.orderId}`, orderId: input.orderId, recoveryGrantId: input.orderId });
}

export async function sendSupportUpdateEmail(input: { db: D1Database; caseId: string; recipient: string; subject: string; body: string; url: string }) {
  const subject = `${input.subject}: ticket support replied`;
  const html = customerEmail({
    title: "A reply for you.",
    preheader: `An update on ${input.subject}.`,
    body: emailParagraph(escapeHtml(input.body).replaceAll("\n", "<br>")),
    action: { label: "Open the conversation", url: input.url },
  });
  return sendEmail({ db: input.db, kind: "support_update", recipient: input.recipient, subject, html, text: `${input.body}\n\n${input.url}`, idempotencyKey: `support/${input.caseId}/${await hashToken(input.body)}`, recoveryGrantId: input.caseId });
}
