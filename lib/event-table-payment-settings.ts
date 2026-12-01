import { eventTablePaymentOptions, type EventTablePaymentSettings } from "./event-table-payment-policy";
import { seevCredentialsAvailable } from "./seevplus";

export async function readEventTablePaymentSettings(db: D1Database, slug: string) {
  const row = await db.prepare(`SELECT momo_provider AS momoProvider, deposit_tier_ids_json AS tierIds,
    balance_due_at AS balanceDueAt, revision FROM event_table_payment_settings WHERE event_slug=?`)
    .bind(slug).first<{momoProvider: EventTablePaymentSettings["momoProvider"]; tierIds: string; balanceDueAt: string | null; revision: string}>();
  if (!row) return null;
  const { tierIds, ...settings } = row;
  const ids: unknown = JSON.parse(tierIds);
  return { ...settings, tableDepositTierIds: Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [] };
}

export function eventSeeVMomoVerified(env: Cloudflare.Env, isTestEvent: boolean) {
  return (isTestEvent || env.SEEV_MOMO_VERIFIED === "true") && seevCredentialsAvailable(env, isTestEvent);
}

export async function getEventTablePaymentOptions(env: Cloudflare.Env, event: {
  slug: string; startsAt: string | null; isTestEvent: boolean;
}) {
  const settings = await readEventTablePaymentSettings(env.DB, event.slug);
  return eventTablePaymentOptions(settings, eventSeeVMomoVerified(env, event.isTestEvent), event.startsAt ?? "", Date.now());
}
