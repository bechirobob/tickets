import type { CuratedEvent, CustomerHost } from "./customer-screen";
import { eventTiming, findHostBySlug, type PublicHost } from "./event-experience";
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

type Night = Pick<CuratedEvent, "slug" | "startsAt" | "endsAt" | "isTestEvent">;

export function hostNights<T extends Night>(events: T[], now = Date.now()) {
  return events.filter(event => !event.isTestEvent && isWebsiteListedEvent(event) && eventTiming(event, now) !== "past");
}
