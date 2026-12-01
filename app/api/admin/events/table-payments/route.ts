import { hasPermission, mutationHasValidOrigin, prepareAudit, readAdminSession, requestMetadata } from "../../../../../lib/admin-session";
import { eventSeeVMomoVerified, readEventTablePaymentSettings } from "../../../../../lib/event-table-payment-settings";
import { limitRequestBody } from "../../../../../lib/request-body";

const headers = { "cache-control": "no-store" };
const respond = (body: object, status = 200) => Response.json(body, { status, headers });

async function context(request: Request) {
  const session = await readAdminSession(request.headers.get("cookie"));
  if (!session || !hasPermission(session, "events.manage") || !hasPermission(session, "fees.manage")) {
    return respond({ error: "Event and finance access are required." }, 403);
  }
  const slug = new URL(request.url).searchParams.get("event") ?? "";
  if (!/^[a-z0-9-]{1,80}$/u.test(slug)) return respond({ error: "Choose an event." }, 400);
  const { env } = await import("cloudflare:workers");
  const event = await env.DB.prepare(`SELECT starts_at AS startsAt, is_test_event AS isTestEvent
    FROM curated_event_records WHERE slug=? AND archived_at IS NULL AND removed_at IS NULL`)
    .bind(slug).first<{startsAt:string;isTestEvent:number}>();
  if (!event) return respond({ error: "Event not found." }, 404);
  return { env, slug, session, event };
}

export async function GET(request: Request) {
  const state = await context(request);
  if (state instanceof Response) return state;
  const { env, slug, event } = state;
  const [settings, tiers] = await Promise.all([
    readEventTablePaymentSettings(env.DB, slug),
    env.DB.prepare(`SELECT id,name,price_minor AS priceMinor FROM event_ticket_tiers
      WHERE event_slug=? AND room_badge='VIP' AND status<>'hidden' AND price_minor>0 ORDER BY sort_order,id`)
      .bind(slug).all<{id:string;name:string;priceMinor:number}>(),
  ]);
  return respond({ settings, tiers: tiers.results, seevReady: eventSeeVMomoVerified(env, Boolean(event.isTestEvent)) });
}

export async function PATCH(request: Request) {
  if (!mutationHasValidOrigin(request)) return respond({ error: "This request was not accepted." }, 403);
  const limited = await limitRequestBody(request);
  if (limited instanceof Response) return limited;
  const state = await context(limited);
  if (state instanceof Response) return state;
  const { env, slug, session, event } = state;
  const body = await limited.json().catch(() => null) as Record<string, unknown> | null;
  if (!body || (body.momoProvider !== "paystack" && body.momoProvider !== "seevplus") ||
    (body.revision !== null && (typeof body.revision !== "string" || body.revision.length > 80)) ||
    !Array.isArray(body.tableDepositTierIds) || body.tableDepositTierIds.length > 80 ||
    body.tableDepositTierIds.some(id => typeof id !== "string" || id.length < 1 || id.length > 160)) {
    return respond({ error: "Check the payment settings and try again." }, 400);
  }
  if (body.momoProvider === "seevplus" && !eventSeeVMomoVerified(env, Boolean(event.isTestEvent))) {
    return respond({ error: "SeevCash is not verified on this server yet." }, 409);
  }
  const tierIds = [...new Set<string>(body.tableDepositTierIds)];
  const due = typeof body.balanceDueAt === "string" ? Date.parse(body.balanceDueAt) : NaN;
  if (tierIds.length && (body.momoProvider !== "seevplus" || !(due > Date.now()) || !(due < Date.parse(event.startsAt)))) {
    return respond({ error: "Choose SeevCash and a balance deadline before the event starts." }, 400);
  }
  const balanceDueAt = tierIds.length ? new Date(due).toISOString() : null;
  const revision = crypto.randomUUID();
  const tierJson = JSON.stringify(tierIds);
  const now = new Date().toISOString();
  const detail = JSON.stringify({ momoProvider: body.momoProvider, tableDepositTierIds: tierIds, balanceDueAt, revision });
  const [change] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO event_table_payment_settings(event_slug,momo_provider,deposit_tier_ids_json,balance_due_at,revision,updated_at)
      SELECT e.slug,?,?,?,?,? FROM curated_event_records e
      WHERE e.slug=? AND e.archived_at IS NULL AND e.removed_at IS NULL AND e.starts_at=?
        AND (SELECT revision FROM event_table_payment_settings WHERE event_slug=e.slug) IS ?
        AND NOT EXISTS (SELECT 1 FROM json_each(?) t WHERE NOT EXISTS (SELECT 1 FROM event_ticket_tiers tier
          WHERE tier.id=t.value AND tier.event_slug=e.slug AND tier.room_badge='VIP' AND tier.price_minor>0 AND tier.status<>'hidden'))
      ON CONFLICT(event_slug) DO UPDATE SET momo_provider=excluded.momo_provider,deposit_tier_ids_json=excluded.deposit_tier_ids_json,
        balance_due_at=excluded.balance_due_at,revision=excluded.revision,updated_at=excluded.updated_at`)
      .bind(body.momoProvider, tierJson, balanceDueAt, revision, now, slug, event.startsAt, body.revision, tierJson),
    prepareAudit(env.DB, { session, action: "events.table_payments_published", targetType: "event",
      targetId: slug, outcome: "success", detail, requestId: requestMetadata(request).requestId, onlyAfterChange: true }),
  ]);
  if (change.meta.changes !== 1) return respond({ error: "The event, tiers or payment settings changed. Reload before publishing." }, 409);
  return respond({ settings: { momoProvider: body.momoProvider, tableDepositTierIds: tierIds, balanceDueAt, revision } });
}
