-- Opening allocation is explicit; existing ordinary RSVP events remain unchanged.
ALTER TABLE event_registration_settings ADD COLUMN free_then_paid_limit INTEGER NOT NULL DEFAULT 0 CHECK (free_then_paid_limit BETWEEN 0 AND 50000);
UPDATE event_registration_settings SET free_then_paid_limit=50 WHERE event_slug='shuko-clubhouse-2000s-night';
