-- Mark existing unambiguous table packages and preserve other room badges.
ALTER TABLE event_ticket_tiers ADD COLUMN is_table INTEGER NOT NULL DEFAULT 0
  CONSTRAINT event_ticket_tiers_is_table CHECK (is_table IN (0,1));
--> statement-breakpoint
UPDATE event_ticket_tiers
SET is_table = 1, room_badge = 'VIP'
WHERE lower(trim(code)) = 'table'
   OR lower(trim(name)) = 'table'
   OR (lower(trim(code)) GLOB 'table-for-[1-9]*' AND substr(trim(code),11) NOT GLOB '*[^0-9]*')
   OR (lower(trim(name)) GLOB 'table for [1-9]*' AND substr(trim(name),11) NOT GLOB '*[^0-9]*');
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS event_ticket_tiers_table_badge_insert
AFTER INSERT ON event_ticket_tiers
WHEN (NEW.is_table = 0 OR NEW.room_badge IS NOT 'VIP')
  AND (NEW.is_table = 1
    OR lower(trim(NEW.code)) = 'table'
    OR lower(trim(NEW.name)) = 'table'
    OR (lower(trim(NEW.code)) GLOB 'table-for-[1-9]*' AND substr(trim(NEW.code),11) NOT GLOB '*[^0-9]*')
    OR (lower(trim(NEW.name)) GLOB 'table for [1-9]*' AND substr(trim(NEW.name),11) NOT GLOB '*[^0-9]*'))
BEGIN
  UPDATE event_ticket_tiers SET is_table = 1, room_badge = 'VIP' WHERE id = NEW.id;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS event_ticket_tiers_table_badge_update
AFTER UPDATE OF code, name, is_table, room_badge ON event_ticket_tiers
WHEN (NEW.is_table = 0 OR NEW.room_badge IS NOT 'VIP')
  AND (NEW.is_table = 1
    OR lower(trim(NEW.code)) = 'table'
    OR lower(trim(NEW.name)) = 'table'
    OR (lower(trim(NEW.code)) GLOB 'table-for-[1-9]*' AND substr(trim(NEW.code),11) NOT GLOB '*[^0-9]*')
    OR (lower(trim(NEW.name)) GLOB 'table for [1-9]*' AND substr(trim(NEW.name),11) NOT GLOB '*[^0-9]*'))
BEGIN
  UPDATE event_ticket_tiers SET is_table = 1, room_badge = 'VIP' WHERE id = NEW.id;
END;
