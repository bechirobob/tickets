import { guestListSlug } from "../../../../lib/guest-list";
import { canManageInstallmentOrder } from "../../../../lib/installment-access";
import { readInstallmentBalance } from "../../../../lib/installment-ledger";
import { readAttendeeIdentity } from "../../../../lib/attendee-auth";
import { createGateToken, formatGateCode, gateQrPayload, hashGateToken } from "../../../../lib/gate-pass";
import { mutationHasValidOrigin } from "../../../../lib/admin-session";

// Formatters contain no guest data and can be shared across private requests.
const eventDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "full", timeZone: "Africa/Accra" });
const eventTime = new Intl.DateTimeFormat("en-GB", { timeStyle: "short", timeZone: "Africa/Accra" });

type TicketRow = {
  roomAccess: number;
  ticketId: string;
  orderId: string;
  reference: string;
  eventSlug: string;
  ticketType: string;
  ticketStatus: string;
  orderStatus: string;
  checkedInAt: string | null;
  faceAmountMinor: number;
  bookingFeeMinor: number;
  totalAmountMinor: number;
  currency: string;
  quantity: number;
  paidAt: string | null;
  customerName: string | null;
  customerEmail: string;
  eventTitle: string | null;
  eventImage: string | null;
  eventStartsAt: string | null;
  eventEndsAt: string | null;
  eventVenue: string | null;
  eventArea: string | null;
  eventState: string | null;
  tierName: string | null;
  tierDescription: string | null;
  roomBadge: "VIP" | null;
  gateToken: string | null;
};

export async function POST(request: Request) {
  if (!mutationHasValidOrigin(request)) {
    return Response.json({ error: "This ticket request was not accepted." }, { status: 403, headers: { "cache-control": "no-store" } });
  }
  const { env } = await import("cloudflare:workers");
  const identity = await readAttendeeIdentity(env.DB, request.headers.get("cookie"));
  if (!identity) {
    return Response.json({ error: "Verified attendee access required." }, { status: 401, headers: { "cache-control": "no-store" } });
  }

  const rows = await env.DB.prepare(`
    SELECT t.id AS ticketId, t.order_id AS orderId, o.reference, t.event_slug AS eventSlug,
           t.ticket_type AS ticketType, t.status AS ticketStatus, o.status AS orderStatus, t.checked_in_at AS checkedInAt,
           o.face_amount_minor AS faceAmountMinor, o.booking_fee_minor AS bookingFeeMinor,
           o.total_amount_minor AS totalAmountMinor, o.currency, o.quantity, o.paid_at AS paidAt,
           o.customer_name AS customerName, o.customer_email AS customerEmail,
           event.title AS eventTitle, event.image_url AS eventImage,
           CASE WHEN event.schedule_status != 'coming_soon' THEN event.starts_at END AS eventStartsAt,
           CASE WHEN event.schedule_status = 'confirmed' THEN event.ends_at END AS eventEndsAt,
           event.venue AS eventVenue, event.area AS eventArea,
           event.event_state AS eventState,
           tier.name AS tierName, tier.description AS tierDescription, tier.room_badge AS roomBadge,
           credential.token AS gateToken,
           CASE WHEN o.payment_provider <> 'rsvp' THEN 1 ELSE COALESCE((SELECT room_access FROM event_registration_settings WHERE event_slug = t.event_slug), 0) END AS roomAccess
    FROM ticket_assignments a
    JOIN tickets t ON t.id = a.ticket_id
    JOIN orders o ON o.id = t.order_id
    LEFT JOIN curated_event_records event ON event.slug = t.event_slug
    LEFT JOIN event_ticket_tiers tier ON tier.id = o.ticket_tier_id
    LEFT JOIN ticket_gate_credentials credential ON credential.ticket_id = t.id
    WHERE a.attendee_id = ? AND a.status = 'active' AND event.removed_at IS NULL
      AND o.status IN ('paid', 'part_paid', 'refund_pending', 'refunded', 'requires_refund', 'disputed')
      AND t.status IN ('issued', 'checked_in', 'voided', 'refunded')
    ORDER BY o.paid_at DESC, t.issued_at, t.id
    LIMIT 100
  `).bind(identity.attendeeId).all<TicketRow>();

  const activeCodes = new Map<string, string>();
  const eligible = rows.results.filter((ticket) => ticket.orderStatus === "paid" && ticket.ticketStatus === "issued" && ["on_sale", "sold_out", "rescheduled"].includes(ticket.eventState ?? ""));
  for (const ticket of eligible) {
    if (ticket.gateToken) { activeCodes.set(ticket.ticketId, ticket.gateToken); continue; }
    const token = createGateToken();
    const now = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(`INSERT OR IGNORE INTO ticket_gate_credentials (ticket_id,token,issued_at)
        SELECT t.id,?,? FROM tickets t JOIN ticket_assignments a ON a.ticket_id=t.id
        WHERE t.id=? AND t.status='issued' AND a.attendee_id=? AND a.status='active'
          AND EXISTS (SELECT 1 FROM orders o JOIN curated_event_records e ON e.slug=o.event_slug WHERE o.id=t.order_id AND o.status='paid' AND e.removed_at IS NULL AND e.event_state IN ('on_sale','sold_out','rescheduled'))`).bind(token,now,ticket.ticketId,identity.attendeeId),
      env.DB.prepare(`UPDATE tickets SET qr_token_hash=? WHERE id=? AND status='issued'
        AND EXISTS (SELECT 1 FROM ticket_gate_credentials WHERE ticket_id=tickets.id AND token=?)
        AND EXISTS (SELECT 1 FROM ticket_assignments WHERE ticket_id=tickets.id AND attendee_id=? AND status='active')`)
        .bind(await hashGateToken(token),ticket.ticketId,token,identity.attendeeId),
    ]);
    const saved = await env.DB.prepare(`SELECT c.token FROM ticket_gate_credentials c JOIN ticket_assignments a ON a.ticket_id=c.ticket_id
      WHERE c.ticket_id=? AND a.attendee_id=? AND a.status='active'`).bind(ticket.ticketId,identity.attendeeId).first<{token:string}>();
    if (saved) activeCodes.set(ticket.ticketId, saved.token);
  }

  const orderMap = new Map<string, {
    orderId: string; reference: string; eventSlug: string; faceAmountMinor: number;
    bookingFeeMinor: number; totalAmountMinor: number; currency: string; quantity: number;
    paidAt: string | null; event: { title: string; date: string; venue: string; state: string; image?: string | null } | null; tickets: Array<Record<string, unknown>>;
    bookedFor: string | null; canViewPurchase: boolean; roomAccess: boolean;
    installment: {collectedMinor:number;balanceMinor:number;stepMinor:number}|null;
    tierName: string | null; tierDescription: string | null; roomBadge: "VIP" | null;
  }>();
  for (const ticket of rows.results) {
    const canViewPurchase = ticket.customerEmail === identity.normalizedEmail;
    const canEnterRoom = ["paid", "part_paid"].includes(ticket.orderStatus) && ["issued", "checked_in"].includes(ticket.ticketStatus) && ["on_sale", "sold_out", "rescheduled"].includes(ticket.eventState ?? "") && Boolean(ticket.roomAccess);
    const balance = canViewPurchase && await canManageInstallmentOrder(env.DB,{orderId:ticket.orderId,identity,cookieHeader:request.headers.get("cookie")}) ? await readInstallmentBalance(env.DB,ticket.orderId) : null;
    const order = orderMap.get(ticket.orderId) ?? {
      installment: balance && balance.buyerEmail===identity.normalizedEmail ? {collectedMinor:balance.collectedMinor,balanceMinor:balance.balanceMinor,stepMinor:balance.stepMinor} : null,
      orderId: ticket.orderId,
      reference: canViewPurchase ? ticket.reference : "Transferred ticket",
      eventSlug: ticket.eventSlug,
      faceAmountMinor: canViewPurchase ? ticket.faceAmountMinor : 0,
      bookingFeeMinor: canViewPurchase ? ticket.bookingFeeMinor : 0,
      totalAmountMinor: canViewPurchase ? ticket.totalAmountMinor : 0,
      currency: ticket.currency,
      quantity: ticket.quantity,
      paidAt: ticket.paidAt,
      bookedFor: ticket.customerName,
      roomAccess: canEnterRoom,
      canViewPurchase,
      tierName: ticket.tierName,
      tierDescription: ticket.tierDescription,
      roomBadge: ticket.roomBadge === "VIP" ? "VIP" : null,
      event: ticket.eventTitle && ticket.eventStartsAt && ticket.eventEndsAt ? {
        title: ticket.eventTitle,
        date: `${eventDate.format(new Date(ticket.eventStartsAt))} · ${eventTime.format(new Date(ticket.eventStartsAt))} — ${eventTime.format(new Date(ticket.eventEndsAt))}`,
        venue: `${ticket.eventVenue}, ${ticket.eventArea}`,
        state: ticket.eventState ?? "",
        ...(ticket.eventSlug === guestListSlug ? { image: ticket.eventImage } : {}),
      } : null,
      tickets: [],
    };
    order.roomAccess ||= canEnterRoom;
    const token = activeCodes.get(ticket.ticketId);
    order.tickets.push({
      id: ticket.ticketId,
      ticketType: ticket.ticketType,
      status: token ? "issued" : ticket.orderStatus === "part_paid" ? "balance_due" : ticket.orderStatus !== "paid" || ["cancelled", "postponed"].includes(ticket.eventState ?? "") ? "unavailable" : ticket.ticketStatus,
      checkedInAt: ticket.checkedInAt,
      gateCode: token ? formatGateCode(token) : null,
      qrPayload: token ? gateQrPayload(token) : null,
    });
    orderMap.set(ticket.orderId, order);
  }

  return Response.json(
    { attendee: identity, orders: [...orderMap.values()] },
    { headers: { "cache-control": "no-store, private" } },
  );
}
