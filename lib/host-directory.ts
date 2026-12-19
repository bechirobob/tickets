import { listedProfile, siteHostId, siteHostSlug } from "./site-host";
import { prepareAudit, type AdminSession } from "./admin-session";

export type DirectoryHost = {
  id: string;
  slug: string;
  name: string;
  brand: string | null;
  city: string;
  verified: number;
  deleted: number;
  listed: number;
  eventCount: number;
};
export type HostTarget = { event: string } | { submission: string };
export type HostSelection = { ids: string[]; revision: string | null };
export type HostDirectory = { hosts: DirectoryHost[]; selection: HostSelection | null };

export const previewHost = "host:becore-preview-desk";
export function validIds(ids: unknown): ids is string[] {
  return (
    Array.isArray(ids) &&
    ids.length <= 50 &&
    new Set(ids).size === ids.length &&
    ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 160 && id !== previewHost)
  );
}

export async function availableHosts(db: D1Database, ids: string[]) {
  if (!validIds(ids)) return false;
  const row = await db
    .prepare(
      "SELECT count(*) AS total FROM hosts WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))",
    )
    .bind(JSON.stringify(ids))
    .first<{ total: number }>();
  return row?.total === ids.length;
}

export async function hostTarget(db: D1Database, target: HostTarget) {
  let event: string;
  if ("submission" in target) {
    const row = await db
      .prepare(
        "SELECT event_slug AS event,host_ids AS ids FROM party_submissions WHERE id=? AND status NOT IN ('rejected','archived')",
      )
      .bind(target.submission)
      .first<{ event: string | null; ids: string | null }>();
    if (!row) return null;
    if (!row.event)
      return {
        submission: target.submission,
        ids: JSON.parse(row.ids ?? "[]") as string[],
        revision: row.ids,
      };
    event = row.event;
  } else event = target.event;
  const row = await db
    .prepare(
      `SELECT host_revision AS revision,
    (SELECT json_group_array(host_id) FROM (SELECT host_id FROM event_hosts WHERE event_slug=e.slug AND host_id<>? ORDER BY is_primary DESC,created_at,host_id)) AS ids
    FROM curated_event_records e WHERE slug=? AND removed_at IS NULL AND archived_at IS NULL`,
    )
    .bind(previewHost, event)
    .first<{ revision: string | null; ids: string }>();
  return row ? { event, ids: JSON.parse(row.ids) as string[], revision: row.revision } : null;
}

export async function directoryHosts(db: D1Database) {
  return (
    await db
      .prepare(
        `SELECT h.id,h.slug,h.name,h.brand_name AS brand,h.city,h.verification_status='verified' AS verified,
 ((h.id=? AND h.slug=? AND h.verification_status='verified') OR ${listedProfile}) AS listed,
 h.deleted_at IS NOT NULL AS deleted, (SELECT count(*) FROM event_hosts WHERE host_id=h.id) AS eventCount
 FROM hosts h WHERE h.id<>? ORDER BY h.name COLLATE NOCASE,h.slug`,
      )
      .bind(siteHostId, siteHostSlug, previewHost)
      .all<DirectoryHost>()
  ).results;
}

export async function setHosts(
  db: D1Database,
  session: AdminSession,
  target: HostTarget,
  revision: unknown,
  ids: string[],
) {
  const current = await hostTarget(db, target);
  if (!current || current.revision !== revision || !validIds(ids)) return false;
  const json = JSON.stringify(ids),
    now = new Date().toISOString();
  const available = `(SELECT count(*) FROM hosts WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?)))=?`;
  const audit = prepareAudit(db, {
    session,
    action: "hosts.set",
    targetType: current.event ? "event" : "submission",
    targetId: current.event ?? current.submission,
    outcome: "success",
    detail: json,
    onlyAfterChange: true,
  });
  if (!current.event) {
    const [update] = await db.batch([
      db
        .prepare(
          `UPDATE party_submissions SET host_ids=?,updated_at=? WHERE id=? AND event_slug IS NULL AND host_ids IS ? AND status NOT IN ('rejected','archived') AND ${available}`,
        )
        .bind(json, now, current.submission, revision, json, ids.length),
      audit,
    ]);
    return update.meta.changes === 1;
  }
  // A single batch claims this version. A stale editor cannot remove another owner's links.
  const event = current.event,
    next = crypto.randomUUID();
  const claimed = "EXISTS(SELECT 1 FROM curated_event_records WHERE slug=? AND host_revision=?)";
  const [update] = await db.batch([
    db
      .prepare(
        `UPDATE curated_event_records SET host_revision=?,updated_at=? WHERE slug=? AND host_revision IS ? AND archived_at IS NULL AND removed_at IS NULL AND ${available}`,
      )
      .bind(next, now, event, revision, json, ids.length),
    audit,
    db
      .prepare(
        `DELETE FROM event_hosts WHERE event_slug=? AND host_id NOT IN (SELECT value FROM json_each(?)) AND ${claimed}`,
      )
      .bind(event, json, event, next),
    db
      .prepare(
        `INSERT INTO event_hosts(event_slug,host_id,role,is_primary,created_at)
     SELECT ?,value,'Host',key=0,? FROM json_each(?) WHERE ${claimed}
     ON CONFLICT(event_slug,host_id) DO UPDATE SET is_primary=excluded.is_primary`,
      )
      .bind(event, now, json, event, next),
  ]);
  return update.meta.changes === 1;
}
