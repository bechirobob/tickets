import { readAdminSession, mutationHasValidOrigin, recordAudit } from "../../../../lib/admin-session";
import { limitRequestBody } from "../../../../lib/request-body";
import { enforceRateLimit } from "../../../../lib/security-controls";
import { eventOptions, overview, staffing, activity, search } from "../../../../lib/staff-today";
import { taskList, taskUpdates, people, saveTask } from "../../../../lib/staff-tasks";

async function access(request: Request) {
  const { env } = await import("cloudflare:workers");
  const session = await readAdminSession(request.headers.get("cookie"), env.DB);
  return {
    db: env.DB,
    limiter: env.PUBLIC_WRITE_RATE_LIMITER,
    session: session && !session.mustChangePassword && session.role !== "organizer" ? session : null,
  };
}
const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "private, no-store", vary: "Cookie" } });
const denied = () => json({ error: "Staff access is required." }, 403);
export async function GET(request: Request) {
  const { db, session } = await access(request);
  if (!session) return denied();
  const params = new URL(request.url).searchParams;
  const event = params.get("event") || "",
    id = params.get("task") || "",
    page = Math.min(100000, Math.max(1, parseInt(params.get("page") || "1") || 1));
  switch (params.get("view")) {
    case null:
      return json(await overview(db, session));
    case "unread": {
      const { notices } = await overview(db, session, false);
      return json({ unread: notices.filter((n) => !n.seen).length });
    }
    case "events":
      return json(await eventOptions(db, session));
    case "tasks": {
      const data = await taskList(db, session, params.get("done") === "1", id ? 1 : page, event, id);
      if (!id) return json(data);
      if (!data.tasks.length) return json({ error: "This task is no longer available." }, 404);
      return json({ ...data, updates: await taskUpdates(db, session, id, page) });
    }
    case "people":
      return session.role === "owner" ? json({ people: await people(db, event) }) : denied();
    case "staffing":
      return session.role === "owner" && event ? json(await staffing(db, event)) : denied();
    default:
      return denied();
  }
}
export async function POST(request: Request) {
  const bounded = await limitRequestBody(request);
  if (bounded instanceof Response) return bounded;
  request = bounded;
  const { db, session, limiter } = await access(request);
  if (!session || !mutationHasValidOrigin(request)) return denied();
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body !== "object") return json({ error: "Invalid request." }, 400);
  const { action, query, page } = body;
  const bucket = action === "search" || action === "activity" || action === "read" ? action : "task";
  if (!(await enforceRateLimit(limiter, "staff-today:" + bucket + ":" + session.accountId)))
    return json({ error: "Too many requests. Wait a minute and try again." }, 429);
  if (action === "search" || action === "activity") {
    if (
      typeof query !== "string" ||
      query.length > 100 ||
      (action === "search" && query.trim().length < 2) ||
      typeof page !== "number" ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      page > 100000
    )
      return json({ error: "Check your search and try again." }, 400);
    if (action === "activity")
      return session.role === "owner" ? json(await activity(db, page, query.trim())) : denied();
    const result = await search(db, session, query.trim(), page);
    await recordAudit(db, {
      session,
      action: "workspace.search",
      targetType: "staff_search",
      outcome: "success",
    });
    return json(result);
  }
  if (action === "read") {
    const notices = (await overview(db, session, false)).notices.filter(
      (n) => n.key === body.key && n.version === body.version,
    );
    if (!notices.length) return json({ error: "This notification changed. Refresh the list." }, 409);
    await db
      .prepare(
        "INSERT INTO staff_notice_reads(account_id,notice,version) VALUES (?,?,?) ON CONFLICT(account_id,notice) DO UPDATE SET version=excluded.version",
      )
      .bind(session.accountId, notices[0].key, notices[0].version)
      .run();
    return json({ saved: true });
  }
  return (await saveTask(db, session, body))
    ? json({ saved: true })
    : json({ error: "Could not save. Refresh and check the task and assignment before trying again." }, 409);
}
