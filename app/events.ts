import type { TicketTier } from "../lib/ticket-tiers";
import { SHUKO_2000S, shukoSalesWithOpenEnd } from "../lib/shuko-launch";

import type { CuratedEvent, EventState } from "../lib/customer-screen";
export type { CuratedEvent, EventState } from "../lib/customer-screen";

type EventRecord = {
  registrationMode: 'paid' | 'rsvp' | 'interest';
  freeThenPaidLimit?: number;
  slug: string;
  title: string;
  venue: string;
  venueMapUrl: string | null;
  area: string;
  startsAt: string;
  endsAt: string;
  vibe: CuratedEvent["vibe"];
  priceFromMinor: number;
  bookingFeeBasisPoints: number;
  capacity: number;
  salesOpenAt: string | null;
  salesCloseAt: string | null;
  ageRestriction: string;
  lineup: string;
  eventState: EventState;
  isTestEvent: number;
  scheduleStatus: "confirmed" | "coming_soon" | "end_pending";
  scheduleLabel: string | null;
  isVerified: number;
  dressCode: string | null;
  colourScheme: string | null;
  awarenessNote: string | null;
  guestPerk: string | null;
  rescheduledFrom: string | null;
  imageUrl: string;
  curationNote: string;
  tagline: string | null;
};

type TierRecord = {
  recordId: string;
  eventSlug: string;
  code: string;
  name: string;
  description: string;
  priceMinor: number;
  admissionsPerUnit: number;
  capacityAdmissions: number;
  maxUnitsPerOrder: number;
  configuredStatus: "available" | "sold_out" | "hidden";
  salesOpenAt: string | null;
  salesCloseAt: string | null;
  roomBadge: "VIP" | null;
  reservedAdmissions: number;
};

// Reuse immutable locale formatters across requests instead of reconstructing
// ICU formatting state for every event in every server render.
const shortDateFormat = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", timeZone: "Africa/Accra" });
const fullDateFormat = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Accra" });
const weekdayFormat = new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: "Africa/Accra" });
const timeFormat = new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit", timeZone: "Africa/Accra" });

function formatEvent(record: EventRecord, tiers: TicketTier[], index: number): CuratedEvent {
  const starts = new Date(record.startsAt);
  const ends = new Date(record.endsAt);
  const comingSoon = record.scheduleStatus === "coming_soon";
  const endPending = record.scheduleStatus !== "confirmed";
  return {
    slug: record.slug,
    registrationMode: record.registrationMode,
    freeThenPaidLimit: record.freeThenPaidLimit || (record.slug === SHUKO_2000S ? 50 : 0),
    title: record.title,
    shortDate: comingSoon ? record.scheduleLabel || "Coming soon" : shortDateFormat.format(starts).toUpperCase(),
    fullDate: comingSoon ? record.scheduleLabel || "Coming soon" : fullDateFormat.format(starts),
    day: comingSoon ? "" : weekdayFormat.format(starts),
    time: comingSoon ? "Time to be announced" : `${timeFormat.format(starts)}${endPending ? " onwards" : ` — ${timeFormat.format(ends)}`}`,
    startsAt: comingSoon ? null : record.startsAt,
    endsAt: endPending ? null : record.endsAt,
    scheduleStatus: record.scheduleStatus,
    isVerified: Boolean(record.isVerified),
    venue: record.venue,
    venueMapUrl: record.venueMapUrl,
    area: record.area,
    vibe: record.vibe,
    price: record.priceFromMinor / 100,
    priceFromMinor: record.priceFromMinor,
    bookingFeeBasisPoints: record.bookingFeeBasisPoints,
    capacity: record.capacity,
    ageRestriction: record.ageRestriction,
    lineup: record.lineup,
    eventState: record.eventState,
    isTestEvent: Boolean(record.isTestEvent),
    dressCode: record.dressCode,
    colourScheme: record.colourScheme,
    awarenessNote: record.awarenessNote,
    guestPerk: record.guestPerk,
    rescheduledFrom: comingSoon ? null : record.rescheduledFrom,
    salesOpenAt: endPending && !shukoSalesWithOpenEnd(record.slug,record.scheduleStatus) ? null : record.salesOpenAt,
    salesCloseAt: endPending && !shukoSalesWithOpenEnd(record.slug,record.scheduleStatus) ? null : record.salesCloseAt,
    // Legacy catalogue copy named a provider even when MoMo used another one.
    // Let checkout show the enabled providers without editing historical orders.
    ticketTiers: tiers.map(tier => /^use paystack on checkout[.!]?$/iu.test(tier.description.trim())
      ? { ...tier, description: "" } : tier),
    image: record.imageUrl,
    note: record.curationNote,
    quip: record.tagline ?? "",
    sequence: String(index + 1).padStart(2, "0"),
  };
}

function resolveTierStatus(record: EventRecord, tier: TierRecord, now: string): TicketTier["status"] {
  if ((record.slug === SHUKO_2000S || (record.freeThenPaidLimit ?? 0) > 0) && record.registrationMode !== "paid") return "hidden";
  if (tier.configuredStatus === "hidden") return "hidden";
  if (record.scheduleStatus !== "confirmed" && !shukoSalesWithOpenEnd(record.slug,record.scheduleStatus)) return "upcoming";
  if (record.eventState === "cancelled" || record.eventState === "postponed") return "closed";
  if (record.eventState === "sold_out" || tier.configuredStatus === "sold_out") return "sold_out";
  const opensAt = tier.salesOpenAt ?? record.salesOpenAt;
  const closesAt = tier.salesCloseAt ?? record.salesCloseAt;
  if (opensAt && opensAt > now) return "upcoming";
  if ((closesAt && closesAt <= now) || record.startsAt <= now) return "closed";
  if (tier.reservedAdmissions >= tier.capacityAdmissions) return "sold_out";
  return "available";
}

async function runtimeDb(): Promise<D1Database> {
  const { env } = await import("cloudflare:workers");
  return env.DB;
}

async function loadPublicEventRecords(slug?: string): Promise<EventRecord[]> {
  const db = await runtimeDb();
  const now = new Date().toISOString();
  const slugFilter = slug ? "AND slug = ?" : "";
  const statement = db.prepare(`
    SELECT COALESCE((SELECT mode FROM event_registration_settings WHERE event_slug = curated_event_records.slug), CASE WHEN schedule_status = 'coming_soon' THEN 'interest' ELSE 'paid' END) AS registrationMode, COALESCE((SELECT free_then_paid_limit FROM event_registration_settings WHERE event_slug=curated_event_records.slug),0) AS freeThenPaidLimit, slug, title, venue, venue_map_url AS venueMapUrl, area,
           starts_at AS startsAt, ends_at AS endsAt, vibe,
           price_from_minor AS priceFromMinor, capacity,
           sales_open_at AS salesOpenAt, sales_close_at AS salesCloseAt,
           age_restriction AS ageRestriction, lineup,
           event_state AS eventState, is_test_event AS isTestEvent,
           schedule_status AS scheduleStatus, schedule_label AS scheduleLabel, is_verified AS isVerified,
           dress_code AS dressCode, colour_scheme AS colourScheme, awareness_note AS awarenessNote,
           guest_perk AS guestPerk,
           rescheduled_from AS rescheduledFrom,
           image_url AS imageUrl, curation_note AS curationNote, tagline,
           COALESCE(
             (SELECT percentage_basis_points FROM booking_fee_rules
              WHERE scope = 'event' AND scope_id = curated_event_records.slug AND effective_at <= ?
              ORDER BY effective_at DESC LIMIT 1),
             (SELECT percentage_basis_points FROM booking_fee_rules
              WHERE scope = 'global' AND effective_at <= ?
              ORDER BY effective_at DESC LIMIT 1), 750
           ) AS bookingFeeBasisPoints
    FROM curated_event_records
    WHERE archived_at IS NULL AND removed_at IS NULL AND (status = 'published' OR (status = 'scheduled' AND scheduled_publish_at <= ?))
      ${slugFilter}
    ORDER BY CASE WHEN schedule_status = 'coming_soon' THEN 1 ELSE 0 END, starts_at, title
    LIMIT 100
  `);
  const result = slug
    ? await statement.bind(now, now, now, slug).all<EventRecord>()
    : await statement.bind(now, now, now).all<EventRecord>();
  return result.results;
}

async function loadTiers(eventSlugs: string[], now: string): Promise<TierRecord[]> {
  if (!eventSlugs.length) return [];
  const db = await runtimeDb();
  const placeholders = eventSlugs.map(() => "?").join(",");
  const result = await db.prepare(`
    SELECT tier.id AS recordId, tier.event_slug AS eventSlug, tier.code,
           tier.name, tier.description, tier.price_minor AS priceMinor,
           tier.admissions_per_unit AS admissionsPerUnit,
           tier.capacity_admissions AS capacityAdmissions,
           tier.max_units_per_order AS maxUnitsPerOrder,
           tier.status AS configuredStatus,
           tier.sales_open_at AS salesOpenAt, tier.sales_close_at AS salesCloseAt,
           tier.room_badge AS roomBadge,
           COALESCE(SUM(CASE
             WHEN reservation.status = 'consumed' THEN reservation.admission_count
             WHEN reservation.status = 'held' AND reservation.expires_at > ? THEN reservation.admission_count
             ELSE 0 END), 0) AS reservedAdmissions
    FROM event_ticket_tiers tier
    LEFT JOIN inventory_reservations reservation ON reservation.ticket_tier_id = tier.id
    WHERE tier.event_slug IN (${placeholders})
    GROUP BY tier.id
    ORDER BY tier.event_slug, tier.sort_order, tier.name
  `).bind(now, ...eventSlugs).all<TierRecord>();
  return result.results;
}

export async function getPublicEvents(options: { throwOnError?: boolean } = {}): Promise<CuratedEvent[]> {
  try {
    const now = new Date().toISOString();
    const records = await loadPublicEventRecords();
    const tiers = await loadTiers(records.map((record) => record.slug), now);
    return records.map((record, index) => formatEvent(
      record,
      tiers.filter((tier) => tier.eventSlug === record.slug).map((tier) => ({
        id: tier.code,
        recordId: tier.recordId,
        name: tier.name,
        description: tier.description,
        priceMinor: tier.priceMinor,
        admissionsPerUnit: tier.admissionsPerUnit,
        maxUnitsPerOrder: tier.maxUnitsPerOrder,
        capacityAdmissions: tier.capacityAdmissions,
        remainingAdmissions: Math.max(0, tier.capacityAdmissions - tier.reservedAdmissions),
        status: resolveTierStatus(record, tier, now),
        roomBadge: tier.roomBadge === "VIP" ? "VIP" : null,
      })),
      index,
    ));
  } catch (error) {
    console.error(JSON.stringify({ message: "public event inventory unavailable", error: error instanceof Error ? error.message : String(error) }));
    if (options.throwOnError) throw error;
    return [];
  }
}

export async function findCuratedEvent(slug: string): Promise<CuratedEvent | null> {
  if (!/^[a-z0-9-]{1,80}$/u.test(slug)) return null;
  try {
    const now = new Date().toISOString();
    const records = await loadPublicEventRecords(slug);
    const record = records[0];
    if (!record) return null;
    const tiers = await loadTiers([record.slug], now);
    return formatEvent(record, tiers.map((tier) => ({
      id: tier.code,
      recordId: tier.recordId,
      name: tier.name,
      description: tier.description,
      priceMinor: tier.priceMinor,
      admissionsPerUnit: tier.admissionsPerUnit,
      maxUnitsPerOrder: tier.maxUnitsPerOrder,
      capacityAdmissions: tier.capacityAdmissions,
      remainingAdmissions: Math.max(0, tier.capacityAdmissions - tier.reservedAdmissions),
      status: resolveTierStatus(record, tier, now),
      roomBadge: tier.roomBadge === "VIP" ? "VIP" : null,
    })), 0);
  } catch (error) {
    console.error(JSON.stringify({ message: "event lookup unavailable", slug, error: error instanceof Error ? error.message : String(error) }));
    return null;
  }
}

// Room admission remains a separate, fresh authorization check. Its server
// shell only needs these public fields, not fees, tiers or reservation totals.
export async function findPublicRoomEvent(slug: string): Promise<{ title: string; fullDate: string; time: string; image: string } | null> {
  if (!/^[a-z0-9-]{1,80}$/u.test(slug)) return null;
  const db = await runtimeDb();
  const record = await db.prepare(`
    SELECT title, starts_at AS startsAt, ends_at AS endsAt,
           schedule_status AS scheduleStatus, schedule_label AS scheduleLabel,
           image_url AS imageUrl
    FROM curated_event_records
    WHERE slug = ? AND archived_at IS NULL AND removed_at IS NULL AND (status = 'published' OR (status = 'scheduled' AND scheduled_publish_at <= ?))
    LIMIT 1
  `).bind(slug, new Date().toISOString()).first<Pick<EventRecord, "title" | "startsAt" | "endsAt" | "scheduleStatus" | "scheduleLabel" | "imageUrl">>();
  if (!record) return null;
  const comingSoon = record.scheduleStatus === "coming_soon";
  const starts = new Date(record.startsAt), ends = new Date(record.endsAt);
  return {
    title: record.title,
    fullDate: comingSoon ? record.scheduleLabel || "Coming soon" : fullDateFormat.format(starts),
    time: comingSoon ? "Time to be announced" : `${timeFormat.format(starts)}${record.scheduleStatus !== "confirmed" ? " onwards" : ` — ${timeFormat.format(ends)}`}`,
    image: record.imageUrl,
  };
}
