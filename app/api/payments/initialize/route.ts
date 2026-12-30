import { guestListSlug } from "../../../../lib/guest-list";
import { installmentSettings } from "../../../../lib/installment-settings";
import { openTableBalanceDeadline } from "../../../../lib/event-table-payment-policy";
import { nextInstallmentMinor, tableDepositMinor } from "../../../../lib/installment-policy";
import { createInstallmentCheckout } from "../../../../lib/seev-installments";
import { preparePlatformAnnouncementChoice } from "../../../../lib/platform-announcements";
import { limitRequestBody } from '../../../../lib/request-body';
import { couponQuote, couponUsage } from '../../../../lib/organizer-promotions';
import { paystackAvailable, paystackEnvironment, paystackForFullMobileMoney } from "../../../../lib/paystack-environment";
import { registrationSettings, registrationsOpen } from "../../../../lib/registrations";
import { createSeevCheckout, seevAvailable, seevCryptoAvailable, seevEnvironment } from "../../../../lib/seevplus";
import { createSecureToken, hashToken, readAttendeeIdentity } from "../../../../lib/attendee-auth";
import { resolveTicketSelection } from "../../../../lib/ticket-selection";
import { isTableTier } from "../../../../lib/ticket-tiers";
import { findCuratedEvent } from "../../../events";
import { hashToken as hashStaffToken, mutationHasValidOrigin, requestMetadata, recordSecurityEvent } from "../../../../lib/admin-session";
import { enforceRateLimit } from "../../../../lib/security-controls";
import { purchasePolicyKeys, recordPolicyConsents } from "../../../../lib/policies";
import { recordProductMetric } from "../../../../lib/product-analytics";
import { replayPaymentAttempt } from "../../../../lib/payment-attempts";
import { isRetiredCheckoutEvent } from "../../../../lib/retired-checkout";

const RESERVATION_MINUTES = 15;
const paystackProviders = { mtn: "mtn", telecel: "vod", at: "atl" } as const;

export async function POST(request: Request) {
  const bounded = await limitRequestBody(request);
  if (bounded instanceof Response) return bounded;
  request = bounded;

  if (!mutationHasValidOrigin(request)) return Response.json({ error: "This payment request was not accepted." }, { status: 403 });
  type PaymentBody = { paymentChoice?: "installment" | "balance"; couponCode?: string; paymentProvider?: string; eventSlug?: string; ticketTierId?: string; quantity?: number; email?: string; phone?: string; paymentMethod?: string; network?: string; fullName?: string; acceptedPolicies?: boolean; announcementsOptIn?: boolean; platformAnnouncementsOptIn?: boolean; offer?: string | null; promoterCode?: string | null; expectedTotalMinor?: number };
  let body: PaymentBody;
  try {
    const value: unknown = await request.json();
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid body");
    const fields = value as Record<string, unknown>;
    for (const field of ["paymentProvider", "eventSlug", "ticketTierId", "email", "phone", "paymentMethod", "network", "fullName", "offer", "promoterCode", "couponCode"]) {
      if (fields[field] != null && (typeof fields[field] !== "string" || (fields[field] as string).length > 320)) throw new Error("Invalid field");
    }
    body = value as PaymentBody;
  } catch {
    return Response.json({ error: "Send valid checkout details." }, { status: 400 });
  }
  // Keep the retired demo identity blocked before runtime access, rate limits,
  // idempotency claims, inventory reservations or any provider interaction.
  if (isRetiredCheckoutEvent(body.eventSlug)) return Response.json({ error: "This checkout preview has been retired. Live payment is not allowed." }, { status: 400, headers: { "cache-control": "no-store" } });
  if (body.acceptedPolicies !== true) return Response.json({ error: "Accept the ticket, refund and privacy terms before payment." }, { status: 400 });
  const eventSlug = body.eventSlug?.trim() ?? "";
  const shukoPaystackLaunch = eventSlug === "shuko-clubhouse";
  if (shukoPaystackLaunch && ((body.paymentProvider ?? "paystack") !== "paystack" || body.paymentMethod === "crypto")) {
    return Response.json({ error: "Choose Paystack MoMo or card for Shuko Clubhouse." }, { status: 400, headers: { "cache-control": "no-store" } });
  }
  const { env } = await import("cloudflare:workers");
  const metadata = requestMetadata(request);
  const email = body.email?.trim().toLowerCase() ?? "";
  const phone = body.phone?.replace(/[^\d+]/gu, "") ?? "";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email) || phone.length < 7 || phone.length > 40) return Response.json({ error: "A valid email and phone number are required." }, { status: 400 });
  const [ipRateAllowed, customerRateAllowed] = await Promise.all([
    enforceRateLimit(env.PAYMENT_NETWORK_RATE_LIMITER, `payment-ip:${await hashStaffToken(metadata.ip || "anonymous")}`),
    enforceRateLimit(env.PAYMENT_RATE_LIMITER, `payment-customer:${await hashStaffToken(email)}`),
  ]);
  if (!ipRateAllowed || !customerRateAllowed) {
    await recordSecurityEvent(env.DB, { kind: "rate_limited", subject: email || metadata.ip, path: "/api/payments/initialize", requestId: metadata.requestId });
    return Response.json({ error: "Too many payment attempts. Wait a minute and try again." }, { status: 429 });
  }
  const attemptKey = request.headers.get("idempotency-key");
  if (attemptKey && !/^[a-f0-9-]{36,80}$/iu.test(attemptKey)) return Response.json({ error: "Invalid payment attempt." }, { status: 400 });
  const attemptHash = attemptKey ? await hashToken(attemptKey) : null;
  const requestHash = await hashToken(JSON.stringify([eventSlug, body.ticketTierId ?? "general", body.quantity, body.email?.trim().toLowerCase(), body.phone?.replace(/[^\d+]/gu, ""), body.paymentMethod ?? "mobile_money", body.network, body.fullName?.trim(), body.offer, body.promoterCode, body.acceptedPolicies, body.expectedTotalMinor, body.paymentProvider ?? "paystack", body.announcementsOptIn === true, body.couponCode?.trim().toUpperCase() ?? "", ...(body.platformAnnouncementsOptIn === true ? ["becore-platform-announcements:v1:true"] : []), ...(body.paymentChoice ? [`payment-choice:v1:${body.paymentChoice}`] : [])]));
  if (attemptHash) {
    const replay = await replayPaymentAttempt(env.DB, attemptHash, requestHash);
    if (replay) return replay;
  }
  const event = await findCuratedEvent(eventSlug);
  const candidateTier = event?.ticketTiers.find((tier) => tier.id === (body.ticketTierId ?? "general"));
  const offerToken = body.offer?.trim() ?? "";
  const offer = offerToken && candidateTier ? await env.DB.prepare(`
    SELECT id FROM event_waitlist_entries WHERE event_slug = ? AND ticket_tier_id = ?
      AND offer_token_hash = ? AND status = 'offered' AND offer_expires_at > ? LIMIT 1
  `).bind(eventSlug, candidateTier.recordId, await hashToken(offerToken), new Date().toISOString()).first<{ id: string }>() : null;
  if (offerToken && !offer) return Response.json({ error: "That waitlist offer has expired or belongs to another ticket." }, { status: 410 });
  const selectableEvent = event && offer && candidateTier ? { ...event, eventState: "on_sale" as const, ticketTiers: event.ticketTiers.map((tier) => tier.id === candidateTier.id ? { ...tier, status: "available" as const, remainingAdmissions: Math.max(tier.remainingAdmissions, tier.admissionsPerUnit) } : tier) } : event;
  const selection = selectableEvent ? resolveTicketSelection(selectableEvent, body.ticketTierId ?? "general", body.quantity) : null;
  if (!event || !selection) return Response.json({ error: "That ticket tier is unavailable. Refresh the page and choose an available ticket." }, { status: 400 });
  const registration = await registrationSettings(env.DB, eventSlug);
  if (!registration || registration.mode !== "paid" || !registrationsOpen(registration)) return Response.json({ error: "This event uses registration. Return to the event page to continue." }, { status: 409 });
  const installment = shukoPaystackLaunch ? null : await installmentSettings(env.DB,eventSlug);
  const tableDeposit = !shukoPaystackLaunch && isTableTier(selection.tier);
  const balanceDueAt = tableDeposit ? openTableBalanceDeadline(event.startsAt) : null;
  if (body.paymentChoice !== undefined && !["installment","balance"].includes(body.paymentChoice)) return Response.json({error:"Choose a payment option."},{status:400});
  const wantsDeposit = body.paymentChoice === "installment";
  if (wantsDeposit && !tableDeposit && !installment) return Response.json({error:"Part payment is only available for a table."},{status:400});
  if (wantsDeposit && tableDeposit && !balanceDueAt) return Response.json({error:"Part payment is not available for this table."},{status:400});
  if (wantsDeposit && tableDeposit && !seevAvailable(env, event.isTestEvent)) return Response.json({error:"SeevCash is not available for this table deposit yet."},{status:503});
  const paymentMethod = body.paymentMethod ?? "mobile_money";
  if (!["mobile_money", "card", "crypto"].includes(paymentMethod)) return Response.json({ error: "Choose an available payment method." }, { status: 400 });
  // Keep the crypto integration exercised in the isolated test runtime but do
  // not initialize any new crypto checkout in a customer-facing environment.
  if (paymentMethod === "crypto" && env.ENVIRONMENT !== "test") return Response.json({ error: "USDC payment is turned off. Choose MoMo or card." }, { status: 400 });
  const paymentProvider = body.paymentProvider ?? "paystack";
  if (!["paystack", "seevplus"].includes(paymentProvider)) return Response.json({ error: "Choose an available payment provider." }, { status: 400 });
  if (paymentProvider === "seevplus" && !seevAvailable(env, event.isTestEvent)) return Response.json({ error: "SeevPlus is not available for this event yet." }, { status: 503 });
  if (paymentProvider === "seevplus" && !body.fullName?.trim()) return Response.json({ error: "Enter your full name before payment." }, { status: 400 });

  if (wantsDeposit && (paymentProvider !== "seevplus" || paymentMethod !== "mobile_money")) return Response.json({error:"Use SeevCash MoMo for the table deposit."},{status:400});
  if (!tableDeposit && installment && (paymentProvider !== "seevplus" || paymentMethod !== "mobile_money")) return Response.json({error:"Use SeevCash MoMo for this event."},{status:400});

  if (paymentProvider === "seevplus" && paymentMethod === "card") return Response.json({ error: "Choose Paystack for card payment." }, { status: 400 });
  if (paymentMethod === "crypto" && paymentProvider !== "seevplus") return Response.json({ error: "Choose SeevPlus for USDC payment." }, { status: 400 });
  if (paymentMethod === "crypto" && !seevCryptoAvailable(env, event.isTestEvent)) return Response.json({ error: "USDC payment is not available for this event yet. Choose another payment method." }, { status: 503 });
  const provider = paystackProviders[body.network as keyof typeof paystackProviders];
  if (paymentProvider === "paystack" && paymentMethod === "mobile_money" && !provider) return Response.json({ error: "Choose a supported mobile money network." }, { status: 400 });

  const pendingTableTier = tableDeposit ? selection.tier.recordId : null;
  const unresolvedPayment = `previous.customer_email = ? AND (
    (previous.status IN ('payment_pending', 'expired') AND
      (previous.payment_provider <> ? OR (previous.payment_provider = 'seevplus' AND previous.payment_channel <> ?)))
    OR (previous.ticket_tier_id = ? AND previous.status IN ('payment_pending', 'expired', 'part_paid'))
  )`;
  const unresolvedArgs = [email, paymentProvider, paymentMethod, pendingTableTier] as const;
  const hasUnresolvedPayment = () => env.DB.prepare(`SELECT 1 AS found FROM orders previous
    WHERE previous.event_slug = ? AND ${unresolvedPayment} LIMIT 1`).bind(eventSlug, ...unresolvedArgs).first();
  const unresolvedMessage = tableDeposit ? "This table already has an unresolved payment. Check My Nights or contact support before paying again."
    : "Your payment with another method or provider is still pending. Check that payment before switching.";
  if (await hasUnresolvedPayment()) return Response.json({ error: unresolvedMessage }, { status: 409 });
  const fullMoMo = paymentMethod === "mobile_money" && !wantsDeposit && (tableDeposit || !installment);
  if (!shukoPaystackLaunch && fullMoMo) {
    const usePaystack = paystackForFullMobileMoney(env, event.isTestEvent);
    if (usePaystack && paymentProvider !== "paystack") {
      // Stale hosted checkouts have no network selection. Never silently charge a different provider.
      return Response.json({ error: "Refresh checkout and select your mobile money network for Paystack." }, { status: 409 });
    }
    if (!usePaystack && seevAvailable(env, event.isTestEvent) && paymentProvider === "paystack") {
      return Response.json({ error: "Use SeevCash for mobile money." }, { status: 400 });
    }
  }

  const requestedPromoterCode = body.promoterCode?.trim().toUpperCase().replace(/[^A-Z0-9_-]/gu, "").slice(0, 32) ?? "";
  const promoter = requestedPromoterCode ? await env.DB.prepare(`SELECT code,commission_bps AS commissionBps FROM event_promoter_codes WHERE event_slug = ? AND code = ? AND status = 'active' LIMIT 1`)
    .bind(eventSlug, requestedPromoterCode).first<{ code: string; commissionBps: number }>() : null;
  if (paymentProvider === "paystack" && !paystackAvailable(env,event.isTestEvent)) return Response.json({error:"Paystack isn't taking payments for this event yet. Choose another available method."},{status:503});
  const now = new Date();
  const createdAt = now.toISOString();
  const holdUntil = now.getTime() + RESERVATION_MINUTES * 60 * 1000;
  const expiresAt = new Date(wantsDeposit && balanceDueAt ? Math.min(holdUntil, Date.parse(balanceDueAt)) : holdUntil).toISOString();
  // Availability checks already exclude expired holds. Global expiry/cleanup is
  // performed by the scheduled worker, not repeated by every buyer in a burst.
  const feeBasisPoints = event.bookingFeeBasisPoints;
  let quote;
  try { quote = await couponQuote(env.DB,eventSlug,selection.tier.recordId,body.couponCode??'',selection.faceAmountMinor,feeBasisPoints); }
  catch(error){ return Response.json({error:error instanceof Error?error.message:'This code is unavailable.'},{status:400}); }
  const {faceAmountMinor,bookingFeeMinor,totalAmountMinor,couponId,discountMinor}=quote;
  if (body.expectedTotalMinor !== undefined && body.expectedTotalMinor !== totalAmountMinor) return Response.json({ error: "The total changed. Review the updated booking fee before continuing.", feeBasisPoints, retryable: true }, { status: 409 });
  const depositStep = tableDeposit ? (wantsDeposit ? tableDepositMinor(totalAmountMinor) : 0) : installment?.stepMinor ?? 0;
  if (wantsDeposit && !depositStep) return Response.json({error:"Part payment is not available for this total."},{status:400});
  const installmentChargeId = depositStep ? crypto.randomUUID() : null;
  const installmentAmount = installmentChargeId ? nextInstallmentMinor(totalAmountMinor,0,depositStep,body.paymentChoice ?? "balance") : null;
  const id = crypto.randomUUID();
  if (attemptHash) {
    const claimed = await env.DB.prepare("INSERT OR IGNORE INTO payment_attempts (key_hash, request_hash, order_id, created_at) VALUES (?, ?, ?, ?)").bind(attemptHash, requestHash, id, createdAt).run();
    if (claimed.meta.changes !== 1) return (await replayPaymentAttempt(env.DB, attemptHash, requestHash))!;
  }
  async function finish(payload: Record<string, unknown>, status = 200) {
    if (attemptHash) await env.DB.prepare("UPDATE payment_attempts SET response_json = ?, response_status = ? WHERE key_hash = ?").bind(JSON.stringify(payload), status, attemptHash).run();
    return Response.json(payload, { status, headers: { "cache-control": "no-store" } });
  }
  const reference = `BCT-${Date.now().toString(36).toUpperCase()}-${id.slice(0, 6).toUpperCase()}`;
  const origin = new URL(request.url).origin;
  const claimToken = createSecureToken();
  const claimTokenHash = await hashToken(claimToken);
  const installmentReturnPath=`/payment/return?reference=${encodeURIComponent(reference)}&claim=${encodeURIComponent(claimToken)}`;

  const identity = await readAttendeeIdentity(env.DB, request.headers.get('cookie'));
  const checkoutAttendeeId = identity?.normalizedEmail === email ? identity.attendeeId : null;

  const [reservation] = await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO inventory_reservations (
        order_id, event_slug, ticket_tier_id, unit_quantity, admission_count,
        status, expires_at, created_at, updated_at
      )
      SELECT ?, event.slug, tier.id, ?, ?, 'held', ?, ?, ?
      FROM curated_event_records event
      JOIN event_ticket_tiers tier ON tier.event_slug = event.slug
      WHERE event.slug = ?
        AND event.archived_at IS NULL AND event.removed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM event_registration_settings registration WHERE registration.event_slug = event.slug AND (registration.mode <> 'paid' OR registration.accepting=0 OR (registration.closes_at IS NOT NULL AND registration.closes_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')))) AND tier.id = ? AND tier.code = ?
        AND (event.status = 'published' OR (event.status = 'scheduled' AND event.scheduled_publish_at <= ?))
        AND (event.schedule_status = 'confirmed' OR (event.slug IN ('shuko-clubhouse', 'shuko-clubhouse-2000s-night') AND event.schedule_status = 'end_pending'))
        AND (event.event_state IN ('on_sale', 'rescheduled') OR (event.event_state = 'sold_out' AND ? IS NOT NULL))
        AND (tier.status = 'available' OR ? IS NOT NULL)
        AND (? IS NULL OR EXISTS (SELECT 1 FROM event_waitlist_entries w WHERE w.id=?
          AND w.event_slug=event.slug AND w.ticket_tier_id=tier.id AND w.status='offered' AND w.offer_expires_at>?))
        AND (COALESCE(tier.sales_open_at, event.sales_open_at) IS NULL OR COALESCE(tier.sales_open_at, event.sales_open_at) <= ?)
        AND (COALESCE(tier.sales_close_at, event.sales_close_at, event.starts_at) > ?)
        AND event.starts_at > ?
        AND (? IS NULL OR EXISTS (SELECT 1 FROM event_coupons c WHERE c.id=? AND c.status='active' AND c.starts_at<=? AND c.expires_at>? AND ${couponUsage}<c.max_uses))
        AND NOT EXISTS (SELECT 1 FROM orders previous WHERE previous.event_slug = event.slug AND ${unresolvedPayment})
        AND (
          SELECT COALESCE(SUM(existing.admission_count), 0)
          FROM inventory_reservations existing
          WHERE existing.ticket_tier_id = tier.id
            AND (existing.status = 'consumed' OR (existing.status = 'held' AND existing.expires_at > ?))
        ) + ? <= tier.capacity_admissions
    `).bind(
      id, selection.unitQuantity, selection.ticketCount, expiresAt, createdAt, createdAt,
      eventSlug, selection.tier.recordId, selection.tier.id, createdAt, offer?.id ?? null, offer?.id ?? null,
      offer?.id ?? null, offer?.id ?? null, createdAt,
      createdAt, createdAt, createdAt, couponId, couponId, createdAt, createdAt, createdAt, ...unresolvedArgs, createdAt, selection.ticketCount,
    ),
    env.DB.prepare(`
      INSERT INTO orders (
        id, reference, event_slug, ticket_type, ticket_tier_id, unit_quantity, quantity,
        face_amount_minor, booking_fee_minor, total_amount_minor, currency,
        customer_email, customer_phone, customer_name, payment_channel, payment_provider, payment_environment, status,
        reservation_expires_at, payment_updated_at, promoter_code, waitlist_entry_id, created_at, coupon_id, discount_minor, promoter_commission_bps
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'GHS', ?, ?, ?, ?, ?, ?, 'payment_pending', ?, ?, ?, ?, ?, ?, ?, ?
      FROM inventory_reservations WHERE order_id = ? AND status = 'held'
    `).bind(
      id, reference, eventSlug, selection.tier.id, selection.tier.recordId,
      selection.unitQuantity, selection.ticketCount, faceAmountMinor, bookingFeeMinor,
      totalAmountMinor, email, phone, body.fullName?.trim().slice(0, 120) || null,
      paymentMethod === "card" ? "card" : paymentProvider === "seevplus" ? paymentMethod : `mobile_money:${body.network}`, paymentProvider, paymentProvider === "seevplus" ? seevEnvironment(env) : paystackEnvironment(env.PAYSTACK_SECRET_KEY), expiresAt, createdAt, promoter?.code ?? null, offer?.id ?? null, createdAt, couponId, discountMinor, promoter?.commissionBps ?? 0, id,
    ),
    env.DB.prepare("UPDATE orders SET announcements_opt_in=?,checkout_attendee_id=? WHERE id=?").bind(body.announcementsOptIn === true ? 1 : 0,checkoutAttendeeId,id),
    ...(installmentChargeId ? [
      env.DB.prepare(`INSERT INTO installment_plans(order_id,buyer_email,provider,environment,settlement_snapshot_json,currency,total_minor,step_minor,created_at)
        SELECT id,customer_email,'seevplus',payment_environment,?,'GHS',total_amount_minor,?,? FROM orders WHERE id=?`)
        .bind(JSON.stringify({provider:'seevplus',environment:seevEnvironment(env),faceAmountMinor,bookingFeeMinor,totalAmountMinor,...(balanceDueAt ? {tableBalanceDueAt:balanceDueAt} : {})}),depositStep,createdAt,id),
      env.DB.prepare(`INSERT INTO installment_charges(id,order_id,idempotency_hash,request_hash,amount_minor,state,created_at)
        SELECT ?,order_id,?,?,?,'pending',? FROM installment_plans WHERE order_id=?`)
        .bind(installmentChargeId,await hashToken(`initial:${id}`),requestHash,installmentAmount,createdAt,id),
      env.DB.prepare(`INSERT INTO installment_checkout_sessions(charge_id,request_json,created_at)
        SELECT id,?,? FROM installment_charges WHERE id=?`)
        .bind(JSON.stringify({type:'checkout',amount:installmentAmount,currency:'GHS',channels:['mobile_money'],recipient:{name:body.fullName!.trim().slice(0,120),email,phone},redirect_url:`${origin}${installmentReturnPath}`,meta:{orderId:id,installmentChargeId,reference}}),createdAt,installmentChargeId),
    ] : []),
    ...preparePlatformAnnouncementChoice(env.DB, { email, source: "checkout", sourceId: id, optedIn: body.platformAnnouncementsOptIn === true, verifiedEmail: identity?.emailVerified === true && identity.normalizedEmail === email }),
    env.DB.prepare(`
      INSERT INTO order_access_grants (order_id, token_hash, expires_at, created_at)
      SELECT ?, ?, ?, ? FROM orders WHERE id = ?
    `).bind(id, claimTokenHash, new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString(), createdAt, id),
    env.DB.prepare(`UPDATE event_waitlist_entries SET status='claimed',updated_at=?
      WHERE id=? AND status='offered' AND EXISTS (SELECT 1 FROM orders WHERE id=? AND waitlist_entry_id=event_waitlist_entries.id)`)
      .bind(createdAt, offer?.id ?? null, id),
  ]);

  if (reservation.meta.changes !== 1) {
    if (await hasUnresolvedPayment()) return finish({ error: unresolvedMessage }, 409);
    return finish({ error: "Those admissions or discount uses were just reserved. Refresh the event and review your code.", retryable: true }, 409);
  }
  await recordPolicyConsents({
    db: env.DB,
    subjectType: "order",
    subjectId: id,
    policyKeys: purchasePolicyKeys,
    actorEmail: email,
    ip: metadata.ip,
    userAgent: metadata.userAgent,
    acceptedAt: createdAt,
  });

  const paymentMetadata = {
    orderId: id,
    eventSlug,
    ticketTierId: selection.tier.id,
    ticketTierName: selection.tier.name,
    purchaseQuantity: selection.unitQuantity,
    ticketCount: selection.ticketCount,
    customerName: body.fullName?.trim(),
    phone,
    paymentMethod,
    network: paymentProvider === "paystack" && paymentMethod === "mobile_money" ? body.network : undefined,
    faceAmountMinor,
    bookingFeeMinor,
    reservationExpiresAt: expiresAt,
  };

  if (installmentChargeId) {
    try {
      const authorizationUrl=await createInstallmentCheckout(env.DB,installmentChargeId,env);
      return finish({authorizationUrl,reference,reservationExpiresAt:expiresAt,amountDueMinor:installmentAmount,totalAmountMinor});
    } catch {
      return finish({nextUrl:`${installmentReturnPath}&pending=1`,reference,pending:true,reservationExpiresAt:expiresAt},202);
    }
  }

  if (paymentProvider === "seevplus") {
    const nextUrl = `/payment/return?reference=${encodeURIComponent(reference)}&claim=${encodeURIComponent(claimToken)}&pending=1`;
    await env.DB.prepare(`INSERT INTO seev_checkout_sessions (order_id, request_json, created_at) VALUES (?, ?, ?)`)
      .bind(id, JSON.stringify({ type: "checkout", amount: totalAmountMinor, currency: "GHS", channels: [paymentMethod],
        recipient: { name: body.fullName!.trim().slice(0, 120), email, phone },
        redirect_url: `${origin}/payment/return?reference=${encodeURIComponent(reference)}&claim=${encodeURIComponent(claimToken)}`,
        meta: paymentMetadata }), createdAt).run();
    await recordProductMetric(env.DB, "payment_attempted", eventSlug);
    try {
      const authorizationUrl = await createSeevCheckout(env.DB, reference, env);
      return finish({ authorizationUrl, reference, reservationExpiresAt: expiresAt });
    } catch {
      await env.DB.prepare("UPDATE orders SET failure_reason = ? WHERE id = ? AND status = 'payment_pending'")
        .bind("SeevPlus checkout response unavailable; the original payment needs verification.", id).run();
      return finish({ nextUrl, reference, pending: true, reservationExpiresAt: expiresAt }, 202);
    }
  }

  const usesHostedCheckout = event.isTestEvent || paymentMethod === "card";
  const presentation = eventSlug === guestListSlug ? `&event=${guestListSlug}` : "";
  const paystackReturnPath = `/payment/return?reference=${encodeURIComponent(reference)}&claim=${encodeURIComponent(claimToken)}${presentation}`;
  const nextUrl = `${paystackReturnPath}&prompt=1`;
  type ProviderResult = { status?: boolean; message?: string; data?: { authorization_url?: string; reference?: string; status?: string; display_text?: string } };
  let response: Response;
  let result: ProviderResult;
  try {
    response = await fetch(usesHostedCheckout
    ? "https://api.paystack.co/transaction/initialize"
    : "https://api.paystack.co/charge", {
    method: "POST",
    headers: { authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`, "content-type": "application/json" },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify(usesHostedCheckout ? {
      email,
      amount: totalAmountMinor,
      currency: "GHS",
      reference,
      channels: [paymentMethod],
      callback_url: `${origin}${paystackReturnPath}`,
      metadata: JSON.stringify(paymentMetadata),
    } : {
      email,
      amount: totalAmountMinor,
      currency: "GHS",
      reference,
      mobile_money: { phone, provider: provider! },
      metadata: paymentMetadata,
    }),
  });
    if (response.status >= 500) throw new Error("Provider outcome unknown");
    result = await response.json() as ProviderResult;
    if (!result || typeof result !== "object") throw new Error("Invalid provider response");
  } catch {
    // A timeout is not evidence that no charge occurred. Keep the hold and let
    // callback/webhook/reconciliation establish the result for this reference.
    await env.DB.prepare("UPDATE orders SET failure_reason = ?, payment_updated_at = ? WHERE id = ? AND status = 'payment_pending'").bind("Payment startup response unavailable; provider verification required.", new Date().toISOString(), id).run();
    return finish({ nextUrl: nextUrl.replace("prompt=1", "pending=1"), reference, pending: true, reservationExpiresAt: expiresAt }, 202);
  }
  const paymentReady = usesHostedCheckout
    ? Boolean(result.data?.authorization_url?.startsWith("https://checkout.paystack.com/") && result.data.reference === reference)
    : Boolean(result.data?.reference === reference && (result.data.status === "pay_offline" || result.data.status === "success"));
  if (result.status && !paymentReady) return finish({ nextUrl: nextUrl.replace("prompt=1", "pending=1"), reference, pending: true, reservationExpiresAt: expiresAt }, 202);
  if (!response.ok || !result.status || !paymentReady) {
    await env.DB.batch([
      env.DB.prepare("UPDATE orders SET status = 'failed', failure_reason = ?, payment_updated_at = ? WHERE id = ? AND status = 'payment_pending'")
        .bind(result.message ?? "Paystack could not start the payment.", new Date().toISOString(), id),
      env.DB.prepare("UPDATE inventory_reservations SET status = 'released', updated_at = ? WHERE order_id = ? AND status = 'held'")
        .bind(new Date().toISOString(), id),
    ]);
    if (offer) await env.DB.prepare("UPDATE event_waitlist_entries SET status = 'offered', updated_at = ? WHERE id = ? AND status = 'claimed' AND offer_expires_at > ?").bind(new Date().toISOString(), offer.id, new Date().toISOString()).run();
    await recordProductMetric(env.DB, "payment_failed", eventSlug);
    return finish({ error: result.message ?? "Paystack could not start the payment.", retryable: true }, 502);
  }

  await env.DB.prepare("UPDATE orders SET paystack_reference = ?, paystack_status = ?, payment_updated_at = ? WHERE id = ?")
    .bind(result.data?.reference ?? reference, usesHostedCheckout ? "initialized" : result.data?.status, new Date().toISOString(), id).run();
  await recordProductMetric(env.DB, "payment_attempted", eventSlug);
  if (usesHostedCheckout) {
    return finish({ authorizationUrl: result.data?.authorization_url, reference, reservationExpiresAt: expiresAt });
  }
  return finish({ nextUrl, reference, displayText: result.data?.display_text ?? "Approve the payment prompt on your phone.", reservationExpiresAt: expiresAt });
}
