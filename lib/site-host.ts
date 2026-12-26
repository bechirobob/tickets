import type { CuratedEvent, CustomerHost } from "./customer-screen";
import { matchesEventWindow } from "./event-discovery";
import { findHostBySlug } from "./event-experience";
import { guestListHostSlug, guestListSlug } from "./guest-list";
import { isWebsiteListedEvent } from "./website-event-listings";

// The public host credit is independent of organizer permissions, Room membership and
// private invitations. Never grant access by inserting a display-only link.
export const siteHostSlug = guestListHostSlug;
export const siteHostId = "host:kofi-bills";

export async function siteHost(db: D1Database, slug = siteHostSlug) {
  if (slug !== siteHostSlug) {
    const visible = await db
      .prepare(`SELECT 1 FROM hosts h WHERE h.slug=? AND h.deleted_at IS NULL AND ${listedProfile}`)
      .bind(slug)
      .first();
    return visible ? findHostBySlug(db, slug) : null;
  }
  const host = await findHostBySlug(db, slug);
  return host?.id === siteHostId && host.verificationStatus === "verified" ? host : null;
}

export function eventHostCredit(host: CustomerHost | null, eventSlug: string): CustomerHost | null {
  if (!host) return null;
  const { slug, name, city, verificationStatus, profileImageUrl } = host;
  const personalCredit = eventSlug === guestListSlug && host.slug === siteHostSlug;
  return {
    slug,
    name,
    city,
    verificationStatus,
    profileImageUrl,
    role: host.role || "Host",
    brandName: personalCredit ? null : (host.brandName ?? null),
    brandLogoUrl: personalCredit ? null : (host.brandLogoUrl ?? null),
  };
}

type Night = Pick<CuratedEvent, "slug" | "startsAt" | "endsAt" | "eventState" | "isTestEvent">;

export function hostSchedule<T extends Night>(events: T[], now = Date.now()) {
  const upcoming: T[] = [];
  const past: T[] = [];
  for (const event of events) {
    if (
      event.isTestEvent ||
      !isWebsiteListedEvent(event) ||
      event.eventState === "cancelled" ||
      event.eventState === "postponed"
    )
      continue;
    // Use The Drop's Accra calendar for open-ended nights as well as confirmed dates.
    if (matchesEventWindow(event, "next", now)) upcoming.push(event);
    else if (event.startsAt && Date.parse(event.startsAt) <= now) past.push(event);
  }
  return { upcoming, past: past.reverse() };
}

// Only profiles the owner created or credited on a published event are public.
// Legacy organiser records are not a public directory.
export const listedProfile = `(h.directory_listed=1 OR EXISTS (
  SELECT 1 FROM event_hosts l JOIN curated_event_records e ON e.slug=l.event_slug
  WHERE l.host_id=h.id AND e.host_revision IS NOT NULL AND e.removed_at IS NULL AND e.archived_at IS NULL
    AND e.is_test_event=0 AND (e.status='published' OR (e.status='scheduled' AND datetime(e.scheduled_publish_at)<=CURRENT_TIMESTAMP))
))`;

export async function publicProfiles(db: D1Database) {
  return (
    await db
      .prepare(
        `SELECT h.name,h.slug,h.city,h.profile_image_url AS profileImageUrl,h.brand_name AS brandName,
    h.brand_logo_url AS brandLogoUrl,h.verification_status AS verificationStatus
    FROM hosts h WHERE h.deleted_at IS NULL AND h.id<>'host:becore-preview-desk'
      AND ((h.id=? AND h.slug=? AND h.verification_status='verified') OR ${listedProfile})
    ORDER BY h.name COLLATE NOCASE,h.slug`,
      )
      .bind(siteHostId, siteHostSlug)
      .all<CustomerHost>()
  ).results;
}

export async function publicCredits(db: D1Database, slugs: string[]) {
  const result = new Map<string, CustomerHost[]>();
  if (!slugs.length) return result;
  const [fallback, links] = await Promise.all([
    siteHost(db),
    db
      .prepare(
        `
    SELECT e.slug AS eventSlug,h.slug,h.name,h.city,h.profile_image_url AS profileImageUrl,h.brand_name AS brandName,
    h.brand_logo_url AS brandLogoUrl,h.verification_status AS verificationStatus,l.role
    FROM curated_event_records e LEFT JOIN event_hosts l ON l.event_slug=e.slug
    LEFT JOIN hosts h ON h.id=l.host_id AND h.deleted_at IS NULL
    WHERE e.slug IN (SELECT value FROM json_each(?)) AND e.host_revision IS NOT NULL
    ORDER BY l.is_primary DESC,h.name`,
      )
      .bind(JSON.stringify(slugs))
      .all<CustomerHost & { eventSlug: string }>(),
  ]);
  for (const { eventSlug, ...host } of links.results) {
    if (!result.has(eventSlug)) result.set(eventSlug, []);
    const credit = eventHostCredit(host.slug ? host : null, eventSlug);
    if (credit) result.get(eventSlug)!.push(credit);
  }
  for (const slug of slugs) {
    if (result.has(slug)) continue;
    const host = eventHostCredit(fallback, slug);
    result.set(slug, host ? [host] : []);
  }
  return result;
}
