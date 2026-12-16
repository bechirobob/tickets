import { guestListSlug } from "../../../../lib/guest-list";
import { recoverInstallmentPayment } from "../../../../lib/seev-installments";
import { limitRequestBody } from '../../../../lib/request-body';
import { recoverSeevPayment, validSeevCheckoutUrl, verifyOrderPayment } from "../../../../lib/seevplus";
import {
  attendeeCookieHeader,
  attendeeSessionExpiry,
  createSecureToken,
  expiredAttendeeCookieHeader,
  hashToken,
  listAttendeeEvents,
  readAttendeeIdentity,
  readCookie,
} from "../../../../lib/attendee-auth";
import { deliverConfirmedOrder } from "../../../../lib/payment-operations";
import { mutationHasValidOrigin } from "../../../../lib/admin-session";
import { tableBalancePath } from "../../../../lib/event-table-payment-policy";

type ClaimRecord = {
  orderId: string;
  checkoutAttendeeId: string | null;
  eventSlug: string;
  customerEmail: string;
  customerPhone: string;
  customerName: string | null;
  orderStatus: string;
  paystackStatus: string | null;
  paymentProvider: string;
  expiresAt: string;
  claimedAt: string | null;
  tableReserved: number;
};

const tableReservation = `o.status='part_paid'
  AND EXISTS(SELECT 1 FROM installment_plans p WHERE p.order_id=o.id
    AND CASE WHEN json_valid(p.settlement_snapshot_json)
      THEN json_type(p.settlement_snapshot_json,'$.tableBalanceDueAt')='text' ELSE 0 END)`;

function paymentSession(record: { eventSlug: string; tableReserved: number }) {
  return { signedIn: true, eventSlug: record.eventSlug, ...(record.tableReserved ? { balanceUrl: tableBalancePath(record.eventSlug) } : {}) };
}

async function runtimeDb(): Promise<D1Database> {
  const { env } = await import("cloudflare:workers");
  return env.DB;
}

// Recover only the paid order claimed by this exact, still-active browser
// session. A matching email or a public payment reference is not ownership.
async function claimedPayment(db: D1Database, request: Request, reference?: string) {
  const token = readCookie(request.headers.get("cookie"));
  if (!token) return null;
  return db.prepare(`
    SELECT o.event_slug AS eventSlug, (${tableReservation}) AS tableReserved FROM attendee_sessions s
    JOIN attendee_profiles p ON p.id=s.attendee_id AND p.status='active'
    JOIN order_access_grants g ON g.claimed_session_id=s.id
    JOIN orders o ON o.id=g.order_id AND o.status IN ('paid','part_paid')
    WHERE s.token_hash=? AND s.revoked_at IS NULL AND s.expires_at>?
      AND (? IS NULL OR o.reference=?)
      AND ((${tableReservation}) OR EXISTS (SELECT 1 FROM tickets t JOIN ticket_assignments a ON a.ticket_id=t.id
        WHERE t.order_id=o.id AND t.status IN ('issued','checked_in')
          AND a.attendee_id=s.attendee_id AND a.status='active'))
    ORDER BY g.claimed_at DESC LIMIT 1
  `).bind(await hashToken(token), new Date().toISOString(), reference ?? null, reference ?? null).first<{ eventSlug: string; tableReserved: number }>();
}

export async function POST(request: Request) {
  const bounded = await limitRequestBody(request);
  if (bounded instanceof Response) return bounded;
  request = bounded;

  if (!mutationHasValidOrigin(request)) {
    return Response.json({ error: "This ticket request was not accepted." }, { status: 403, headers: { "cache-control": "no-store" } });
  }
  const body = await request.json().catch(()=>null) as { reference?: string; claim?: string; resumeCheckout?: boolean } | null;
  if (!body || typeof body.reference!=="string" || typeof body.claim!=="string" || body.reference.length>200) return Response.json({error:"Open the complete link from your checkout."},{status:400});
  const reference = body.reference?.trim() ?? "";
  const claim = body.claim?.trim() ?? "";
  if (!reference || claim.length < 40 || claim.length > 128) {
    return Response.json({ error: "That ticket link arrived missing a piece. Open the original checkout tab." }, { status: 400 });
  }

  const db = await runtimeDb();
  const claimHash = await hashToken(claim);
  const now = new Date().toISOString();
  const findClaimRecord = () => db.prepare(`
    SELECT o.id AS orderId, o.checkout_attendee_id AS checkoutAttendeeId, o.event_slug AS eventSlug, o.customer_email AS customerEmail,
           o.customer_phone AS customerPhone, o.customer_name AS customerName, o.status AS orderStatus, o.payment_provider AS paymentProvider, o.paystack_status AS paystackStatus,
           g.expires_at AS expiresAt, g.claimed_at AS claimedAt, (${tableReservation}) AS tableReserved
    FROM order_access_grants g
    JOIN orders o ON o.id = g.order_id
    WHERE o.reference = ? AND g.token_hash = ?
    LIMIT 1
  `).bind(reference, claimHash).first<ClaimRecord>();
  let record = await findClaimRecord();

  if (record?.claimedAt) {
    const existing = await claimedPayment(db, request, reference);
    if (existing) return Response.json(paymentSession(existing), { headers: { "cache-control": "no-store" } });
  }

  if (!record || record.expiresAt <= now || record.claimedAt) {
    return Response.json({ error: "That ticket link already did its one job—or took too long getting here." }, { status: 401 });
  }
  if (["payment_pending", "expired", "failed"].includes(record.orderStatus)) {
    const { env } = await import("cloudflare:workers");
    if (record.paymentProvider === "seevplus" || env.PAYSTACK_SECRET_KEY) {
      try {
        const installment = await db.prepare(`SELECT c.id FROM installment_charges c WHERE c.order_id=? ORDER BY CASE WHEN c.state IN ('pending','review') THEN 0 ELSE 1 END,c.created_at DESC,c.id DESC LIMIT 1`).bind(record.orderId).first<{id:string}>();
        const verified = installment ? await recoverInstallmentPayment(env,installment.id) : record.paymentProvider === "seevplus"
          ? await recoverSeevPayment(env, reference, new URL(request.url).origin)
          : await verifyOrderPayment(env, reference);
        if (verified.result === "checkout") return Response.json({ pending: true, authorizationUrl: verified.authorizationUrl }, { status: 202, headers: { "cache-control": "no-store" } });
        if (verified.result === "paid") {
          if (record.paymentProvider !== "seevplus" && "order" in verified) await deliverConfirmedOrder(db, verified.order, new URL(request.url).origin);
        }
        if (record.paymentProvider === "seevplus" && body.resumeCheckout === true && verified.result === "pending") {
          const session = installment
            ? await db.prepare(`SELECT s.checkout_url AS url FROM installment_checkout_sessions s JOIN installment_charges c ON c.id=s.charge_id WHERE c.id=? AND c.order_id=? AND c.state='pending'`).bind(installment.id,record.orderId).first<{url:string|null}>()
            : await db.prepare("SELECT checkout_url AS url FROM seev_checkout_sessions WHERE order_id = ?").bind(record.orderId).first<{ url: string | null }>();
          if (validSeevCheckoutUrl(session?.url)) return Response.json({ pending: true, authorizationUrl: session.url }, { status: 202, headers: { "cache-control": "no-store" } });
        }
        record = await findClaimRecord();
      } catch (error) {
        console.error(JSON.stringify({ message: "payment return verification failed", reference, error: error instanceof Error ? error.message : String(error) }));
      }
    }
    if (!record || record.orderStatus === "payment_pending") {
      return Response.json({ pending: true }, { status: 202, headers: { "cache-control": "no-store" } });
    }
  }
  if (!["paid", "part_paid"].includes(record.orderStatus)) {
    if (record.eventSlug === guestListSlug && record.paymentProvider === "paystack" && record.orderStatus === "failed") {
      if (record.paystackStatus === "abandoned" || record.paystackStatus === "failed") {
        return Response.json({ paymentOutcome: record.paystackStatus === "abandoned" ? "cancelled" : "declined" }, { status: 409, headers: { "cache-control": "no-store" } });
      }
    }
    return Response.json({ error: "This order does not have an active ticket." }, { status: 409 });
  }

  const issued = await db.prepare(`
    SELECT id FROM tickets
    WHERE order_id = ? AND status IN ('issued', 'checked_in', 'voided')
    ORDER BY issued_at, id
  `).bind(record.orderId).all<{ id: string }>();
  if (!issued.results.length && !record.tableReserved) {
    return Response.json({ pending: true }, { status: 202, headers: { "cache-control": "no-store" } });
  }

  const normalizedEmail = record.customerEmail.trim().toLowerCase();
  // A payment-return claim proves ownership of this order, not control of the
  // email address typed at checkout. Keep it isolated until inbox verification.
  const identity = await readAttendeeIdentity(db, request.headers.get('cookie'));
  const retain = identity?.attendeeId === record.checkoutAttendeeId ? identity : null;
  const attendeeId = retain?.attendeeId ?? `order_att_${crypto.randomUUID()}`;
  const fallbackName = normalizedEmail.split("@")[0]?.replace(/[._-]+/gu, " ").slice(0, 40) || "Guest";
  const displayName = (record.customerName?.trim() || fallbackName).slice(0, 50);
  const existingToken = retain ? readCookie(request.headers.get('cookie')) : null;
  const existingSession = existingToken ? await db.prepare('SELECT id FROM attendee_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?').bind(await hashToken(existingToken),now).first<{id:string}>() : null;
  const sessionToken = existingSession ? existingToken! : createSecureToken();
  const sessionId = existingSession?.id ?? crypto.randomUUID();
  const sessionHash = await hashToken(sessionToken);
  const ownsClaim = `
    EXISTS (
      SELECT 1 FROM order_access_grants
      WHERE order_id = ? AND claimed_session_id = ?
    )
  `;
  const statements = [
    db.prepare(`
      UPDATE order_access_grants
      SET claimed_at = ?, claimed_session_id = ?
      WHERE order_id = ? AND claimed_at IS NULL
    `).bind(now, sessionId, record.orderId),
    db.prepare(`
      INSERT INTO attendee_profiles (id, normalized_email, phone, display_name, email_verified_at, status, created_at, updated_at)
      SELECT ?, ?, ?, ?, NULL, 'active', ?, ?
      WHERE ${ownsClaim} AND NOT EXISTS (SELECT 1 FROM attendee_profiles WHERE id=?)
    `).bind(attendeeId, normalizedEmail, record.customerPhone, displayName, now, now, record.orderId, sessionId, attendeeId),
    ...issued.results.map((ticket) => db.prepare(`
      INSERT INTO ticket_assignments (ticket_id, attendee_id, assigned_by, status, assigned_at)
      SELECT ?, ?, ?, 'active', ?
      WHERE ${ownsClaim}
      ON CONFLICT(ticket_id) DO UPDATE SET attendee_id=excluded.attendee_id,assigned_by=excluded.assigned_by,assigned_at=excluded.assigned_at
      WHERE ticket_assignments.assigned_by=? AND ticket_assignments.attendee_id=? AND ticket_assignments.status='active'
    `).bind(ticket.id, attendeeId, `order:${record.orderId}`, now, record.orderId, sessionId, `checkout:${record.orderId}`, record.checkoutAttendeeId)),
    db.prepare(`
      INSERT INTO attendee_sessions (id, attendee_id, token_hash, expires_at, created_at, last_seen_at)
      SELECT ?, ?, ?, ?, ?, ?
      WHERE ${ownsClaim} AND NOT EXISTS (SELECT 1 FROM attendee_sessions WHERE id=?)
    `).bind(sessionId, attendeeId, sessionHash, attendeeSessionExpiry(), now, now, record.orderId, sessionId, sessionId),
    db.prepare(`INSERT OR IGNORE INTO attendee_notifications (id,attendee_id,event_slug,kind,title,body,url,source_id,created_at)
      SELECT ?,?,?,'purchase_confirmation','Your ticket is confirmed','Your QR ticket and receipt are ready in My Nights.',?,?,?
      WHERE ${ownsClaim} AND EXISTS (SELECT 1 FROM tickets t JOIN ticket_assignments a ON a.ticket_id=t.id WHERE t.order_id=? AND a.attendee_id=? AND a.status='active')`)
      .bind(crypto.randomUUID(),attendeeId,record.eventSlug,`/my-nights/${record.eventSlug}?view=passes`,`payment-confirmation/${record.orderId}`,now,record.orderId,sessionId,record.orderId,attendeeId),
  ];
  const [claimResult] = await db.batch(statements);
  if (claimResult.meta.changes !== 1) {
    return Response.json(
      { error: "That ticket link already did its one job." },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }

  return Response.json(
    paymentSession(record),
    { headers: { "cache-control": "no-store", "set-cookie": attendeeCookieHeader(sessionToken) } },
  );
}

export async function GET(request: Request) {
  const db = await runtimeDb();
  if (new URL(request.url).searchParams.get("paymentReturn") === "1") {
    const payment = await claimedPayment(db, request);
    return payment
      ? Response.json(paymentSession(payment), { headers: { "cache-control": "no-store" } })
      : Response.json({ error: "We couldn’t reopen this payment. Open My Nights to recover your ticket using your booking email. Don’t pay again." }, { status: 401, headers: { "cache-control": "no-store" } });
  }
  const identity = await readAttendeeIdentity(db, request.headers.get("cookie"));
  if (!identity) {
    return Response.json({ signedIn: false }, { status: 401, headers: { "cache-control": "no-store" } });
  }
  const events = await listAttendeeEvents(db, identity.attendeeId);
  return Response.json({ signedIn: true, attendee: identity, events }, { headers: { "cache-control": "no-store" } });
}

export async function DELETE(request: Request) {
  const bounded = await limitRequestBody(request);
  if (bounded instanceof Response) return bounded;
  request = bounded;

  if (!mutationHasValidOrigin(request)) {
    return Response.json({ error: "This sign-out request was not accepted." }, { status: 403, headers: { "cache-control": "no-store" } });
  }
  const token = readCookie(request.headers.get("cookie"));
  if (token) {
    const db = await runtimeDb();
    await db.prepare("UPDATE attendee_sessions SET revoked_at = ? WHERE token_hash = ?")
      .bind(new Date().toISOString(), await hashToken(token)).run();
  }
  return Response.json(
    { signedOut: true },
    { headers: { "cache-control": "no-store", "set-cookie": expiredAttendeeCookieHeader() } },
  );
}
