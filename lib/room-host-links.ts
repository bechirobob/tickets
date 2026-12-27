import { prepareAudit, type AdminSession } from "./admin-session";

// Reuse the original compatibility pair. Do not let a conflicting owner
// selection displace either side until the legacy exception is retired.
export const legacyRoomPair = {
  account: "13d44109-d524-4c3f-8a24-e4b3224a3b12",
  host: "host:kofi-bills",
} as const;

export type RoomHostPair = {
  accountId: string; hostId: string; attendeeId: string;
  account: string; email: string; host: string; slug: string;
};
export type CurrentRoomHost = RoomHostPair & { linkId: string; createdAt: string };
export type RoomHostChoices = { available: RoomHostPair[]; current: CurrentRoomHost[] };

const eligible = `
  FROM staff_accounts s
  JOIN attendee_profiles p ON p.normalized_email=s.normalized_email
  JOIN staff_event_assignments a ON a.account_id=s.id
  JOIN event_hosts e ON e.event_slug=a.event_slug
  JOIN hosts h ON h.id=e.host_id
  WHERE s.role='organizer' AND s.status='active' AND s.must_change_password=0
    AND (s.locked_until IS NULL OR s.locked_until<=?)
    AND p.status='active' AND p.email_verified_at IS NOT NULL
    AND h.deleted_at IS NULL AND h.verification_status='verified' AND trim(h.name)<>''
    AND (s.id=?)=(h.id=?)
    AND NOT EXISTS (SELECT 1 FROM host_applications app
      WHERE app.account_id=s.id OR app.host_id=h.id OR
        (app.email=s.normalized_email AND app.status='approved'))
    AND NOT EXISTS (SELECT 1 FROM room_host_links l WHERE l.revoked_at IS NULL
      AND (l.account_id=s.id OR l.host_id=h.id OR l.attendee_id=p.id))`;

export async function roomHostChoices(db:D1Database):Promise<RoomHostChoices> {
  const [available,current] = await Promise.all([
    db.prepare(`SELECT DISTINCT s.id accountId, p.id attendeeId, h.id hostId,
      s.display_name account,s.normalized_email email,h.name host,h.slug slug
      ${eligible} ORDER BY host,email`)
      .bind(new Date().toISOString(),legacyRoomPair.account,legacyRoomPair.host).all<RoomHostPair>(),
    // Keep disabled and deleted identities revocable.
    db.prepare(`SELECT l.id linkId,l.created_at createdAt,l.account_id accountId,
      l.attendee_id attendeeId,l.host_id hostId,coalesce(s.display_name,l.account_id) account,
      coalesce(s.normalized_email,'') email,coalesce(h.name,l.host_id) host,coalesce(h.slug,'') slug
      FROM room_host_links l LEFT JOIN staff_accounts s ON s.id=l.account_id
      LEFT JOIN hosts h ON h.id=l.host_id WHERE l.revoked_at IS NULL ORDER BY l.created_at DESC`).all<CurrentRoomHost>(),
  ]);
  return {available:available.results,current:current.results};
}

// Revalidate the exact owner session and selected identity inside the same
// write as the decision. A stale revoke cannot affect a replacement link.
const authorized = `EXISTS (SELECT 1 FROM staff_accounts owner JOIN staff_sessions sess ON sess.account_id=owner.id
  WHERE owner.id=? AND owner.role='owner' AND owner.status='active' AND owner.must_change_password=0
  AND (owner.locked_until IS NULL OR owner.locked_until<=?) AND sess.id=? AND sess.revoked_at IS NULL AND sess.expires_at>?)`;

export async function changeRoomHost(db:D1Database, session:AdminSession, action:"link"|"revoke",
  pair:RoomHostPair, linkId?:string) {
  if(session.role!=="owner" || session.mustChangePassword || (action==="revoke" && !linkId)) return false;
  const id=action==="link"?crypto.randomUUID():linkId!;
  const now=new Date().toISOString();
  const owner=[session.accountId,now,session.sessionId,now];
  const change=action==="link"
    ? db.prepare(`INSERT INTO room_host_links(id,account_id,host_id,attendee_id,created_by,created_at)
        SELECT DISTINCT ?,s.id,h.id,p.id,?,? ${eligible}
        AND s.id=? AND h.id=? AND p.id=? AND s.normalized_email=? AND s.display_name=?
        AND h.slug=? AND h.name=? AND ${authorized}`)
        .bind(id,session.accountId,now,now,legacyRoomPair.account,legacyRoomPair.host,
          pair.accountId,pair.hostId,pair.attendeeId,pair.email,pair.account,pair.slug,pair.host,...owner)
    : db.prepare(`UPDATE room_host_links SET revoked_by=?,revoked_at=?
        WHERE id=? AND account_id=? AND host_id=? AND attendee_id=? AND revoked_at IS NULL AND ${authorized}`)
        .bind(session.accountId,now,id,pair.accountId,pair.hostId,pair.attendeeId,...owner);
  const [result]=await db.batch([change,prepareAudit(db,{
    session,action:"room_host."+action,targetType:"room_host_link",targetId:id,outcome:"success",
    detail:JSON.stringify({accountId:pair.accountId,hostId:pair.hostId}),onlyAfterChange:true,
  })]);
  return result.meta.changes===1;
}
