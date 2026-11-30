import { SHUKO_EVENT } from "./shuko-launch";

/** Booking access still requires the original buyer's verified email or checkout claim. */
export async function shukoReservations(db: D1Database, email: string) {
  return db.prepare(`SELECT o.id, o.reference, o.currency, o.total_amount_minor AS totalMinor,
    o.customer_name AS name, o.customer_phone AS phone, tier.name AS tierName
    FROM orders o JOIN installment_plans p ON p.order_id=o.id
    LEFT JOIN event_ticket_tiers tier ON tier.id=o.ticket_tier_id
    WHERE o.event_slug=? AND o.status='part_paid' AND p.buyer_email=?
      AND CASE WHEN json_valid(p.settlement_snapshot_json)
        THEN json_type(p.settlement_snapshot_json,'$.shukoBalanceDueAt')='text' ELSE 0 END
    ORDER BY o.created_at DESC LIMIT 100`).bind(SHUKO_EVENT,email).all<{
      id:string;reference:string;currency:string;totalMinor:number;name:string|null;phone:string|null;tierName:string|null;
    }>();
}
