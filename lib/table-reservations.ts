/** Booking access still requires the original buyer's verified email or checkout claim. */
export async function tableReservations(db: D1Database, email: string, eventSlug?: string) {
  return db.prepare(`SELECT o.id, o.event_slug AS eventSlug, o.reference, o.currency, o.total_amount_minor AS totalMinor,
    o.customer_name AS name, o.customer_phone AS phone, tier.name AS tierName
    FROM orders o JOIN installment_plans p ON p.order_id=o.id
    LEFT JOIN event_ticket_tiers tier ON tier.id=o.ticket_tier_id
    WHERE (? IS NULL OR o.event_slug=?) AND o.status='part_paid' AND p.buyer_email=?
      AND CASE WHEN json_valid(p.settlement_snapshot_json)
        THEN json_type(p.settlement_snapshot_json,'$.tableBalanceDueAt')='text' ELSE 0 END
    ORDER BY o.created_at DESC LIMIT 100`).bind(eventSlug ?? null, eventSlug ?? null, email).all<{
      id:string;eventSlug:string;reference:string;currency:string;totalMinor:number;name:string|null;phone:string|null;tierName:string|null;
    }>();
}
