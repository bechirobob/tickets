import { intact, type HostOption, type HostRange } from './room-mentions';

export type MentionTarget = HostOption & { attendeeId: string; binding: string };
type Row = { attendeeId: string; name: string; slug: string; binding: string };

// Display-only legacy exceptions are not notification authority. Only a current
// explicit link or completed onboarding may receive a directed Room alert.
export const eligibleHostSql = `
    WITH candidates AS (
      SELECT DISTINCT p.id attendeeId, h.name, h.slug,
        json_array(s.id,h.id,p.id,app.id,l.id,h.name,h.slug) binding
      FROM event_hosts e
      JOIN hosts h ON h.id=e.host_id AND h.verification_status='verified' AND h.deleted_at IS NULL
      JOIN staff_event_assignments a ON a.event_slug=e.event_slug
      JOIN staff_accounts s ON s.id=a.account_id AND s.role='organizer' AND s.status='active'
      JOIN attendee_profiles p ON p.normalized_email=s.normalized_email AND p.status='active'
      JOIN ticket_assignments ta ON ta.attendee_id=p.id AND ta.status='active'
      JOIN tickets t ON t.id=ta.ticket_id AND t.event_slug=e.event_slug AND t.status IN ('issued','checked_in')
      JOIN orders o ON o.id=t.order_id AND o.status='paid'
      LEFT JOIN room_host_links l ON l.account_id=s.id AND l.host_id=h.id AND l.attendee_id=p.id AND l.revoked_at IS NULL
      LEFT JOIN host_applications app ON app.account_id=s.id AND app.host_id=h.id AND app.status='approved'
        AND app.email=s.normalized_email AND app.email_verified_at IS NOT NULL AND app.access_pending=0
      WHERE e.event_slug=? AND s.must_change_password=0 AND (s.locked_until IS NULL OR s.locked_until<=?)
        AND p.email_verified_at IS NOT NULL AND trim(h.name)<>'' AND p.id<>?
        AND (o.payment_provider<>'rsvp' OR EXISTS (SELECT 1 FROM event_registrations r JOIN event_registration_settings rs
          ON rs.event_slug=r.event_slug WHERE r.order_id=o.id AND r.event_slug=e.event_slug AND r.status='confirmed' AND rs.room_access=1))
        AND NOT EXISTS (SELECT 1 FROM curated_event_records c WHERE c.slug=e.event_slug AND
          (c.removed_at IS NOT NULL OR c.event_state IN ('cancelled','postponed')))
        AND NOT EXISTS (SELECT 1 FROM room_suspensions r WHERE r.event_slug=e.event_slug AND r.attendee_id=p.id AND r.restored_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM room_blocks b WHERE b.event_slug=e.event_slug AND
          ((b.blocker_attendee_id=p.id AND b.blocked_attendee_id=?) OR (b.blocker_attendee_id=? AND b.blocked_attendee_id=p.id)))
        AND ((app.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM host_applications x WHERE x.status='approved'
          AND x.id<>app.id AND (x.account_id=s.id OR x.host_id=h.id))
          AND NOT EXISTS (SELECT 1 FROM room_host_links x WHERE x.revoked_at IS NULL AND
            (x.account_id=s.id OR x.host_id=h.id OR x.attendee_id=p.id)))
          OR (l.id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM host_applications x
            WHERE x.account_id=s.id OR x.host_id=h.id OR (x.email=s.normalized_email AND x.status='approved'))))
    )
    SELECT * FROM candidates WHERE attendeeId IN (SELECT attendeeId FROM candidates GROUP BY attendeeId HAVING count(*)=1)
      AND slug IN (SELECT slug FROM candidates GROUP BY slug HAVING count(*)=1)
    ORDER BY name,slug LIMIT 32
`;

export function hostBindings(event: string, sender: string) {
  return [event,new Date().toISOString(),sender,sender,sender];
}

export function eligibleHosts(db: D1Database, event: string, sender: string) {
  return db.prepare(eligibleHostSql).bind(...hostBindings(event,sender)).all<Row>();
}

export async function opaqueId(parts: string[]) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2,'0')).join('');
}

export async function mentionTargets(db: D1Database, event: string, sender: string, session: string) {
  const {results} = await eligibleHosts(db,event,sender);
  return Promise.all(results.filter(r => /^[a-z0-9][a-z0-9-]{0,99}$/.test(r.slug)).map(async r => ({
    ...r, key: await opaqueId(['host',session,event,r.binding])
  })));
}

export function resolveMentions(content: string, input: unknown, hosts: MentionTarget[]) {
  const ranges: HostRange[] = [];
  const recipients = new Set<MentionTarget>();
  if (Array.isArray(input) && input.length <= 8) {
    for (const item of input) {
      const host = hosts.find(h => h.key === item?.key);
      if (!host || !intact(content,{start:item.start,slug:host.slug}) || ranges.some(r=>r.start===item.start)) continue;
      ranges.push({start:item.start,slug:host.slug});
      recipients.add(host);
    }
  }
  return { ranges:ranges.sort((a,b)=>a.start-b.start), recipients:[...recipients] };
}
