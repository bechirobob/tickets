-- Owner-attested display identity only. No invitations, permissions or backfill.
CREATE TABLE room_host_links (
  id TEXT PRIMARY KEY NOT NULL,
  account_id TEXT NOT NULL,
  host_id TEXT NOT NULL,
  attendee_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_by TEXT,
  revoked_at TEXT,
  CHECK ((revoked_at IS NULL) = (revoked_by IS NULL))
);
CREATE UNIQUE INDEX room_host_current_account ON room_host_links(account_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX room_host_current_profile ON room_host_links(host_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX room_host_current_attendee ON room_host_links(attendee_id) WHERE revoked_at IS NULL;
