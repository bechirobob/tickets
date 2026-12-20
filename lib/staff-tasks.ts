import { prepareAudit, type AdminSession } from "./admin-session";
import { type StaffRole } from "./staff-roles";

export type Task = {
  id: string;
  title: string;
  eventSlug: string | null;
  eventTitle: string | null;
  assignee: string;
  name: string | null;
  revision: number;
  done: number;
  updated: string;
};
export type TaskUpdate = {
  author: string | null;
  action: string;
  recipient: string | null;
  note: string;
  created: string;
  revision: number;
};
export type Person = { id: string; name: string; role: StaffRole };

export function taskScope(session: AdminSession) {
  if (session.role === "owner") return { sql: "1", args: [] };
  return {
    sql: `t.assignee=? AND t.assignee_role=? AND (t.event_slug IS NULL OR EXISTS(
    SELECT 1 FROM curated_event_records e WHERE e.slug=t.event_slug AND e.removed_at IS NULL AND e.archived_at IS NULL
    AND (? NOT IN ('gate','moderator','organizer') OR EXISTS(SELECT 1 FROM staff_event_assignments a WHERE a.account_id=t.assignee AND a.event_slug=e.slug))))`,
    args: [session.accountId, session.role, session.role],
  };
}

const fields = `t.id,t.title,t.event_slug AS eventSlug,e.title AS eventTitle,t.assignee,
  CASE WHEN s.status='active' AND s.role=t.assignee_role AND (s.role NOT IN ('gate','moderator','organizer') OR EXISTS(
  SELECT 1 FROM staff_event_assignments a WHERE a.account_id=s.id AND a.event_slug=t.event_slug)) THEN s.display_name END AS name,
  t.revision,t.done,t.updated_at AS updated`;
const tables =
  "staff_tasks t LEFT JOIN staff_accounts s ON s.id=t.assignee LEFT JOIN curated_event_records e ON e.slug=t.event_slug";
export async function taskList(
  db: D1Database,
  session: AdminSession,
  done: boolean,
  page: number,
  event: string,
  id: string,
) {
  const scope = taskScope(session);
  const where = `WHERE ${scope.sql} AND ${id ? "t.id=?" : "t.done=?"} ${event ? "AND t.event_slug=?" : ""}`;
  const args = [...scope.args, id || Number(done), ...(event ? [event] : [])];
  const [rows, count] = await db.batch([
    db
      .prepare(`SELECT ${fields} FROM ${tables} ${where} ORDER BY t.updated_at DESC,t.id LIMIT 10 OFFSET ?`)
      .bind(...args, (page - 1) * 10),
    db.prepare(`SELECT COUNT(*) AS total FROM staff_tasks t ${where}`).bind(...args),
  ]);
  return { tasks: rows.results as Task[], total: (count.results[0] as { total: number }).total };
}
export async function taskUpdates(db: D1Database, session: AdminSession, id: string, page: number) {
  const scope = taskScope(session);
  const result = await db
    .prepare(
      `SELECT author.display_name AS author,u.action,recipient.display_name AS recipient,u.note,u.created_at AS created,u.revision
    FROM staff_task_updates u JOIN staff_tasks t ON t.id=u.task_id
    LEFT JOIN staff_accounts author ON author.id=u.author LEFT JOIN staff_accounts recipient ON recipient.id=u.recipient
    WHERE t.id=? AND ${scope.sql} ORDER BY u.revision DESC LIMIT 10 OFFSET ?`,
    )
    .bind(id, ...scope.args, (page - 1) * 10)
    .all<TaskUpdate>();
  return result.results;
}
// Reuse the same recipient rules for the picker and inside the atomic write.
function eligible(event: string, hostSelf = false) {
  // Only self-authored tasks on an assigned event are available to a host.
  if (hostSelf) return `s.status='active' AND s.role='organizer' AND EXISTS(
    SELECT 1 FROM staff_event_assignments a WHERE a.account_id=s.id AND a.event_slug=${event})`;
  return `s.status='active' AND s.role<>'organizer' AND
  (s.role NOT IN ('gate','moderator') OR EXISTS(SELECT 1 FROM staff_event_assignments a WHERE a.account_id=s.id AND a.event_slug=${event}))`;
}
export async function people(db: D1Database, event: string) {
  return (
    await db
      .prepare(
        `SELECT id,display_name AS name,role FROM staff_accounts s WHERE ${eligible("?")} ORDER BY display_name,id`,
      )
      .bind(event)
      .all<Person>()
  ).results;
}

export async function saveTask(db: D1Database, session: AdminSession, body: Record<string, unknown>) {
  const { action, id, revision, title, note = "", event = "", assignee = session.accountId } = body;
  const owner = session.role === "owner";
  if (
    typeof id !== "string" ||
    !/^[a-f0-9-]{36}$/.test(id) ||
    typeof action !== "string" ||
    !["create", "note", "assign", "complete", "reopen"].includes(action) ||
    typeof note !== "string" ||
    note.length > 1200 ||
    (action === "note" && !note.trim()) ||
    typeof event !== "string" ||
    event.length > 120 ||
    typeof assignee !== "string" ||
    (!owner && (assignee !== session.accountId || action === "assign"))
  )
    return false;
  let write;
  if (action === "create") {
    if (
      typeof title !== "string" ||
      !title.trim() ||
      title.length > 140 ||
      (!owner && session.role === "support" && event)
    )
      return false;
    write = db
      .prepare(
        `INSERT INTO staff_tasks(id,title,event_slug,assignee,assignee_role,updated_at)
    SELECT ?,?,NULLIF(?,''),s.id,s.role,? FROM staff_accounts s WHERE s.id=? AND ${eligible("?", session.role === "organizer")}
    AND (?='' OR EXISTS(SELECT 1 FROM curated_event_records WHERE slug=? AND removed_at IS NULL AND archived_at IS NULL))
    ON CONFLICT(id) DO NOTHING`,
      )
      .bind(id, title.trim(), event, new Date().toISOString(), assignee, event, event, event);
  } else {
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) return false;
    const scope = taskScope(session);
    const assign = action === "assign";
    const update = assign
      ? "assignee=?,assignee_role=(SELECT role FROM staff_accounts WHERE id=?),"
      : action === "complete"
        ? "done=1,"
        : action === "reopen"
          ? "done=0,"
          : "";
    write = db
      .prepare(
        `UPDATE staff_tasks AS t SET ${update} revision=revision+1,updated_at=? WHERE id=? AND revision=? AND ${scope.sql}
     ${assign ? `AND EXISTS(SELECT 1 FROM staff_accounts s WHERE s.id=? AND ${eligible("t.event_slug")})` : ""}
     ${action === "complete" ? "AND done=0" : action === "reopen" ? "AND done=1" : ""}`,
      )
      .bind(
        ...(assign ? [assignee, assignee] : []),
        new Date().toISOString(),
        id,
        revision,
        ...scope.args,
        ...(assign ? [assignee] : []),
      );
  }
  const [result] = await db.batch([
    write,
    db
      .prepare(
        `INSERT INTO staff_task_updates(task_id,revision,author,action,recipient,note,created_at)
    SELECT id,revision,?,?,assignee,?,updated_at FROM staff_tasks WHERE id=? AND changes()=1`,
      )
      .bind(session.accountId, action, note.trim(), id),
    prepareAudit(db, {
      session,
      action: "task." + action,
      targetType: "staff_task",
      targetId: id,
      outcome: "success",
      onlyAfterChange: true,
    }),
  ]);
  return !!result.meta.changes;
}
