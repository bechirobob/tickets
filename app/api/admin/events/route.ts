import { readEventSchedule } from "../../../../lib/event-listing";
import { limitRequestBody } from '../../../../lib/request-body';
import { hasPermission, mutationHasValidOrigin, readAdminSession, recordAudit, requestMetadata } from "../../../../lib/admin-session";
import { notifyEventAttendees } from "../../../../lib/notifications";
import { isEventColourScheme } from "../../../../lib/event-presentation";
import { normalizeEventTagline, assertOriginalEventTagline } from "../../../../lib/event-copy";

export const dynamic = "force-dynamic";

type EventState = "on_sale" | "sold_out" | "cancelled" | "postponed" | "rescheduled";
type TierInput = {
  id?: string;
  code?: string;
  name?: string;
  description?: string;
  priceMinor?: number;
  admissionsPerUnit?: number;
  capacityAdmissions?: number;
  maxUnitsPerOrder?: number;
  status?: "available" | "sold_out" | "hidden";
  salesOpenAt?: string | null;
  salesCloseAt?: string | null;
  roomBadge?: "VIP" | null;
};

function validDate(value: unknown, optional = false): string | null {
  if (optional && !value) return null;
  const timestamp = new Date(String(value ?? "")).getTime();
  if (!Number.isFinite(timestamp)) throw new Error("Check the event and sales dates.");
  return new Date(timestamp).toISOString();
}

function validUrl(value: unknown): string {
  const url = new URL(String(value ?? ""));
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Add the exact HTTP or HTTPS venue map link.");
  return url.toString();
}

function text(value: unknown, label: string, max: number): string {
  const result = String(value ?? "").trim();
  if (!result || result.length > max) throw new Error(`Check ${label}.`);
  return result;
}

function optionalText(value: unknown, label: string, max: number): string | null {
  return value === null || value === undefined || value === "" ? null : text(value, label, max);
}

export async function GET(request: Request) {
  const { env } = await import("cloudflare:workers");
  const session = await readAdminSession(request.headers.get("cookie"), env.DB);
  if (!session || !hasPermission(session, "events.manage")) return Response.json({ error: "Curation access is required." }, { status: 403 });
  const [events, tiers] = await Promise.all([
    env.DB.prepare(`
      SELECT id, submission_id AS submissionId, slug, title, venue, venue_map_url AS venueMapUrl,
             area, starts_at AS startsAt, ends_at AS endsAt, open_ended AS openEnded, announcement_only AS announcementOnly, vibe,
             price_from_minor AS priceFromMinor, capacity, sales_open_at AS salesOpenAt,
             sales_close_at AS salesCloseAt, age_restriction AS ageRestriction,
             lineup, event_state AS eventState, schedule_status AS scheduleStatus, is_test_event AS isTestEvent,
             rescheduled_from AS rescheduledFrom,
             image_url AS imageUrl, curation_note AS curationNote, tagline, status,
             dress_code AS dressCode, colour_scheme AS colourScheme, awareness_note AS awarenessNote, guest_perk AS guestPerk,
             scheduled_publish_at AS scheduledPublishAt, published_at AS publishedAt, updated_at AS updatedAt
      FROM curated_event_records WHERE removed_at IS NULL AND archived_at IS NULL ORDER BY starts_at DESC
    `).all<Record<string, unknown>>(),
    env.DB.prepare(`
      SELECT tier.id, tier.event_slug AS eventSlug, tier.code, tier.name, tier.description,
             tier.price_minor AS priceMinor, tier.admissions_per_unit AS admissionsPerUnit,
             tier.capacity_admissions AS capacityAdmissions,
             tier.max_units_per_order AS maxUnitsPerOrder, tier.status,
             tier.sales_open_at AS salesOpenAt, tier.sales_close_at AS salesCloseAt,
             tier.sort_order AS sortOrder, tier.room_badge AS roomBadge,
             COALESCE(SUM(CASE
               WHEN reservation.status = 'consumed' THEN reservation.admission_count
               WHEN reservation.status = 'held' AND reservation.expires_at > ? THEN reservation.admission_count
               ELSE 0 END), 0) AS allocatedAdmissions
      FROM event_ticket_tiers tier
      LEFT JOIN inventory_reservations reservation ON reservation.ticket_tier_id = tier.id
      GROUP BY tier.id ORDER BY tier.event_slug, tier.sort_order, tier.name
    `).bind(new Date().toISOString()).all<Record<string, unknown>>(),
  ]);
  return Response.json({ events: events.results.map((event) => ({ ...event, tiers: tiers.results.filter((tier) => tier.eventSlug === event.slug) })) }, { headers: { "cache-control": "no-store" } });
}

export async function PATCH(request: Request) {
  const bounded = await limitRequestBody(request);
  if (bounded instanceof Response) return bounded;
  request = bounded;

  const session = await readAdminSession(request.headers.get("cookie"));
  if (!session || !hasPermission(session, "events.manage")) return Response.json({ error: "Curation access is required." }, { status: 403 });
  if (!mutationHasValidOrigin(request)) return Response.json({ error: "This request was not accepted." }, { status: 403 });
  try {
    const body = await request.json() as Record<string, unknown> & { tiers?: TierInput[] };
    const slug = text(body.slug, "event", 80);
    if (body.action === "save_copy") {
      const { env } = await import("cloudflare:workers");
      const event = await env.DB.prepare("SELECT slug FROM curated_event_records WHERE slug = ? AND removed_at IS NULL AND archived_at IS NULL").bind(slug).first();
      if (!event) return Response.json({ error: "Event not found." }, { status: 404 });
      const tagline = normalizeEventTagline(body.tagline, true);
      await assertOriginalEventTagline(env.DB, tagline, slug);
      await env.DB.batch([
        env.DB.prepare("UPDATE curated_event_records SET tagline = ?, updated_at = ? WHERE slug = ?").bind(tagline, new Date().toISOString(), slug),
        env.DB.prepare("UPDATE party_submissions SET tagline = ? WHERE event_slug = ?").bind(tagline, slug),
      ]);
      await recordAudit(env.DB, { session, action: "events.copy_updated", targetType: "event", targetId: slug, outcome: "success", detail: "Updated the individual event line", requestId: requestMetadata(request).requestId });
      return Response.json({ saved: true, slug, tagline });
    }
    const { startsAt, endsAt: plannedEnd, openEnded } = readEventSchedule(String(body.startsAt ?? ""), String(body.endsAt ?? "").trim());
    const endsAt = openEnded && body.staffEndAt ? readEventSchedule(startsAt, String(body.staffEndAt)).endsAt : plannedEnd;
    const salesOpenAt = validDate(body.salesOpenAt, true);
    const salesCloseAt = validDate(body.salesCloseAt, true) ?? startsAt;
    if (salesOpenAt && salesCloseAt <= salesOpenAt) throw new Error("Ticket sales must close after they open.");
    if (salesCloseAt > startsAt) throw new Error("Ticket sales cannot close after the event starts.");
    const eventState = String(body.eventState ?? "") as EventState;
    if (!["on_sale", "sold_out", "cancelled", "postponed", "rescheduled"].includes(eventState)) throw new Error("Choose a valid event state.");

    const { env } = await import("cloudflare:workers");
    const current = await env.DB.prepare("SELECT id, submission_id AS submissionId, title, starts_at AS startsAt, event_state AS eventState, schedule_status AS scheduleStatus, announcement_only AS announcementOnly, status, dress_code AS dressCode, colour_scheme AS colourScheme, awareness_note AS awarenessNote, guest_perk AS guestPerk, tagline FROM curated_event_records WHERE slug = ? AND removed_at IS NULL AND archived_at IS NULL LIMIT 1")
      .bind(slug).first<{ id: string; submissionId: string; title: string; startsAt: string; eventState: string; scheduleStatus: string; announcementOnly: number; status: string; dressCode: string | null; colourScheme: string | null; awarenessNote: string | null; guestPerk: string | null; tagline: string | null }>();
    if (!current) return Response.json({ error: "Event not found." }, { status: 404 });
    if (eventState === "cancelled" && current.eventState !== "cancelled") throw new Error("Request cancellation in Event operations so another authorised person can approve it.");
    if (current.eventState === "cancelled" && eventState !== "cancelled") throw new Error("A cancelled event cannot be reopened through the event editor.");
    const opening = body.action === "open_sales";
    const announcementOnly = Boolean(current.announcementOnly) && !opening;
    if (opening && (!current.announcementOnly || current.status !== "published" || eventState !== "on_sale" || startsAt <= new Date().toISOString())) {
      throw new Error("Publish the announcement and confirm a future start before opening ticket sales.");
    }
    if (!Array.isArray(body.tiers) || body.tiers.length > 12 || (!announcementOnly && !body.tiers.length)) {
      throw new Error("Add between one and twelve ticket tiers before opening sales.");
    }
    if (announcementOnly && body.tiers.length) throw new Error("Use Open ticket sales to publish ticket tiers.");
    const scheduleStatus = announcementOnly ? "end_pending" : opening ? "confirmed" : String(body.scheduleStatus ?? current.scheduleStatus);
    if (!["confirmed", "coming_soon", "end_pending"].includes(scheduleStatus)) throw new Error("Choose a valid date status.");
    if (scheduleStatus === "coming_soon" && current.scheduleStatus !== "coming_soon") throw new Error("Use postponement when a previously announced date is no longer confirmed.");
    const tagline = body.tagline === undefined ? current.tagline : normalizeEventTagline(body.tagline, true);
    await assertOriginalEventTagline(env.DB, tagline, slug);
    const dressCode = body.dressCode === undefined ? current.dressCode : optionalText(body.dressCode, "dress code", 100);
    const awarenessNote = body.awarenessNote === undefined ? current.awarenessNote : optionalText(body.awarenessNote, "cause or occasion", 160);
    const guestPerk = body.guestPerk === undefined ? current.guestPerk : optionalText(body.guestPerk, "guest perk", 160);
    const colourScheme = body.colourScheme === undefined ? current.colourScheme : optionalText(body.colourScheme, "event colours", 30);
    if (colourScheme && !isEventColourScheme(colourScheme)) throw new Error("Choose valid event colours.");
    const existing = await env.DB.prepare("SELECT id, code FROM event_ticket_tiers WHERE event_slug = ?").bind(slug).all<{ id: string; code: string }>();
    const existingIds = new Set(existing.results.map((tier) => tier.id));
    const codes = new Set<string>();
    const tierIds = new Set<string>();
    const now = new Date().toISOString();
    const normalizedTiers = [];

    for (let index = 0; index < body.tiers.length; index += 1) {
      const tier = body.tiers[index];
      const code = text(tier.code, "ticket tier code", 40).toLowerCase();
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(code) || codes.has(code)) throw new Error("Ticket tier codes must be unique lower-case words.");
      codes.add(code);
      const id = tier.id && existingIds.has(tier.id) ? tier.id : crypto.randomUUID();
      if (tier.id && !existingIds.has(tier.id)) throw new Error("This ticket tier does not belong to the event.");
      if (tierIds.has(id)) throw new Error("A ticket tier cannot appear twice.");
      tierIds.add(id);
      const priceMinor = Number(tier.priceMinor);
      const admissionsPerUnit = Number(tier.admissionsPerUnit);
      const capacityAdmissions = Number(tier.capacityAdmissions);
      const maxUnitsPerOrder = Number(tier.maxUnitsPerOrder);
      const status = tier.status;
      if ((opening && typeof tier.priceMinor !== "number") || !Number.isInteger(priceMinor) || priceMinor < 0 || priceMinor > 100_000_000) throw new Error("Check each ticket price.");
      if (!Number.isInteger(admissionsPerUnit) || admissionsPerUnit < 1 || admissionsPerUnit > 20) throw new Error("Check admissions per ticket unit.");
      if (!Number.isInteger(capacityAdmissions) || capacityAdmissions < admissionsPerUnit || capacityAdmissions > 100_000) throw new Error("Check each tier capacity.");
      if (!Number.isInteger(maxUnitsPerOrder) || maxUnitsPerOrder < 1 || maxUnitsPerOrder > 20) throw new Error("Check each tier order limit.");
      if (!status || !["available", "sold_out", "hidden"].includes(status)) throw new Error("Check each ticket tier state.");
      const tierUsage = tier.id ? await env.DB.prepare(`
        SELECT COALESCE(SUM(CASE
          WHEN status = 'consumed' THEN admission_count
          WHEN status = 'held' AND expires_at > ? THEN admission_count ELSE 0 END), 0) AS count
        FROM inventory_reservations WHERE ticket_tier_id = ?
      `).bind(now, id).first<{ count: number }>() : null;
      if ((tierUsage?.count ?? 0) > capacityAdmissions) throw new Error(`${text(tier.name, "ticket tier name", 80)} already has more admissions allocated than the new capacity.`);
      const tierSalesOpenAt = validDate(tier.salesOpenAt, true);
      const tierSalesCloseAt = validDate(tier.salesCloseAt, true);
      if (tierSalesOpenAt && (tierSalesCloseAt ?? salesCloseAt) <= tierSalesOpenAt) throw new Error("Tier sales must close after they open.");
      if (tierSalesCloseAt && tierSalesCloseAt > startsAt) throw new Error("Tier sales cannot close after the event starts.");
      normalizedTiers.push({
        id, code, name: text(tier.name, "ticket tier name", 80),
        description: text(tier.description, "ticket tier description", 240),
        priceMinor, admissionsPerUnit, capacityAdmissions, maxUnitsPerOrder, status,
        salesOpenAt: tierSalesOpenAt, salesCloseAt: tierSalesCloseAt,
        roomBadge: tier.roomBadge === "VIP" ? "VIP" : null,
        sortOrder: index,
      });
    }

    const activeIds = new Set(normalizedTiers.map((tier) => tier.id));
    const visibleTiers = normalizedTiers.filter((tier) => tier.status !== "hidden");
    if (!announcementOnly && !visibleTiers.length) throw new Error("Keep at least one ticket tier visible.");
    if (opening && !visibleTiers.some(tier => tier.status === "available")) throw new Error("Make at least one ticket tier available first.");
    const priceFromMinor = announcementOnly ? 0 : Math.min(...visibleTiers.map((tier) => tier.priceMinor));
    const capacity = normalizedTiers.reduce((sum, tier) => sum + tier.capacityAdmissions, 0);
    const rescheduledFrom = startsAt !== current.startsAt ? current.startsAt : String(body.rescheduledFrom ?? "") || null;
    const statements: D1PreparedStatement[] = [
      env.DB.prepare(`
        UPDATE curated_event_records SET title = ?, venue = ?, venue_map_url = ?, area = ?,
          starts_at = ?, ends_at = ?, open_ended = ?, announcement_only = ?, vibe = ?, price_from_minor = ?, capacity = ?,
          sales_open_at = ?, sales_close_at = ?, age_restriction = ?, lineup = ?,
          event_state = ?, schedule_status = ?, rescheduled_from = ?, curation_note = ?, tagline = ?, dress_code = ?, colour_scheme = ?, awareness_note = ?, guest_perk = ?, updated_at = ?
        WHERE slug = ? AND announcement_only = ? AND removed_at IS NULL AND archived_at IS NULL
      `).bind(
        text(body.title, "event title", 120), text(body.venue, "venue", 160), validUrl(body.venueMapUrl),
        text(body.area, "area", 80), startsAt, endsAt, Number(openEnded), Number(announcementOnly), text(body.vibe, "event mood", 30),
        priceFromMinor, capacity, announcementOnly ? null : salesOpenAt, announcementOnly ? null : salesCloseAt, text(body.ageRestriction, "age restriction", 20),
        text(body.lineup, "line-up", 1000), eventState, scheduleStatus, rescheduledFrom,
        text(body.curationNote, "customer-facing event note", 1800), tagline, dressCode, colourScheme, awarenessNote, guestPerk, now, slug, current.announcementOnly,
      ),
      env.DB.prepare("UPDATE party_submissions SET tagline = ? WHERE event_slug = ?").bind(tagline, slug),
      ...normalizedTiers.map((tier) => env.DB.prepare(`
        INSERT INTO event_ticket_tiers (
          id, event_slug, code, name, description, price_minor, admissions_per_unit,
          capacity_admissions, max_units_per_order, status, sales_open_at, sales_close_at,
          room_badge, sort_order, created_at, updated_at
        ) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (SELECT 1 FROM curated_event_records WHERE slug = ? AND announcement_only = 0 AND updated_at = ?)
        ON CONFLICT(id) DO UPDATE SET code = excluded.code, name = excluded.name,
          description = excluded.description, price_minor = excluded.price_minor,
          admissions_per_unit = excluded.admissions_per_unit,
          capacity_admissions = excluded.capacity_admissions,
          max_units_per_order = excluded.max_units_per_order, status = excluded.status,
          sales_open_at = excluded.sales_open_at, sales_close_at = excluded.sales_close_at,
          room_badge = excluded.room_badge, sort_order = excluded.sort_order, updated_at = excluded.updated_at
      `).bind(
        tier.id, slug, tier.code, tier.name, tier.description, tier.priceMinor,
        tier.admissionsPerUnit, tier.capacityAdmissions, tier.maxUnitsPerOrder, tier.status,
        tier.salesOpenAt, tier.salesCloseAt, tier.roomBadge, tier.sortOrder, now, now, slug, now,
      )),
      ...existing.results.filter((tier) => !announcementOnly && !activeIds.has(tier.id)).map((tier) => env.DB.prepare("UPDATE event_ticket_tiers SET status = 'hidden', updated_at = ? WHERE id = ? AND event_slug = ? AND EXISTS (SELECT 1 FROM curated_event_records WHERE slug = ? AND announcement_only = 0 AND updated_at = ?)").bind(now, tier.id, slug, slug, now)),
      // Event availability is checked at admission. Editing metadata must never
      // revive tickets voided by a refund, return, dispute or RSVP cancellation.
      env.DB.prepare(`
        INSERT INTO curation_audit_events (id, submission_id, action, from_status, to_status, note, actor, created_at)
        VALUES (?, ?, 'edit_event_inventory', ?, ?, ?, ?, ?)
      `).bind(crypto.randomUUID(), current.submissionId, current.status, current.status, `Updated ${normalizedTiers.length} ticket tiers and event operations.`, session.actor, now),
    ];
    const [saved] = await env.DB.batch(statements);
    if (!saved.meta.changes) return Response.json({ error: "Event changed. Reload it before editing." }, { status: 409 });
    if (!announcementOnly && !opening && (current.eventState !== eventState || current.startsAt !== startsAt)) {
      const title = eventState === "cancelled" ? `${current.title} is cancelled` : eventState === "postponed" ? `${current.title} is postponed` : eventState === "rescheduled" ? `${current.title} has a new date` : `${current.title} was updated`;
      const message = eventState === "rescheduled" ? "Open My Nights to accept the new date or request a refund review." : eventState === "cancelled" || eventState === "postponed" ? "Open My Nights for status, refund eligibility and support." : "Open My Nights for the latest details.";
      await notifyEventAttendees(env, slug, { kind: "event_status", title, body: message, url: `/my-nights/${encodeURIComponent(slug)}?view=purchase`, sourceId: `event-status-${slug}-${now}`, tag: `event-${slug}` });
    }
    await recordAudit(env.DB, { session, action: "events.inventory_updated", targetType: "event", targetId: slug, outcome: "success", detail: `${normalizedTiers.length} tiers`, requestId: requestMetadata(request).requestId });
    return Response.json({ saved: true, slug, updatedAt: now });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The event could not be saved.";
    return Response.json({ error: /curated_events_tagline_unique/iu.test(message) ? "That event line is already in use. Write one just for this event." : message }, { status: 400 });
  }
}
