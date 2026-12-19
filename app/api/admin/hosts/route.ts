import {
  hasPermission,
  mutationHasValidOrigin,
  prepareAudit,
  readAdminSession,
} from "../../../../lib/admin-session";
import {
  directoryHosts,
  hostTarget,
  previewHost,
  setHosts,
  validIds,
  type HostTarget,
} from "../../../../lib/host-directory";
import { limitRequestBody } from "../../../../lib/request-body";
import { enforceRateLimit } from "../../../../lib/security-controls";

async function owner(request: Request) {
  const { env } = await import("cloudflare:workers");
  const session = await readAdminSession(request.headers.get("cookie"), env.DB);
  return { env, session: session && hasPermission(session, "accounts.manage") ? session : null };
}
const reply = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "private, no-store", vary: "Cookie" } });
const denied = () => reply({ error: "Owner access is required." }, 403);
function target(event: unknown, submission: unknown): HostTarget | null {
  if (typeof event === "string" && event && event.length <= 160 && !submission) return { event };
  if (typeof submission === "string" && submission && submission.length <= 160 && !event)
    return { submission };
  return null;
}
export async function GET(request: Request) {
  const { env, session } = await owner(request);
  if (!session) return denied();
  const params = new URL(request.url).searchParams;
  const selected = target(params.get("event"), params.get("submission"));
  const selection = selected ? await hostTarget(env.DB, selected) : null;
  if ((params.has("event") || params.has("submission")) && !selection)
    return reply({ error: "This event is unavailable." }, 404);
  return reply({ hosts: await directoryHosts(env.DB), selection });
}

export async function POST(request: Request) {
  const bounded = await limitRequestBody(request, 24000);
  if (bounded instanceof Response) return bounded;
  const { env, session } = await owner(bounded);
  if (!session || !mutationHasValidOrigin(bounded)) return denied();
  if (!(await enforceRateLimit(env.PUBLIC_WRITE_RATE_LIMITER, "host-directory:" + session.accountId)))
    return reply({ error: "Wait a minute before making more changes." }, 429);
  const data = (await bounded.json().catch(() => null)) as Record<string, unknown> | null;
  if (!data || typeof data !== "object") return reply({ error: "Check your changes." }, 400);
  const { action, id } = data;
  const now = new Date().toISOString(),
    db = env.DB;
  if (action === "set") {
    const selected = target(data.event, data.submission);
    if (!selected || !validIds(data.ids)) return reply({ error: "Choose valid hosts." }, 400);
    const saved = await setHosts(db, session, selected, data.revision, data.ids);
    return saved
      ? reply({ saved: true })
      : reply({ error: "The event or host list changed. Refresh and try again." }, 409);
  }
  if (action === "create") {
    const name = typeof data.name === "string" ? data.name.trim().replace(/\s+/g, " ") : "";
    const city = typeof data.city === "string" ? data.city.trim() : "";
    const bio = typeof data.bio === "string" ? data.bio.trim() : "";
    if (!name || name.length > 120 || !city || city.length > 80 || bio.length > 800)
      return reply({ error: "Check the name, city and bio." }, 400);
    const slug = name
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/gu, "")
      .replace(/[^a-z0-9]+/gu, "-")
      .slice(0, 72)
      .replace(/^-|-$/gu, "");
    if (!slug) return reply({ error: "Include a letter or number in the name for the public link." }, 400);
    const hostId = "host:" + crypto.randomUUID();
    const [created] = await db.batch([
      db
        .prepare(
          `INSERT INTO hosts(id,slug,name,city,bio,verification_status,created_at,updated_at,directory_listed)
      SELECT ?,?,?,?,?,'reviewed',?,?,1 WHERE NOT EXISTS(SELECT 1 FROM hosts WHERE name=? COLLATE NOCASE)
      ON CONFLICT(slug) DO NOTHING`,
        )
        .bind(hostId, slug, name, city, bio, now, now, name),
      prepareAudit(db, {
        session,
        action: "host.create",
        targetType: "host",
        targetId: hostId,
        outcome: "success",
        onlyAfterChange: true,
      }),
    ]);
    if (!created.meta.changes)
      return reply(
        { error: "That name or public link is already in use. Look in Hosts, including Deleted." },
        409,
      );
    return reply(
      {
        host: {
          id: hostId,
          slug,
          name,
          city,
          brand: null,
          verified: 0,
          deleted: 0,
          listed: 1,
          eventCount: 0,
        },
      },
      201,
    );
  }
  if ((action === "delete" || action === "restore") && typeof id === "string" && id !== previewHost) {
    const [changed] = await db.batch([
      db
        .prepare(
          `UPDATE hosts SET deleted_at=?, updated_at=? WHERE id=? AND deleted_at IS ${action === "delete" ? "NULL" : "NOT NULL"}`,
        )
        .bind(action === "delete" ? now : null, now, id),
      prepareAudit(db, {
        session,
        action: "host." + action,
        targetType: "host",
        targetId: id,
        outcome: "success",
        onlyAfterChange: true,
      }),
    ]);
    return changed.meta.changes
      ? reply({ saved: true })
      : reply({ error: "This host changed. Refresh the directory." }, 409);
  }
  return reply({ error: "Choose a valid host action." }, 400);
}
