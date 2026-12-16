import type { CuratedEvent, CustomerHost } from "./customer-screen";
import { matchesEventWindow } from "./event-discovery";
import { findHostBySlug, type PublicHost } from "./event-experience";
import { guestListHostSlug, guestListSlug } from "./guest-list";
import { isWebsiteListedEvent } from "./website-event-listings";

// The public host credit is independent of organizer permissions, Room membership and
// private invitations. Never grant access by inserting a display-only link.
export const siteHostSlug = guestListHostSlug;
export const siteHostId = "host:kofi-bills";

export async function siteHost(db: D1Database, slug = siteHostSlug) {
  if (slug !== siteHostSlug) return null;
  const host = await findHostBySlug(db, slug);
  return host?.id === siteHostId && host.verificationStatus === "verified" ? host : null;
}

export function eventHostCredit(host: PublicHost | null, eventSlug: string): CustomerHost | null {
  if (!host || host.slug !== siteHostSlug) return null;
  const { slug, name, city, verificationStatus, profileImageUrl } = host;
  const personalCredit = eventSlug === guestListSlug;
  return {
    slug, name, city, verificationStatus, profileImageUrl, role: "Host",
    brandName: personalCredit ? null : host.brandName ?? null,
    brandLogoUrl: personalCredit ? null : host.brandLogoUrl ?? null,
  };
}

type Night = Pick<CuratedEvent, "slug" | "startsAt" | "endsAt" | "eventState" | "isTestEvent">;

export function hostSchedule<T extends Night>(events: T[], now = Date.now()) {
  const upcoming: T[] = [];
  const past: T[] = [];
  for (const event of events) {
    if (event.isTestEvent || !isWebsiteListedEvent(event)
      || event.eventState === "cancelled" || event.eventState === "postponed") continue;
    // Use The Drop's Accra calendar for open-ended nights as well as confirmed dates.
    if (matchesEventWindow(event, "next", now)) upcoming.push(event);
    else if (event.startsAt && Date.parse(event.startsAt) <= now) past.push(event);
  }
  return { upcoming, past: past.reverse() };
}
