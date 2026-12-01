-- Per-event opt-in; applying this migration never changes an event's checkout.
CREATE TABLE event_table_payment_settings (
 event_slug TEXT PRIMARY KEY NOT NULL REFERENCES curated_event_records(slug),
 momo_provider TEXT NOT NULL CHECK(momo_provider IN ('paystack','seevplus')),
 deposit_tier_ids_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(deposit_tier_ids_json) AND json_type(deposit_tier_ids_json)='array'),
 balance_due_at TEXT,
 revision TEXT NOT NULL,
 updated_at TEXT NOT NULL
);
