import { hasPermission, type AdminSession } from "./admin-session";
import { readiness } from "./event-readiness";
import { taskScope } from "./staff-tasks";

export type CalendarEvent = {
  slug: string;
  title: string;
  starts: string;
  ends: string;
  venue: string;
  passed?: number;
  checks?: number;
  checked?: number;
  tickets?: number;
};
export type Notice = {
  key: string;
  version: string;
  label: string;
  event: string | null;
  title: string | null;
  href: string;
  kind: string;
  seen: boolean;
};
export type SearchItem = { kind: string; label: string; detail: string; href: string };
export type Activity = {
  id: string;
  actor: string;
  action: string;
  target: string;
  taskId: string | null;
  outcome: string;
  created: string;
};
export type StaffMember = { id: string; name: string; role: string; seen: string | null };
export type Device = {
  id: string;
  accountId: string;
  gate: string;
  name: string | null;
  seen: string;
  pending: number;
  active: number;
};

export function eventAccess(session: AdminSession) {
  switch (session.role) {
    case "gate":
    case "moderator":
      return {
        sql: "EXISTS(SELECT 1 FROM staff_event_assignments a WHERE a.event_slug=e.slug AND a.account_id=?)",
        args: [session.accountId],
      };
    case "support":
      return { sql: "EXISTS(SELECT 1 FROM support_cases c WHERE c.event_slug=e.slug)", args: [] };
    default:
      return { sql: "1", args: [] };
  }
}
export async function eventOptions(db: D1Database, session: AdminSession) {
  const access = eventAccess(session);
  const rows = await db
    .prepare(
      `SELECT e.slug,e.title FROM curated_event_records e WHERE ${live} AND ${access.sql}
 ORDER BY CASE WHEN julianday(e.ends_at)>=julianday('now') THEN julianday(e.starts_at) ELSE 10000000-julianday(e.starts_at) END,e.slug`,
    )
    .bind(...access.args)
    .all();
  return { events: rows.results };
}
const live = "e.removed_at IS NULL AND e.archived_at IS NULL";
export async function overview(db: D1Database, session: AdminSession, includeAttendance = true) {
  const owner = session.role === "owner",
    events = hasPermission(session, "events.manage"),
    money = hasPermission(session, "orders.manage");
  const access = eventAccess(session);
  const calendar = await db
    .prepare(
      `SELECT e.slug,e.title,e.starts_at AS starts,e.ends_at AS ends,e.venue
 ${
   events
     ? `,${readiness.length} AS checks,(SELECT count(*) FROM event_readiness_checks WHERE event_slug=e.slug AND status='passed') AS passed`
     : ""
 }
 ${
   events && includeAttendance
     ? ",coalesce(attendance.checked,0) AS checked,coalesce(attendance.tickets,0) AS tickets"
     : ""
 }
 FROM curated_event_records e
 ${
   events && includeAttendance
     ? `LEFT JOIN (SELECT event_slug,COUNT(*) AS tickets,SUM(status='checked_in') AS checked
  FROM tickets WHERE status IN ('issued','checked_in') GROUP BY event_slug) attendance ON attendance.event_slug=e.slug`
     : ""
 }
 WHERE ${live} AND ${access.sql}
 ORDER BY CASE WHEN julianday(e.ends_at)>=julianday('now') THEN julianday(e.starts_at) ELSE 10000000-julianday(e.starts_at) END,e.slug`,
    )
    .bind(...access.args)
    .all<CalendarEvent>();
  const scope = taskScope(session);
  // Only project the counts and labels needed by this staff member.
  const queries = [
    `SELECT 'task' AS kind,t.event_slug AS event,t.id AS item,t.title AS label,t.revision AS stamp,1 AS n FROM staff_tasks t WHERE t.done=0 AND ${scope.sql}`,
    ...(events
      ? [
          "SELECT 'incident',event_slug,'','Review incidents',max(created_at),count(*) FROM operational_incidents WHERE status!='resolved' GROUP BY event_slug",
          "SELECT 'submission',NULL,'','Review submissions',max(created_at),count(*) FROM party_submissions WHERE status IN ('submitted','in_review','changes_requested')",
          "SELECT 'approval',event_slug,'cancel','Review cancellation requests',max(requested_at),count(*) FROM approval_requests WHERE kind='event_cancellation' AND status='pending' AND requested_by<>? GROUP BY event_slug",
        ]
      : []),
    ...(money
      ? [
          "SELECT 'approval',event_slug,'money','Review financial approvals',max(requested_at),count(*) FROM approval_requests WHERE kind IN ('mass_refund','organizer_payout') AND status='pending' AND requested_by<>? GROUP BY event_slug",
          "SELECT 'refund',event_slug,'','Review orders requiring refunds',max(created_at),count(*) FROM orders WHERE status='requires_refund' GROUP BY event_slug",
        ]
      : []),
    ...(owner
      ? [
          "SELECT 'system',NULL,'','Review system alerts',max(created_at),count(*) FROM system_alerts WHERE status!='resolved'",
          "SELECT 'gate',event_slug,'','Scans waiting to sync',max(coalesce(last_sync_at,'')),sum(pending_offline_scans) FROM gate_devices WHERE pending_offline_scans>0 GROUP BY event_slug",
        ]
      : []),
    ...(hasPermission(session, "support.manage")
      ? [
          "SELECT 'support',event_slug,'','Respond to ticket enquiries',max(updated_at),count(*) FROM support_cases WHERE status IN ('waiting_support','open') GROUP BY event_slug",
        ]
      : []),
    ...(hasPermission(session, "rooms.moderate")
      ? [
          "SELECT 'room',event_slug,'','Review Room reports',max(created_at),count(*) FROM (SELECT event_slug,created_at FROM room_reports WHERE status='open' UNION ALL SELECT event_slug,created_at FROM room_flash_reports WHERE status='open') GROUP BY event_slug",
        ]
      : []),
  ];
  // D1 allows five terms per compound SELECT.
  const groups: string[] = [];
  for (let i = 0; i < queries.length; i += 4)
    groups.push("SELECT * FROM (" + queries.slice(i, i + 4).join(" UNION ALL ") + ")");
  const rows = await db
    .prepare(
      `SELECT q.*,e.title FROM (${groups.join(" UNION ALL ")}) q LEFT JOIN curated_event_records e ON e.slug=q.event
 WHERE n>0 AND (q.event IS NULL OR q.kind='task' OR (e.slug IS NOT NULL AND ${live} AND ${access.sql})) ORDER BY stamp DESC,kind,event,item`,
    )
    .bind(
      ...scope.args,
      ...(events ? [session.accountId] : []),
      ...(money ? [session.accountId] : []),
      ...access.args,
    )
    .all<{
      kind: string;
      event: string | null;
      item: string;
      stamp: string;
      title: string | null;
      label: string;
      n: number;
    }>();
  const reads = new Map(
    (
      await db
        .prepare("SELECT notice,version FROM staff_notice_reads WHERE account_id=?")
        .bind(session.accountId)
        .all<{ notice: string; version: string }>()
    ).results.map((r) => [r.notice, r.version]),
  );
  const notices: Notice[] = [];
  function add(
    kind: string,
    event: string | null,
    title: string | null,
    label: string,
    version: string,
    item = "",
  ) {
    const params = event ? "event=" + encodeURIComponent(event) : "";
    const ops = "/admin/operations?" + (params ? params + "&" : "") + "view=";
    const links: Record<string, string> = {
      gate: "/admin/today?view=staffing&" + params,
      incident: ops + "issues",
      system: ops + "issues",
      approval: ops + "approvals",
      readiness: ops + "readiness",
      room: "/admin/rooms?" + params,
      support: "/admin/support?" + params,
      submission: "/admin",
      refund: "/admin/orders?status=requires_refund&" + params,
      task: "/admin/today?view=tasks&task=" + encodeURIComponent(item),
    };
    const key = [kind, event, item].join(":");
    notices.push({
      key,
      kind,
      event,
      title,
      label,
      version,
      href: links[kind],
      seen: reads.get(key) === version,
    });
  }
  for (const r of rows.results)
    add(
      r.kind,
      r.event,
      r.title,
      r.kind === "task" ? r.label : r.label + " · " + r.n,
      r.stamp + ":" + r.n,
      r.item,
    );
  if (events)
    for (const e of calendar.results) {
      if (
        Date.parse(e.ends) >= Date.now() &&
        Date.parse(e.starts) < Date.now() + 7 * 86400000 &&
        e.checks &&
        e.passed !== undefined &&
        e.passed < e.checks
      )
        add("readiness", e.slug, e.title, "Finish event checks · " + (e.checks - e.passed), String(e.passed));
    }
  const order = [
    "gate",
    "incident",
    "system",
    "support",
    "room",
    "approval",
    "refund",
    "task",
    "readiness",
    "submission",
  ];
  notices.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return { events: calendar.results, notices };
}

export async function staffing(db: D1Database, event: string) {
  const [staff, devices] = await Promise.all([
    db
      .prepare(
        `SELECT s.id,s.display_name AS name,s.role,(SELECT MAX(last_seen_at) FROM staff_sessions WHERE account_id=s.id AND revoked_at IS NULL AND expires_at>?) AS seen
 FROM staff_event_assignments a JOIN staff_accounts s ON a.account_id=s.id
 WHERE a.event_slug=? AND s.status='active' ORDER BY s.role,s.display_name`,
      )
      .bind(new Date().toISOString(), event)
      .all<StaffMember>(),
    db
      .prepare(
        `SELECT g.id,g.account_id AS accountId,g.gate,s.display_name AS name,g.last_seen_at AS seen,g.pending_offline_scans AS pending,
 julianday(g.last_seen_at)>julianday('now','-2 minutes') AS active
 FROM gate_devices g LEFT JOIN staff_accounts s ON s.id=g.account_id WHERE g.event_slug=? ORDER BY g.last_seen_at DESC`,
      )
      .bind(event)
      .all<Device>(),
  ]);
  return { staff: staff.results, devices: devices.results };
}

export async function activity(db: D1Database, page: number, query: string) {
  const where = `FROM operational_audit_events a LEFT JOIN staff_accounts s ON a.actor_account_id=s.id
 LEFT JOIN staff_tasks t ON a.target_type='staff_task' AND t.id=a.target_id
 WHERE a.actor_role IS NOT NULL AND instr(lower(coalesce(s.display_name,'')||' '||coalesce(a.actor_email,'')||' '||replace(replace(a.action,'.',' '),'_',' ')||' '||coalesce(a.target_id,'')||' '||coalesce(t.title,'')),lower(?))>0`;
  const rows = await db
    .prepare(
      `SELECT a.id,coalesce(s.display_name,a.actor_email,a.actor_role) AS actor,a.action,t.id AS taskId,coalesce(t.title,replace(a.target_type,'_',' ') || coalesce(' · '||a.target_id,'')) AS target,a.outcome,a.created_at AS created
 ${where} ORDER BY a.created_at DESC,a.id DESC LIMIT 20 OFFSET ?`,
    )
    .bind(query, (page - 1) * 20)
    .all<Activity>();
  const total = await db
    .prepare("SELECT count(*) " + where)
    .bind(query)
    .first<number>("count(*)");
  return { activity: rows.results, total };
}

export async function search(db: D1Database, session: AdminSession, query: string, page: number) {
  const access = eventAccess(session);
  const parts = [
    `SELECT 'Event' AS kind,e.title AS label,e.venue||' · '||substr(e.starts_at,1,10) AS detail,e.slug AS ref,e.slug AS event
 FROM curated_event_records e WHERE ${live} AND ${access.sql} AND instr(lower(e.title||' '||e.slug||' '||e.venue),(SELECT term FROM lookup))>0`,
  ];
  if (hasPermission(session, "orders.manage")) {
    const orders = `FROM orders o JOIN curated_event_records e ON e.slug=o.event_slug WHERE e.removed_at IS NULL`;
    parts.push(
      `SELECT 'Order',o.reference,e.title||' · '||o.status,o.reference,e.slug ${orders} AND instr(lower(o.reference),(SELECT term FROM lookup))>0`,
      `SELECT 'Customer',coalesce(nullif(o.customer_name,''),o.customer_email),o.reference||' · '||e.title,o.reference,e.slug ${orders}
 AND instr(lower(coalesce(o.customer_name,'')||' '||o.customer_email||' '||coalesce(o.customer_phone,'')),(SELECT term FROM lookup))>0`,
      `SELECT 'Ticket',t.id,o.reference||' · '||e.title||' · '||t.status,o.reference,e.slug FROM tickets t JOIN orders o ON o.id=t.order_id JOIN curated_event_records e ON e.slug=t.event_slug
 WHERE e.removed_at IS NULL AND (instr(lower(t.id),(SELECT term FROM lookup))>0 OR instr(lower(o.reference),(SELECT term FROM lookup))>0)`,
    );
  }
  if (hasPermission(session, "support.manage"))
    parts.push(`SELECT 'Support',c.subject,p.display_name||' · '||e.title,c.id,e.slug FROM support_cases c JOIN attendee_profiles p ON p.id=c.attendee_id JOIN curated_event_records e ON e.slug=c.event_slug LEFT JOIN orders o ON o.id=c.order_id
 WHERE instr(lower(c.subject||' '||coalesce(p.display_name,'')||' '||p.normalized_email||' '||coalesce(o.reference,'')),(SELECT term FROM lookup))>0`);
  const sql = "WITH lookup(term) AS (SELECT lower(?)) " + parts.join(" UNION ALL ");
  const rows = await db
    .prepare(`SELECT *,count(*) OVER() AS total FROM (${sql}) ORDER BY kind,label,ref LIMIT 12 OFFSET ?`)
    .bind(query, ...access.args, (page - 1) * 12)
    .all<{ kind: string; label: string; detail: string; ref: string; event: string; total: number }>();
  const target = {
    owner: "/admin/events",
    curator: "/admin/events",
    finance: "/admin/orders",
    support: "/admin/support",
    moderator: "/admin/rooms",
    gate: "/scan",
    organizer: "",
  }[session.role];
  return {
    total: rows.results[0]?.total ?? 0,
    results: rows.results.map(({ kind, label, detail, ref, event }) => ({
      kind,
      label,
      detail,
      href:
        kind === "Event"
          ? target + "?event=" + encodeURIComponent(event)
          : kind === "Support"
            ? "/admin/support?case=" + encodeURIComponent(ref)
            : "/admin/orders?reference=" + encodeURIComponent(ref),
    })),
  };
}
