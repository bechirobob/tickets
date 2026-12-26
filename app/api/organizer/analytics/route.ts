import { paymentProviderLabel } from "../../../../lib/payment-provider-label";
import { organizerScope } from '../../../../lib/organizer-access';
import { analyticsStart, readAnalyticsBaseline } from '../../../../lib/analytics-baseline';
import { emptyRsvpAnalytics, readRsvpAnalytics, type RsvpAnalytics } from "../../../../lib/rsvp-analytics";
import {
  hasPermission,
  readAdminSession,
  recordAudit,
  recordSecurityEvent,
  requestMetadata,
} from "../../../../lib/admin-session";
import { enforceRateLimit, type RateLimiter } from "../../../../lib/security-controls";

import { analyticsPeriod, type AnalyticsRange as RangeKey } from "../../../../lib/analytics-period";
const paidStatuses = "'paid','refund_pending','refunded','disputed'";

function number(value: unknown) {
  return Number(value ?? 0);
}

function csvCell(value: unknown) {
  const text = String(value ?? "");
  const neutralized = /^\s*[=+\-@]/u.test(text) ? `\t${text.trimStart()}` : text;
  return /[",\n\r\t]/u.test(neutralized) ? `"${neutralized.replaceAll('"', '""')}"` : neutralized;
}

function exportFilename(eventSlug: string, range: RangeKey) {
  const safeSlug = eventSlug.replace(/[^a-z0-9-]/giu, "-").replace(/-+/gu, "-").slice(0, 80) || "all";
  return `becore-organiser-${safeSlug}-${range}.csv`;
}

export async function enforceAnalyticsReadLimit(limiter: RateLimiter, accountId: string): Promise<boolean> {
  return enforceRateLimit(limiter, `organizer-analytics:${accountId}`);
}

function analyticsCsv(data: Record<string, unknown>) {
  const overview = data.overview as Record<string, unknown>;
  const rsvp = data.rsvp as RsvpAnalytics;
  const salesLabel=data.financialScope==='platform'?'Gross collected (minor units)':'Ticket sales (minor units)';
  const rows: unknown[][] = [
    ["BeCore Tickets organiser analytics"],
    ["Scope", (data.scope as Record<string, unknown>).label],
    ["Range", (data.scope as Record<string, unknown>).rangeLabel],
    ["Analytics start (UTC)", (data.scope as Record<string, unknown>).baseline ?? "Original records"],
    [],
    ["Overview"],
    ["Metric", "Value"],
    ["Tracked event views", overview.eventViews],
    ["Tracked RSVP page views", overview.rsvpViews],
    ["Ticket face value (minor units)", overview.faceValueMinor],
    ...(data.financialScope === "platform" ? [["Booking fees (minor units)", overview.bookingFeesMinor]] : []),
    [data.financialScope==='platform'?"Collected less refunds (minor units)":"Ticket sales less ticket refunds (minor units)", Number(overview.revenueMinor) - Number(overview.refundsMinor)],
    ["Checkout starts", overview.checkoutStarts],
    ["Paid orders", overview.paidOrders],
    ["Admissions sold", overview.admissions],
    [salesLabel, overview.revenueMinor],
    [data.financialScope==='platform'?"Refunded (minor units)":"Ticket refunds (minor units)", overview.refundsMinor],
    ["Unique buyers", overview.uniqueBuyers],
    ["Repeat buyers", overview.repeatBuyers],
    [],
    ["RSVP requests submitted in period; current status and lifetime arrivals"],
    ["Status", "Requests", "Guests"],
    ...rsvp.statuses.map(row => [row.status, row.requests, row.guests]),
    ["Confirmed guests", rsvp.totals.confirmedGuests],
    ["Checked in", rsvp.totals.checkedIn],
    ["Not checked in", rsvp.totals.awaitingArrival],
    ["Turnout percent", rsvp.totals.turnoutPercent ?? ""],
    [],
    ["RSVP link sources"],
    ["Event", "Source", "Requests", "Guests", "Confirmed guests", "Checked in"],
    ...rsvp.sources.map(row => [row.eventTitle, row.label, row.requests, row.guests, row.confirmedGuests, row.checkedIn]),
    [],
    ["Sales trend"],
    ["Day", "Orders", "Admissions", salesLabel],
    ...((data.salesTrend as Array<Record<string, unknown>>).map((item) => [item.day, item.orders, item.admissions, item.revenueMinor])),
    [],
    ["Ticket tiers"],
    ["Event", "Tier", "Orders", "Admissions", "Capacity", salesLabel],
    ...((data.ticketTiers as Array<Record<string, unknown>>).map((item) => [item.eventTitle, item.name, item.orders, item.admissions, item.capacityAdmissions, item.revenueMinor])),
    [],
    ["Promoter attribution"],
    ["Event", "Code", "Label", "Orders", "Admissions", salesLabel],
    ...((data.promoters as Array<Record<string, unknown>>).map((item) => [item.eventTitle, item.code, item.label, item.orders, item.admissions, item.revenueMinor])),
    [],
    ["Payment methods"],
    ["Channel", "Orders", salesLabel, "Provider"],
    ...((data.paymentMethods as Array<Record<string, unknown>>).map((item) => [item.channel, item.orders, item.revenueMinor, paymentProviderLabel(String(item.provider))])),
  ];
  return rows.map((row) => row.map(csvCell).join(",")).join("\n");
}

async function organizerSession(request: Request) {
  const { env } = await import("cloudflare:workers");
  const authenticated = await readAdminSession(request.headers.get("cookie"), env.DB);
  const session = authenticated && hasPermission(authenticated, "organizer.workspace") ? authenticated : null;
  return { env, session, authenticated };
}

export async function GET(request: Request) {
  const { env, session, authenticated } = await organizerSession(request);
  const metadata = requestMetadata(request);
  if (!session) {
    if (authenticated) {
      await recordAudit(env.DB, {
        session: authenticated,
        action: "organizer.analytics_access_denied",
        targetType: "analytics",
        outcome: "denied",
        detail: "role_not_permitted",
        requestId: metadata.requestId,
      });
    }
    return Response.json({ error: "Organiser access is required." }, { status: 403, headers: { "cache-control": "no-store, private" } });
  }
  if (!(await enforceAnalyticsReadLimit(env.ANALYTICS_RATE_LIMITER, session.accountId))) {
    await recordSecurityEvent(env.DB, {
      kind: "rate_limited",
      subject: session.accountId,
      path: "/api/organizer/analytics",
      requestId: metadata.requestId,
      detail: "organizer_analytics_read",
    });
    return Response.json(
      { error: "Analytics is being refreshed too quickly. Wait a minute and try again." },
      { status: 429, headers: { "cache-control": "no-store, private", "retry-after": "60" } },
    );
  }

  const url = new URL(request.url);
  const window = analyticsPeriod(url.searchParams.get("range"));
  const baseline = await readAnalyticsBaseline(env.DB);
  const fullPeriod = !baseline || baseline <= (window.previousStart ?? window.start);
  window.start = analyticsStart(window.start, baseline);
  const owner=session.role==='owner';
  const salesColumn=owner?'total_amount_minor':'face_amount_minor';
  const refundColumn=owner?'refunded_amount_minor':'CASE WHEN total_amount_minor>0 THEN ROUND(refunded_amount_minor*1.0*face_amount_minor/total_amount_minor) ELSE 0 END';
  const scope=organizerScope(session,'event');
  const eventStatement = env.DB.prepare(`
    SELECT event.slug, event.title, event.starts_at AS startsAt, event.event_state AS eventState
    FROM curated_event_records event
    LEFT JOIN party_submissions submission ON submission.id = event.submission_id
    WHERE event.removed_at IS NULL AND event.archived_at IS NULL
    AND ${scope.sql}
    ORDER BY event.starts_at DESC
  `);
  const events = await eventStatement.bind(...scope.bindings).all<{slug:string;title:string;startsAt:string;eventState:string}>();
  const requestedSlug = url.searchParams.get("eventSlug") ?? "all";
  if (requestedSlug !== "all" && !events.results.some((event) => event.slug === requestedSlug)) {
    await recordAudit(env.DB, {
      session,
      action: "organizer.analytics_access_denied",
      targetType: "event",
      targetId: requestedSlug,
      outcome: "denied",
      detail: "event_not_assigned",
      requestId: metadata.requestId,
    });
    return Response.json(
      { error: "This Night is not assigned to your organiser account." },
      { status: 403, headers: { "cache-control": "no-store, private" } },
    );
  }
  const slugs = requestedSlug === "all" ? events.results.map((event) => event.slug) : [requestedSlug];
  const label = requestedSlug === "all" ? (session.role === "owner" ? "All Nights" : "My Nights") : events.results.find((event) => event.slug === requestedSlug)?.title ?? "Night";
  const rangeLabel = window.range === "all" ? "All time" : `Last ${window.range} days`;
  const empty = {
    events: events.results,
    financialScope:owner?'platform':'tickets',
    scope: { eventSlug: requestedSlug, label, range: window.range, rangeLabel, baseline },
    generatedAt: new Date().toISOString(),
    overview: { rsvpViews: 0, eventViews: 0, checkoutViews: 0, checkoutStarts: 0, paymentAttempts: 0, paymentsConfirmed: 0, paymentFailed: 0, shares: 0, paidOrders: 0, revenueMinor: 0, faceValueMinor: 0, ...(owner?{bookingFeesMinor:0}:{}), refundsMinor: 0, admissions: 0, checkedIn: 0, uniqueBuyers: 0, repeatBuyers: 0, averageOrderValueMinor: 0 },
    comparison: null, rsvp: emptyRsvpAnalytics(),
    salesTrend: [], journeyTrend: [], ticketTiers: [], paymentMethods: [], promoters: [], checkIns: [], vipUsage: [],
  };
  if (!slugs.length) return Response.json(empty, { headers: { "cache-control": "no-store, private" } });

  // Keep the complete authorized scope without exceeding D1 parameter limits.
  const scopedSlugs = JSON.stringify(slugs);
  const marks = "SELECT value FROM json_each(?)";
  const orderBindings = [scopedSlugs, window.start];
  const metricBindings = [scopedSlugs, window.start.slice(0, 10)];
  const orderTrendBucket = window.range === "all"
    ? "substr(COALESCE(paid_at, created_at), 1, 7) || '-01'"
    : "substr(COALESCE(paid_at, created_at), 1, 10)";
  const metricTrendBucket = window.range === "all" ? "substr(day, 1, 7) || '-01'" : "day";
  const [orders, admissions, product, salesTrend, journeyTrend, ticketTiers, paymentMethods, promoters, checkIns, vipUsage, repeatBuyers] = await Promise.all([
    env.DB.prepare(`
      SELECT COUNT(*) AS paidOrders, COALESCE(SUM(${salesColumn}), 0) AS revenueMinor,
        COALESCE(SUM(face_amount_minor), 0) AS faceValueMinor, ${owner?'COALESCE(SUM(booking_fee_minor), 0) AS bookingFeesMinor,':''}
        COALESCE(SUM(${refundColumn}), 0) AS refundsMinor,
        COUNT(DISTINCT lower(customer_email)) AS uniqueBuyers,
        COALESCE(ROUND(AVG(${salesColumn})), 0) AS averageOrderValueMinor
      FROM orders WHERE event_slug IN (${marks}) AND status IN (${paidStatuses}) AND COALESCE(payment_provider, '') NOT IN ('rsvp','complimentary') AND COALESCE(paid_at, created_at) >= ?
    `).bind(...orderBindings).first<Record<string, unknown>>(),
    env.DB.prepare(`
      SELECT COUNT(ticket.id) AS admissions,
        COALESCE(SUM(CASE WHEN ticket.status = 'checked_in' THEN 1 ELSE 0 END), 0) AS checkedIn
      FROM tickets ticket JOIN orders orders ON orders.id = ticket.order_id
      WHERE ticket.event_slug IN (${marks}) AND orders.status IN (${paidStatuses}) AND COALESCE(orders.payment_provider, '') NOT IN ('rsvp','complimentary') AND COALESCE(orders.paid_at, orders.created_at) >= ?
        AND ticket.status IN ('issued','checked_in')
    `).bind(...orderBindings).first<Record<string, unknown>>(),
    env.DB.prepare(`
      SELECT
        COALESCE(SUM(CASE WHEN metric = 'event_view' THEN count ELSE 0 END), 0) AS eventViews,
        COALESCE(SUM(CASE WHEN metric = 'rsvp_view' THEN count ELSE 0 END), 0) AS rsvpViews,
        COALESCE(SUM(CASE WHEN metric = 'checkout_view' THEN count ELSE 0 END), 0) AS checkoutViews,
        COALESCE(SUM(CASE WHEN metric = 'checkout_started' THEN count ELSE 0 END), 0) AS checkoutStarts,
        COALESCE(SUM(CASE WHEN metric = 'payment_attempted' THEN count ELSE 0 END), 0) AS paymentAttempts,
        COALESCE(SUM(CASE WHEN metric = 'payment_confirmed' THEN count ELSE 0 END), 0) AS paymentsConfirmed,
        COALESCE(SUM(CASE WHEN metric = 'payment_failed' THEN count ELSE 0 END), 0) AS paymentFailed,
        COALESCE(SUM(CASE WHEN metric = 'share_started' THEN count ELSE 0 END), 0) AS shares
      FROM product_metrics_daily WHERE event_slug IN (${marks}) AND day >= ?
    `).bind(...metricBindings).first<Record<string, unknown>>(),
    env.DB.prepare(`
      SELECT ${orderTrendBucket} AS day, COUNT(*) AS orders,
        COALESCE(SUM(quantity), 0) AS admissions, COALESCE(SUM(${salesColumn}), 0) AS revenueMinor
      FROM orders WHERE event_slug IN (${marks}) AND status IN (${paidStatuses}) AND COALESCE(payment_provider, '') NOT IN ('rsvp','complimentary') AND COALESCE(paid_at, created_at) >= ?
      GROUP BY day ORDER BY day LIMIT 400
    `).bind(...orderBindings).all<Record<string, unknown>>(),
    env.DB.prepare(`
      SELECT ${metricTrendBucket} AS day,
        COALESCE(SUM(CASE WHEN metric = 'event_view' THEN count ELSE 0 END), 0) AS eventViews,
        COALESCE(SUM(CASE WHEN metric = 'rsvp_view' THEN count ELSE 0 END), 0) AS rsvpViews,
        COALESCE(SUM(CASE WHEN metric = 'checkout_started' THEN count ELSE 0 END), 0) AS checkoutStarts,
        COALESCE(SUM(CASE WHEN metric = 'payment_attempted' THEN count ELSE 0 END), 0) AS paymentAttempts,
        COALESCE(SUM(CASE WHEN metric = 'payment_confirmed' THEN count ELSE 0 END), 0) AS paymentsConfirmed
      FROM product_metrics_daily WHERE event_slug IN (${marks}) AND day >= ? GROUP BY day ORDER BY day LIMIT 400
    `).bind(...metricBindings).all<Record<string, unknown>>(),
    env.DB.prepare(`
      SELECT tier.id, tier.event_slug AS eventSlug, event.title AS eventTitle, tier.name, tier.price_minor AS priceMinor,
        tier.capacity_admissions AS capacityAdmissions, COUNT(orders.id) AS orders,
        COALESCE(SUM(orders.quantity), 0) AS admissions, COALESCE(SUM(orders.${salesColumn}), 0) AS revenueMinor
      FROM event_ticket_tiers tier JOIN curated_event_records event ON event.slug = tier.event_slug
      LEFT JOIN orders ON orders.ticket_tier_id = tier.id AND orders.status IN (${paidStatuses}) AND COALESCE(orders.payment_provider, '') NOT IN ('rsvp','complimentary') AND COALESCE(orders.paid_at, orders.created_at) >= ?
      WHERE tier.event_slug IN (${marks}) GROUP BY tier.id ORDER BY event.starts_at DESC, tier.sort_order
    `).bind(window.start, scopedSlugs).all<Record<string, unknown>>(),
    env.DB.prepare(`
      SELECT payment_provider AS provider, payment_channel AS channel, COUNT(*) AS orders, COALESCE(SUM(${salesColumn}), 0) AS revenueMinor
      FROM orders WHERE event_slug IN (${marks}) AND status IN (${paidStatuses}) AND COALESCE(payment_provider, '') NOT IN ('rsvp','complimentary') AND COALESCE(paid_at, created_at) >= ?
      GROUP BY payment_provider, payment_channel ORDER BY orders DESC, provider, channel
    `).bind(...orderBindings).all<Record<string, unknown>>(),
    env.DB.prepare(`
      SELECT orders.event_slug AS eventSlug, event.title AS eventTitle, COALESCE(orders.promoter_code, 'direct') AS code,
        COALESCE(MAX(promoter.label), 'Direct / untagged') AS label, COUNT(*) AS orders,
        COALESCE(SUM(orders.quantity), 0) AS admissions, COALESCE(SUM(orders.${salesColumn}), 0) AS revenueMinor
      FROM orders JOIN curated_event_records event ON event.slug = orders.event_slug LEFT JOIN event_promoter_codes promoter ON promoter.event_slug = orders.event_slug AND promoter.code = orders.promoter_code
      WHERE orders.event_slug IN (${marks}) AND orders.status IN (${paidStatuses}) AND COALESCE(orders.payment_provider, '') NOT IN ('rsvp','complimentary') AND COALESCE(orders.paid_at, orders.created_at) >= ?
      GROUP BY orders.event_slug, COALESCE(orders.promoter_code, 'direct') ORDER BY orders DESC, orders.event_slug, code
    `).bind(...orderBindings).all<Record<string, unknown>>(),
    env.DB.prepare(`
      SELECT substr(checked_in_at, 12, 2) AS hour, COUNT(*) AS admissions
      FROM tickets WHERE event_slug IN (${marks}) AND status = 'checked_in' AND EXISTS (SELECT 1 FROM orders o WHERE o.id = tickets.order_id AND COALESCE(o.payment_provider, '') NOT IN ('rsvp','complimentary')) AND checked_in_at >= ?
      GROUP BY hour ORDER BY hour
    `).bind(scopedSlugs, window.start).all<Record<string, unknown>>(),
    env.DB.prepare(`
      SELECT kind, status, COUNT(*) AS count FROM vip_concierge_requests
      WHERE event_slug IN (${marks}) AND created_at >= ? GROUP BY kind, status ORDER BY kind, status
    `).bind(scopedSlugs, window.start).all<Record<string, unknown>>(),
    env.DB.prepare(`
      SELECT COUNT(*) AS repeatBuyers FROM (
        SELECT lower(customer_email) FROM orders
        WHERE event_slug IN (${marks}) AND status IN (${paidStatuses}) AND COALESCE(payment_provider, '') NOT IN ('rsvp','complimentary') AND COALESCE(paid_at, created_at) >= ?
        GROUP BY lower(customer_email) HAVING COUNT(*) > 1
      )
    `).bind(...orderBindings).first<{ repeatBuyers: number }>(),
  ]);

  const rsvp = await readRsvpAnalytics(env.DB, slugs, window.start, baseline);

  const overview = {
    rsvpViews: number(product?.rsvpViews), eventViews: number(product?.eventViews), checkoutViews: number(product?.checkoutViews), checkoutStarts: number(product?.checkoutStarts),
    paymentAttempts: number(product?.paymentAttempts), paymentsConfirmed: number(product?.paymentsConfirmed), paymentFailed: number(product?.paymentFailed), shares: number(product?.shares),
    paidOrders: number(orders?.paidOrders), revenueMinor: number(orders?.revenueMinor), faceValueMinor: number(orders?.faceValueMinor),
    ...(owner?{bookingFeesMinor:number(orders?.bookingFeesMinor)}:{}), refundsMinor: number(orders?.refundsMinor), averageOrderValueMinor: number(orders?.averageOrderValueMinor),
    admissions: number(admissions?.admissions), checkedIn: number(admissions?.checkedIn), uniqueBuyers: number(orders?.uniqueBuyers), repeatBuyers: number(repeatBuyers?.repeatBuyers),
  };

  let comparison: Record<string, number> | null = null;
  if (fullPeriod && window.previousStart && window.previousEnd) {
    const [previousOrders, previousProduct] = await Promise.all([
      env.DB.prepare(`SELECT COUNT(*) AS paidOrders, COALESCE(SUM(${salesColumn}), 0) AS revenueMinor FROM orders
        WHERE event_slug IN (${marks}) AND status IN (${paidStatuses}) AND COALESCE(payment_provider, '') NOT IN ('rsvp','complimentary') AND COALESCE(paid_at, created_at) >= ? AND COALESCE(paid_at, created_at) < ?`)
        .bind(scopedSlugs, window.previousStart, window.previousEnd).first<Record<string, unknown>>(),
      env.DB.prepare(`SELECT COALESCE(SUM(CASE WHEN metric = 'event_view' THEN count ELSE 0 END), 0) AS eventViews FROM product_metrics_daily
        WHERE event_slug IN (${marks}) AND day >= ? AND day < ?`)
        .bind(scopedSlugs, window.previousStart.slice(0, 10), window.previousEnd.slice(0, 10)).first<Record<string, unknown>>(),
    ]);
    comparison = { paidOrders: number(previousOrders?.paidOrders), revenueMinor: number(previousOrders?.revenueMinor), eventViews: number(previousProduct?.eventViews) };
  }

  const data = {
    events: events.results,
    financialScope:owner?'platform':'tickets',
    scope: { eventSlug: requestedSlug, label, range: window.range, rangeLabel, baseline },
    generatedAt: new Date().toISOString(),
    overview,
    rsvp,
    comparison,
    salesTrend: salesTrend.results,
    journeyTrend: journeyTrend.results,
    ticketTiers: ticketTiers.results,
    paymentMethods: paymentMethods.results,
    promoters: promoters.results,
    checkIns: checkIns.results,
    vipUsage: vipUsage.results,
  };
  if (url.searchParams.get("format") === "csv") {
    await recordAudit(env.DB, {
      session,
      action: "organizer.analytics_exported",
      targetType: requestedSlug === "all" ? "analytics" : "event",
      targetId: requestedSlug === "all" ? null : requestedSlug,
      outcome: "success",
      detail: `range=${window.range};events=${slugs.length}`,
      requestId: metadata.requestId,
    });
    return new Response(analyticsCsv(data), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${exportFilename(requestedSlug, window.range)}"`,
        "cache-control": "no-store, private",
      },
    });
  }
  return Response.json(data, { headers: { "cache-control": "no-store, private" } });
}
