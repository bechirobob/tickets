import { limitRequestBody } from '../../../../lib/request-body';
import { ensureOrganizerAccess } from "../../../../lib/organizer-invitations";
import { retryFailedDeliveries } from "../../../../lib/email-delivery";
import { normalizeEventTagline, assertOriginalEventTagline } from "../../../../lib/event-copy";
import type { BatchItem } from "drizzle-orm/batch";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "../../../../db";
import { curatedEventRecords, curationAuditEvents, eventHosts, eventTicketTiers, hosts, partySubmissions, staffAccounts, staffEventAssignments } from "../../../../db/schema";
import { hasPermission, mutationHasValidOrigin, readAdminSession, recordAudit, requestMetadata } from "../../../../lib/admin-session";

export const dynamic = "force-dynamic";

type SubmissionStatus = "submitted" | "in_review" | "changes_requested" | "approved" | "rejected" | "scheduled" | "published" | "unpublished" | "archived";
type Action = "start_review" | "request_changes" | "approve" | "reject" | "schedule" | "publish" | "unpublish" | "archive";

const transitions: Record<Action, SubmissionStatus[]> = {
  start_review: ["submitted", "changes_requested"],
  request_changes: ["submitted", "in_review", "approved"],
  approve: ["in_review", "changes_requested"],
  reject: ["submitted", "in_review", "changes_requested"],
  schedule: ["approved", "unpublished", "scheduled"],
  publish: ["approved", "scheduled", "unpublished"],
  unpublish: ["published", "scheduled"],
  archive: ["rejected", "unpublished"],
};

const targetStatus: Record<Action, SubmissionStatus> = {
  start_review: "in_review",
  request_changes: "changes_requested",
  approve: "approved",
  reject: "rejected",
  schedule: "scheduled",
  publish: "published",
  unpublish: "unpublished",
  archive: "archived",
};

function slugify(value: string) {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 72);
}

async function actorOrUnauthorized(request: Request) {
  const actor = await readAdminSession(request.headers.get("cookie"));
  return actor && hasPermission(actor, "curation.manage") ? actor : null;
}

export async function GET(request: Request) {
  const actor = await actorOrUnauthorized(request);
  if (!actor) return Response.json({ error: "Sign in is required." }, { status: 401 });
  const db = await getDb();
  const submissions = await db.select().from(partySubmissions).where(sql`${partySubmissions.status} <> 'draft' AND NOT EXISTS (SELECT 1 FROM curated_event_records event WHERE event.submission_id = ${partySubmissions.id} AND (event.removed_at IS NOT NULL OR event.archived_at IS NOT NULL))`).orderBy(desc(partySubmissions.createdAt));
  return Response.json({ submissions }, { headers: { "cache-control": "no-store" } });
}

export async function PATCH(request: Request) {
  const bounded = await limitRequestBody(request);
  if (bounded instanceof Response) return bounded;
  request = bounded;

  const actor = await actorOrUnauthorized(request);
  if (!actor) return Response.json({ error: "Sign in is required." }, { status: 401 });
  if (!mutationHasValidOrigin(request)) return Response.json({ error: "This request was not accepted." }, { status: 403 });
  try {
    const body = await request.json() as { tagline?: string; id?: string; action?: Action; note?: string; curationNote?: string; scheduledPublishAt?: string };
    if (!body.id || !body.action || !transitions[body.action]) return Response.json({ error: "Invalid review action." }, { status: 400 });

    const db = await getDb();
    const [current] = await db.select().from(partySubmissions).where(eq(partySubmissions.id, body.id)).limit(1);
    if (!current) return Response.json({ error: "Submission not found." }, { status: 404 });
    const archived = await db.select({ slug: curatedEventRecords.slug }).from(curatedEventRecords)
      .where(sql`${curatedEventRecords.submissionId} = ${current.id} AND ${curatedEventRecords.archivedAt} IS NOT NULL`).limit(1);
    if (archived.length) return Response.json({ error: "Restore the archived event before editing its submission." }, { status: 409 });
    if (!transitions[body.action].includes(current.status as SubmissionStatus)) {
      return Response.json({ error: `Cannot ${body.action.replaceAll("_", " ")} a ${current.status.replaceAll("_", " ")} submission.` }, { status: 409 });
    }

    const next = targetStatus[body.action];
    const now = new Date().toISOString();
    const curationNote = String(body.curationNote ?? current.curationNote ?? "").trim();
    const reviewNote = String(body.note ?? "").trim() || current.reviewNote;
    if (["request_changes", "reject"].includes(body.action) && !String(body.note ?? "").trim()) {
      return Response.json({ error: "Add a clear note for the organiser." }, { status: 400 });
    }
    if (["approve", "schedule", "publish"].includes(body.action) && curationNote.length < 25) {
      return Response.json({ error: "Add a useful ‘why it made the list’ note first." }, { status: 400 });
    }

    let scheduledPublishAt: string | null = current.scheduledPublishAt;
    if (body.action === "schedule") {
      const timestamp = new Date(String(body.scheduledPublishAt ?? "")).getTime();
      if (!Number.isFinite(timestamp) || timestamp <= Date.now()) return Response.json({ error: "Choose a future publication time." }, { status: 400 });
      scheduledPublishAt = new Date(timestamp).toISOString();
    }
    if (body.action === "publish") scheduledPublishAt = null;

    const eventSlug = current.eventSlug ?? `${slugify(current.title)}-${current.id.slice(0, 5)}`;
    const { env } = await import("cloudflare:workers");
    const tagline = normalizeEventTagline(body.tagline ?? current.tagline, ["approve", "schedule", "publish"].includes(body.action));
    await assertOriginalEventTagline(env.DB, tagline, eventSlug);
    const update = {
      tagline,
      organizerAccessPending: ["approve", "schedule", "publish"].includes(body.action) ? 1 : 0,
      status: next,
      reviewNote,
      curationNote: curationNote || null,
      scheduledPublishAt,
      publishedAt: body.action === "publish" ? now : current.publishedAt,
      eventSlug: ["approve", "schedule", "publish", "unpublish"].includes(body.action) ? eventSlug : current.eventSlug,
      updatedAt: now,
    };

    const updateSubmission = db.update(partySubmissions).set(update).where(eq(partySubmissions.id, current.id));
    const addAuditEvent = db.insert(curationAuditEvents).values({
      id: crypto.randomUUID(), submissionId: current.id, action: body.action,
      fromStatus: current.status, toStatus: next, note: reviewNote,
      actor: actor.actor, createdAt: now,
    });

    if (["approve", "schedule", "publish", "unpublish"].includes(body.action)) {
      const publicStatus = next === "published" ? "published" : next === "scheduled" ? "scheduled" : "unpublished";
      const hostRevision = crypto.randomUUID();
      const publishEvent = db.insert(curatedEventRecords).values({
        id: current.id,
        submissionId: current.id,
        hostRevision: sql`(SELECT CASE WHEN host_ids IS NOT NULL THEN ${hostRevision} END FROM party_submissions WHERE id=${current.id})`,
        slug: eventSlug,
        title: current.title,
        venue: current.venueName,
        venueMapUrl: current.venueMapUrl,
        area: current.area,
        startsAt: current.startsAt,
        endsAt: current.endsAt,
        vibe: current.vibe,
        priceFromMinor: current.priceFromMinor,
        capacity: current.capacity,
        salesOpenAt: now,
        salesCloseAt: current.startsAt,
        ageRestriction: current.ageRestriction,
        lineup: current.lineup,
        eventState: "on_sale",
        imageUrl: current.posterObjectKey ? `/api/media/${current.id}` : "https://images.unsplash.com/photo-1492684223066-81342ee5ff30?auto=format&fit=crop&w=1800&q=88",
        curationNote, tagline,
        status: publicStatus,
        scheduledPublishAt,
        publishedAt: next === "published" ? now : current.publishedAt,
        createdAt: now,
        updatedAt: now,
      }).onConflictDoUpdate({
        target: curatedEventRecords.submissionId,
        set: {
          // Publication changes must preserve the live event's edited venue,
          // schedule, capacity and price. The submission is an intake snapshot.
          status: publicStatus, scheduledPublishAt,
          publishedAt: next === "published" ? now : current.publishedAt,
          curationNote, tagline, updatedAt: now,
        },
      });
      const defaultTier = db.insert(eventTicketTiers).values({
        id: `${current.id}:general`, eventSlug, code: "general", name: "General admission",
        description: "One admission to the event", priceMinor: current.priceFromMinor,
        admissionsPerUnit: 1, capacityAdmissions: current.capacity, maxUnitsPerOrder: 10,
        status: "available", salesOpenAt: now, salesCloseAt: current.startsAt,
        sortOrder: 0, createdAt: now, updatedAt: now,
      }).onConflictDoNothing({ target: [eventTicketTiers.eventSlug, eventTicketTiers.code] });
      // Resolve the owner's choices inside the publication transaction. Re-publishing
      // cannot overwrite an edited list, including an explicitly cleared one.
      const unassigned = sql`e.host_revision IS NULL AND NOT EXISTS (
        SELECT 1 FROM event_hosts existing WHERE existing.event_slug=e.slug
      )`;
      const chosen = db.insert(eventHosts).select(sql`
        SELECT e.slug, h.id, 'Host', choice.key=0, ${now}
        FROM curated_event_records e JOIN party_submissions s ON s.id=e.submission_id
        JOIN json_each(s.host_ids) choice JOIN hosts h ON h.id=choice.value
        WHERE e.slug=${eventSlug} AND e.host_revision=${hostRevision}`);
      const hostSteps: BatchItem<"sqlite">[] = [chosen];
      if (body.action !== "approve" && current.hostIds === null) {
        const hostSlug = slugify(current.organizerName) || `host-${current.id.slice(0, 8)}`;
        const legacy = sql`FROM curated_event_records e JOIN party_submissions s ON s.id=e.submission_id
          WHERE e.slug=${eventSlug} AND s.host_ids IS NULL AND ${unassigned}`;
        // A public submission may never rename a pre-existing profile.
        const publishHost = db.insert(hosts).select(sql`
          SELECT NULL, 0, ${"host:"+hostSlug}, ${hostSlug}, ${current.organizerName},
            ${current.organizerName+" is a reviewed event Host on BeCore Tickets."},
            'Accra','reviewed',NULL,NULL,NULL,NULL,NULL,NULL,${now},${now} ${legacy}
        `).onConflictDoNothing({target:hosts.slug});
        const connectHost = db.insert(eventHosts).select(sql`
          SELECT ${eventSlug}, h.id, 'Host', 1, ${now} FROM hosts h
          WHERE h.slug=${hostSlug} AND h.deleted_at IS NULL AND EXISTS (SELECT 1 ${legacy})`);
        hostSteps.push(publishHost, connectHost);
      }
      const [linkedOrganizer] = await db.select({ id: staffAccounts.id }).from(staffAccounts).where(and(
        eq(staffAccounts.normalizedEmail, current.contactEmail.trim().toLowerCase()),
        eq(staffAccounts.role, "organizer"),
        eq(staffAccounts.status, "active"),
      )).limit(1);
      if (linkedOrganizer) {
        const connectOrganizer = db.insert(staffEventAssignments).values({
          accountId: linkedOrganizer.id, eventSlug, assignedBy: actor.accountId, assignedAt: now,
        }).onConflictDoNothing({ target: [staffEventAssignments.accountId, staffEventAssignments.eventSlug] });
        await db.batch([updateSubmission, addAuditEvent, publishEvent, defaultTier, ...hostSteps, connectOrganizer]);
      } else {
        await db.batch([updateSubmission, addAuditEvent, publishEvent, defaultTier, ...hostSteps]);
      }
    } else {
      await db.batch([updateSubmission, addAuditEvent]);
    }

    await recordAudit(env.DB, { session: actor, action: `curation.${body.action}`, targetType: "submission", targetId: current.id, outcome: "success", detail: next, requestId: requestMetadata(request).requestId });

    let accessNotice: string | undefined;
    if (["approve", "schedule", "publish"].includes(body.action)) {
      try {
        const access = await ensureOrganizerAccess(env.DB, { submissionId: current.id }, actor.accountId);
        accessNotice = access.state === "activated" ? "Their existing organiser login is ready." : "Password setup email queued. Check Organiser access for delivery and activation.";
        await retryFailedDeliveries(env, 5, "invitations");
      } catch {
        accessNotice = "Approval saved. Organiser access needs attention—open Organiser access to retry.";
      }
    }
    return Response.json({ id: current.id, status: next, scheduledPublishAt, accessNotice });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The review action could not be saved.";
    return Response.json({ error: /curated_events_tagline_unique|UNIQUE constraint/iu.test(message) ? "That event line is already in use. Write one just for this event." : message }, { status: 400 });
  }
}
