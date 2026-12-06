import { limitRequestBody } from '../../../../lib/request-body';
import { ProviderCaseError, readProviderCases, readReviewCaptures, recordProviderCase, type ReviewCapture } from "../../../../lib/provider-operation-tracking";
import { verifyOrderPayment } from "../../../../lib/seevplus";
import { hasPermission, mutationHasValidOrigin, readAdminSession, recordAudit, requestMetadata } from "../../../../lib/admin-session";
import { issueRecoveryGrant } from "../../../../lib/email-delivery";
import { deliverConfirmedOrder, expireReservations, initiatePaystackRefund, runDailyReconciliation } from "../../../../lib/payment-operations";
import { buildDisputeEvidence, resolvePaystackDispute } from "../../../../lib/operational-finance";

export const dynamic = "force-dynamic";

async function orderForDelivery(db: D1Database, orderId: string) {
  return db.prepare(`
    SELECT id, reference, event_slug AS eventSlug, customer_email AS customerEmail,
           customer_name AS customerName, face_amount_minor AS faceAmountMinor,
           booking_fee_minor AS bookingFeeMinor, total_amount_minor AS totalAmountMinor,
           currency, quantity, paid_at AS paidAt
    FROM orders WHERE id = ? AND status = 'paid' LIMIT 1
  `).bind(orderId).first<{
    id: string; reference: string; eventSlug: string; customerEmail: string; customerName: string | null;
    faceAmountMinor: number; bookingFeeMinor: number; totalAmountMinor: number; currency: string; quantity: number; paidAt: string | null;
  }>();
}

export async function GET(request: Request) {
  const { env } = await import("cloudflare:workers");
  const session = await readAdminSession(request.headers.get("cookie"), env.DB);
  if (!session || !hasPermission(session, "orders.manage")) return Response.json({ error: "Finance access is required." }, { status: 403 });
  await expireReservations(env.DB);
  const url = new URL(request.url);
  const query = url.searchParams.get("q")?.trim().slice(0, 120) ?? "";
  const status = url.searchParams.get("status")?.trim() ?? "";
  const requestedPage = Math.max(1, Math.min(10_000, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1));
  const pageSize = 10;
  const provider = url.searchParams.get("provider") ?? "";
  const eventSlug = url.searchParams.get("event") ?? "";
  const includeRemoved = url.searchParams.get("removed") === "1" ? 1 : 0;
  if (provider && !["paystack", "seevplus", "rsvp"].includes(provider)) return Response.json({ error: "Choose a valid payment method." }, { status: 400 });
  const search = query;
  const totalRow = await env.DB.prepare(`
    SELECT COUNT(*) AS total
    FROM orders
    WHERE (? = '' OR instr(lower(orders.reference), lower(?)) > 0 OR instr(lower(orders.customer_email), lower(?)) > 0 OR instr(lower(orders.customer_phone), lower(?)) > 0 OR instr(lower(orders.customer_name), lower(?)) > 0)
      AND (? = '' OR orders.status = ?)
      AND (? = '' OR orders.payment_provider = ?) AND (? = '' OR orders.event_slug = ?)
      AND (? = 1 OR NOT EXISTS (SELECT 1 FROM curated_event_records removed WHERE removed.slug = orders.event_slug AND removed.removed_at IS NOT NULL))
  `).bind(query, search, search, search, search, status, status, provider, provider, eventSlug, eventSlug, includeRemoved).first<{ total: number }>();
  const total = Number(totalRow?.total ?? 0);
  const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
  const offset = (page - 1) * pageSize;
  const [orders, runs, disputes, settlements, eventOptions] = await Promise.all([
    env.DB.prepare(`
    SELECT orders.id, orders.reference, orders.event_slug AS eventSlug,
           COALESCE(event.title, orders.event_slug) AS eventTitle,
           orders.ticket_type AS ticketType, orders.unit_quantity AS unitQuantity,
           orders.quantity, orders.total_amount_minor AS totalAmountMinor, orders.refunded_amount_minor AS refundedAmountMinor,
           orders.currency, orders.customer_email AS customerEmail,
           orders.customer_phone AS customerPhone, orders.customer_name AS customerName,
           orders.status, orders.payment_provider AS paymentProvider,
           COALESCE(orders.provider_reference, orders.paystack_reference) AS providerReference,
           COALESCE(orders.provider_status, orders.paystack_status) AS providerStatus,
           orders.payment_environment AS paymentEnvironment, orders.failure_reason AS failureReason,
           orders.refund_status AS refundStatus, orders.dispute_status AS disputeStatus,
           orders.reservation_expires_at AS reservationExpiresAt,
           orders.created_at AS createdAt, orders.paid_at AS paidAt, orders.payment_verified_at AS paymentVerifiedAt,
           (SELECT COUNT(*) FROM tickets WHERE tickets.order_id = orders.id AND tickets.status IN ('issued','checked_in')) AS issuedTicketCount,
           (SELECT status FROM delivery_events WHERE delivery_events.order_id = orders.id AND kind = 'payment_confirmation' ORDER BY created_at DESC LIMIT 1) AS deliveryStatus,
           (SELECT COUNT(*) FROM tickets WHERE tickets.order_id = orders.id AND tickets.status = 'checked_in') AS checkedInCount,
           (SELECT status FROM payment_refunds WHERE payment_refunds.order_id = orders.id ORDER BY requested_at DESC LIMIT 1) AS latestRefundStatus
    FROM orders LEFT JOIN curated_event_records event ON event.slug = orders.event_slug
    WHERE (? = '' OR instr(lower(orders.reference), lower(?)) > 0 OR instr(lower(orders.customer_email), lower(?)) > 0 OR instr(lower(orders.customer_phone), lower(?)) > 0 OR instr(lower(orders.customer_name), lower(?)) > 0)
      AND (? = '' OR orders.status = ?)
      AND (? = '' OR orders.payment_provider = ?) AND (? = '' OR orders.event_slug = ?)
      AND (? = 1 OR NOT EXISTS (SELECT 1 FROM curated_event_records removed WHERE removed.slug = orders.event_slug AND removed.removed_at IS NOT NULL))
    ORDER BY orders.created_at DESC LIMIT ? OFFSET ?
  `).bind(query, search, search, search, search, status, status, provider, provider, eventSlug, eventSlug, includeRemoved, pageSize, offset).all<Record<string, unknown>>(),
    env.DB.prepare("SELECT * FROM reconciliation_runs ORDER BY created_at DESC LIMIT 20").all<Record<string, unknown>>(),
    env.DB.prepare("SELECT * FROM payment_disputes WHERE status NOT IN ('resolved', 'accepted') ORDER BY updated_at DESC LIMIT 50").all<Record<string, unknown>>(),
    env.DB.prepare("SELECT * FROM event_settlements ORDER BY period_end DESC, event_slug LIMIT 100").all<Record<string, unknown>>(),
    env.DB.prepare("SELECT slug, title FROM curated_event_records WHERE removed_at IS NULL ORDER BY starts_at DESC").all(),
  ]);
  const installmentDetails = new Map<string, {collectedMinor:number;balanceMinor:number;charges:Array<{id:string;amountMinor:number;state:string;providerReference:string|null;reviewCapture?:ReviewCapture}>}>();
  if(orders.results.length){
    const ids=orders.results.map(order=>String(order.id));
    const placeholders=ids.map(()=>'?').join(',');
    const plans=await env.DB.prepare(`SELECT p.order_id AS orderId,p.total_minor AS totalMinor,
      COALESCE((SELECT SUM(c.amount_minor) FROM installment_charges c WHERE c.order_id=p.order_id AND c.state='confirmed'),0) AS collectedMinor
      FROM installment_plans p WHERE p.order_id IN (${placeholders})`).bind(...ids).all<{orderId:string;totalMinor:number;collectedMinor:number}>();
    const charges=await env.DB.prepare(`SELECT id,order_id AS orderId,amount_minor AS amountMinor,state,provider_reference AS providerReference
      FROM installment_charges WHERE order_id IN (${placeholders}) ORDER BY created_at,id`).bind(...ids).all<{id:string;orderId:string;amountMinor:number;state:string;providerReference:string|null}>();
    const captures=await readReviewCaptures(env.DB, plans.results.map(plan=>plan.orderId));
    for(const plan of plans.results) installmentDetails.set(plan.orderId,{collectedMinor:plan.collectedMinor,balanceMinor:plan.totalMinor-plan.collectedMinor,
      charges:charges.results.filter(charge=>charge.orderId===plan.orderId).map(({id,amountMinor,state,providerReference})=>{
        const reviewCapture=captures.get(id);
        return {id,amountMinor,state,providerReference,...(reviewCapture ? {reviewCapture} : {})};
      })});
  }
  const providerCases = await readProviderCases(env.DB, orders.results.map(order => String(order.id)));
  return Response.json({ orders: orders.results.map(order => ({ ...order, installment: installmentDetails.get(String(order.id)) ?? null, providerCases: providerCases.filter(item => item.orderId === order.id) })), total, page, pageSize, events: eventOptions.results, reconciliationRuns: runs.results, disputes: disputes.results, settlements: settlements.results }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  const bounded = await limitRequestBody(request);
  if (bounded instanceof Response) return bounded;
  request = bounded;

  const { env } = await import("cloudflare:workers");
  const session = await readAdminSession(request.headers.get("cookie"), env.DB);
  if (!session || !hasPermission(session, "orders.manage")) return Response.json({ error: "Finance access is required." }, { status: 403 });
  if (!mutationHasValidOrigin(request)) return Response.json({ error: "This request was not accepted." }, { status: 403 });
  let body: { action?: string; orderId?: string; reason?: string; periodStart?: string; periodEnd?: string; amountMinor?: number; ticketIds?: string[]; disputeId?: string; resolution?: "merchant-accepted" | "declined"; [key: string]: unknown };
  try {
    const value: unknown = await request.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid body");
    body = value as typeof body;
  } catch { return Response.json({ error: "Enter valid operation details." }, { status: 400 }); }
  if (!env.PAYSTACK_SECRET_KEY && ["refund", "reconcile", "dispute_resolve"].includes(body.action ?? "")) return Response.json({ error: "Paystack credentials are not configured." }, { status: 503 });
  try {
    if (body.action === "record_provider_case") {
      return Response.json(await recordProviderCase(env.DB, session, body), { headers: { "cache-control": "no-store" } });
    }
    if (body.action === "expire") {
      const result = await expireReservations(env.DB);
      await recordAudit(env.DB, { session, action: "payments.expire_reservations", targetType: "inventory", outcome: "success", requestId: requestMetadata(request).requestId });
      return Response.json(result);
    }
    if (body.action === "verify") {
      const order = await env.DB.prepare("SELECT id, reference, payment_provider AS provider FROM orders WHERE id = ?").bind(body.orderId ?? "").first<{ id: string; reference: string; provider: string }>();
      if (!order) return Response.json({ error: "Order not found." }, { status: 404 });
      if (order.provider === "rsvp") return Response.json({ error: "This is a free RSVP. Manage it under Events & inventory." }, { status: 400 });
      const result = await verifyOrderPayment(env, order.reference);
      if (result.result === "paid" && "order" in result) await deliverConfirmedOrder(env.DB, result.order, new URL(request.url).origin);
      await recordAudit(env.DB, { session, action: "payments.verify", targetType: "order", targetId: order.id, outcome: "success", detail: result.result, requestId: requestMetadata(request).requestId });
      return Response.json({ result: result.result, providerStatus: "providerStatus" in result ? result.providerStatus : undefined });
    }
    if (body.action === "refund") {
      if (!body.orderId) return Response.json({ error: "Choose an order." }, { status: 400 });
      const result = await initiatePaystackRefund(env.DB, { orderId: body.orderId, actor: `${session.actor} <${session.email}>`, reason: body.reason ?? "", secret: env.PAYSTACK_SECRET_KEY, amountMinor: body.amountMinor, ticketIds: body.ticketIds });
      await recordAudit(env.DB, { session, action: "payments.refund_requested", targetType: "order", targetId: body.orderId, outcome: "success", requestId: requestMetadata(request).requestId });
      return Response.json(result);
    }
    if (body.action === "dispute_evidence") {
      const evidence = await buildDisputeEvidence(env.DB, body.disputeId ?? "");
      await recordAudit(env.DB, { session, action: "payments.dispute_evidence", targetType: "dispute", targetId: body.disputeId, outcome: "success", requestId: requestMetadata(request).requestId });
      return Response.json({ evidence });
    }
    if (body.action === "dispute_resolve") {
      if (!['merchant-accepted','declined'].includes(body.resolution ?? '')) throw new Error('Choose a valid dispute resolution.');
      const dispute = await env.DB.prepare(`SELECT d.paystack_dispute_id AS providerId,
        o.total_amount_minor-o.refunded_amount_minor AS remainingAmount
        FROM payment_disputes d LEFT JOIN orders o ON o.id=d.order_id AND o.payment_provider='paystack'
        WHERE d.id=? AND d.status NOT IN ('resolved','accepted') LIMIT 1`)
        .bind(body.disputeId ?? "").first<{ providerId: string | null; remainingAmount: number | null }>();
      if (!dispute?.providerId) throw new Error("The provider dispute reference is missing.");
      const amountMinor=body.amountMinor ?? dispute.remainingAmount ?? undefined;
      if (body.resolution==='merchant-accepted' && (!Number.isSafeInteger(amountMinor) || amountMinor! < 1 || dispute.remainingAmount===null || amountMinor! > dispute.remainingAmount)) throw new Error('Choose a dispute refund amount within the verified remaining balance.');
      const result = await resolvePaystackDispute(env.PAYSTACK_SECRET_KEY, {
        providerDisputeId: dispute.providerId, resolution: body.resolution!,
        amountMinor: body.resolution==='merchant-accepted' ? amountMinor : undefined,
        reason: typeof body.reason==='string' ? body.reason : undefined,
        uploadedFilename: typeof body.uploadedFilename==='string' ? body.uploadedFilename : undefined,
        evidenceId: typeof body.evidenceId==='string' ? body.evidenceId : undefined,
      });
      await recordAudit(env.DB, { session, action: "payments.dispute_resolved", targetType: "dispute", targetId: body.disputeId, outcome: "success", detail: body.resolution, requestId: requestMetadata(request).requestId });
      return Response.json({ result });
    }
    if (body.action === "resend") {
      const order = await orderForDelivery(env.DB, body.orderId ?? "");
      if (!order) return Response.json({ error: "Order not found." }, { status: 404 });
      const result = await issueRecoveryGrant({ db: env.DB, normalizedEmail: order.customerEmail, origin: new URL(request.url).origin, kind: "payment_confirmation", order, ttlMinutes: 7 * 24 * 60,
        deliveryId: `payment-confirmation-resend/${order.id}/${crypto.randomUUID()}` });
      await recordAudit(env.DB, { session, action: "tickets.delivery_requested", targetType: "order", targetId: order.id, outcome: "success", requestId: requestMetadata(request).requestId });
      return Response.json(result);
    }
    if (body.action === "reconcile") {
      const periodEnd = body.periodEnd ? new Date(body.periodEnd).toISOString() : new Date().toISOString();
      const periodStart = body.periodStart ? new Date(body.periodStart).toISOString() : new Date(new Date(periodEnd).getTime() - 24 * 60 * 60 * 1000).toISOString();
      if (periodStart >= periodEnd) throw new Error("The reconciliation period is invalid.");
      const result = await runDailyReconciliation(env.DB, { secret: env.PAYSTACK_SECRET_KEY, periodStart, periodEnd, actor: `${session.actor} <${session.email}>` });
      await recordAudit(env.DB, { session, action: "payments.reconciled", targetType: "reconciliation", targetId: "id" in result ? String(result.id) : null, outcome: "success", requestId: requestMetadata(request).requestId });
      return Response.json(result);
    }
    return Response.json({ error: "Invalid operation." }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "The payment operation failed." }, { status: error instanceof ProviderCaseError ? error.status : 400 });
  }
}
