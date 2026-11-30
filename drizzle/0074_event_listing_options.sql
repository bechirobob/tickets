ALTER TABLE party_submissions ADD COLUMN announcement_only INTEGER NOT NULL DEFAULT 0 CHECK (announcement_only IN (0, 1));
--> statement-breakpoint
ALTER TABLE party_submissions ADD COLUMN open_ended INTEGER NOT NULL DEFAULT 0 CHECK (open_ended IN (0, 1));
--> statement-breakpoint
ALTER TABLE curated_event_records ADD COLUMN announcement_only INTEGER NOT NULL DEFAULT 0 CHECK (announcement_only IN (0, 1) AND (announcement_only = 0 OR schedule_status = 'end_pending'));
--> statement-breakpoint
ALTER TABLE curated_event_records ADD COLUMN open_ended INTEGER NOT NULL DEFAULT 0 CHECK (open_ended IN (0, 1));
--> statement-breakpoint
CREATE TRIGGER prevent_announcement_ticket_tier BEFORE INSERT ON event_ticket_tiers
WHEN EXISTS (SELECT 1 FROM curated_event_records WHERE slug = NEW.event_slug AND announcement_only = 1)
BEGIN SELECT RAISE(ABORT, 'Open ticket sales before creating inventory.'); END;
--> statement-breakpoint
CREATE TRIGGER prevent_announcement_order BEFORE INSERT ON orders
WHEN EXISTS (SELECT 1 FROM curated_event_records WHERE slug = NEW.event_slug AND announcement_only = 1)
BEGIN SELECT RAISE(ABORT, 'This event is an announcement only.'); END;
--> statement-breakpoint
CREATE TRIGGER prevent_announcement_registration BEFORE INSERT ON event_registrations
WHEN EXISTS (SELECT 1 FROM curated_event_records WHERE slug = NEW.event_slug AND announcement_only = 1)
BEGIN SELECT RAISE(ABORT, 'This event is an announcement only.'); END;
--> statement-breakpoint
CREATE TRIGGER prevent_announcement_guest BEFORE INSERT ON guest_entries
WHEN EXISTS (SELECT 1 FROM curated_event_records WHERE slug = NEW.event_slug AND announcement_only = 1)
BEGIN SELECT RAISE(ABORT, 'This event is an announcement only.'); END;
