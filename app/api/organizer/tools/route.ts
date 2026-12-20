import { mutationHasValidOrigin, type AdminSession } from "../../../../lib/admin-session";
import {
  OrganizerError,
  organizerScope,
  organizerSession,
  privateHeaders,
} from "../../../../lib/organizer-access";
import { limitRequestBody } from "../../../../lib/request-body";
import { enforceRateLimit } from "../../../../lib/security-controls";
import { saveTask, taskList, taskUpdates } from "../../../../lib/staff-tasks";

const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: privateHeaders });
function failure(error: unknown) {
  return error instanceof OrganizerError
    ? reply({ error: error.message }, error.status)
    : reply({ error: "Could not load the workspace. Try again." }, 500);
}

type NoticeRow = {
  kind: "requests" | "confirmed" | "orders";
  slug: string;
  title: string;
  count: number;
  latest: string;
  seen: number;
};

// Keep the host inbox separate from Operations. Only aggregate activity, never guest details.
async function inbox(db: D1Database, session: AdminSession) {
  const scope = organizerScope(session);
  const result = await db
    .prepare(
      `WITH events AS (
   SELECT e.slug,e.title FROM curated_event_records e
   WHERE e.archived_at IS NULL AND e.removed_at IS NULL AND ${scope.sql}
 ), activity(kind,slug,count,latest) AS (
   SELECT 'requests',r.event_slug,count(*),max(r.updated_at)
   FROM event_registrations r JOIN events e ON r.event_slug=e.slug WHERE r.status='requested' GROUP BY r.event_slug
   UNION ALL
   SELECT 'confirmed',r.event_slug,count(*),max(r.updated_at)
   FROM event_registrations r JOIN events e ON r.event_slug=e.slug
   WHERE r.status='confirmed' AND datetime(r.updated_at)>=datetime('now','-7 days') GROUP BY r.event_slug
   UNION ALL
   SELECT 'orders',o.event_slug,count(*),max(coalesce(o.paid_at,o.created_at))
   FROM orders o JOIN events e ON o.event_slug=e.slug
   WHERE o.status='paid' AND datetime(coalesce(o.paid_at,o.created_at))>=datetime('now','-7 days') GROUP BY o.event_slug
 )
 SELECT a.*,e.title,r.version IS NOT NULL AS seen
 FROM activity a JOIN events e ON a.slug=e.slug
 LEFT JOIN staff_notice_reads r ON r.account_id=? AND r.notice='host:'||a.kind||':'||a.slug AND r.version=a.latest
 ORDER BY seen,datetime(a.latest) DESC,a.kind,a.slug LIMIT 100`,
    )
    .bind(...scope.bindings, session.accountId)
    .all<NoticeRow>();
  return result.results.map((row) => ({ ...row, key: "host:" + row.kind + ":" + row.slug }));
}

export async function GET(request: Request) {
  try {
    const { env } = await import("cloudflare:workers");
    const session = await organizerSession(request, env.DB);
    if (!(await enforceRateLimit(env.PAYMENT_NETWORK_RATE_LIMITER, "host-tools:" + session.accountId)))
      return reply({ error: "Try again in a minute." }, 429);
    const p = new URL(request.url).searchParams;
    if (p.get("view") === "notifications") return reply({ notices: await inbox(env.DB, session) });
    // Owners use the existing staff task API, with its own permission and assignment checks.
    if (session.role !== "organizer" || p.get("view") !== "tasks")
      return reply({ error: "Unavailable." }, 403);
    const id = p.get("task") || "",
      page = Math.max(1, Math.min(100000, parseInt(p.get("page") || "1", 10) || 1));
    const data = await taskList(
      env.DB,
      session,
      p.get("done") === "1",
      id ? 1 : page,
      p.get("event") || "",
      id,
    );
    if (!id) return reply(data);
    if (!data.tasks.length) return reply({ error: "Task no longer available." }, 404);
    return reply({ ...data, updates: await taskUpdates(env.DB, session, id, page) });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    const bounded = await limitRequestBody(request, 16000);
    if (bounded instanceof Response) return bounded;
    const { env } = await import("cloudflare:workers");
    const session = await organizerSession(bounded, env.DB);
    if (!mutationHasValidOrigin(bounded)) return reply({ error: "Could not verify this request." }, 403);
    const body = (await bounded.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return reply({ error: "Invalid request." }, 400);
    const read = body.action === "read";
    if (
      !(await enforceRateLimit(
        env.PUBLIC_WRITE_RATE_LIMITER,
        "host-tools:" + session.accountId + ":" + (read ? "read" : "tasks"),
      ))
    )
      return reply({ error: "Try again in a minute." }, 429);
    if (read) {
      const item = (await inbox(env.DB, session)).find((x) => x.key === body.key && x.latest === body.latest);
      if (!item) return reply({ error: "This notification changed. Refresh to try again." }, 409);
      await env.DB.prepare(
        "INSERT INTO staff_notice_reads(account_id,notice,version) VALUES(?,?,?) ON CONFLICT(account_id,notice) DO UPDATE SET version=excluded.version",
      )
        .bind(session.accountId, item.key, item.latest)
        .run();
      return reply({ saved: true });
    }
    if (session.role !== "organizer") return reply({ error: "Use the staff task editor." }, 403);
    return (await saveTask(env.DB, session, body))
      ? reply({ saved: true })
      : reply({ error: "Check the task and event, then refresh and try again." }, 409);
  } catch (error) {
    return failure(error);
  }
}
