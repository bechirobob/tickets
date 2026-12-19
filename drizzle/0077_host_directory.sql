-- Retain host identity, followers and event history when a profile is withdrawn.
ALTER TABLE hosts ADD COLUMN deleted_at TEXT;
--> statement-breakpoint
-- NULL keeps the existing organiser-name fallback for submissions without a choice.
ALTER TABLE party_submissions ADD COLUMN host_ids TEXT;
--> statement-breakpoint
-- Once edited directly, publication must never rebuild an event's host list.
ALTER TABLE curated_event_records ADD COLUMN host_revision TEXT;
--> statement-breakpoint
-- Keep pre-existing internal profiles out of the public directory by default.
ALTER TABLE hosts ADD COLUMN directory_listed INTEGER NOT NULL DEFAULT 0;
