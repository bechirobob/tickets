-- Only authenticated Seev completion timing, not the webhook body or payment amount.
-- The provider reference is immutable on the parent charge once bound.
CREATE TABLE seev_table_completion_proofs (
  charge_id TEXT PRIMARY KEY NOT NULL REFERENCES installment_charges(id),
  provider_reference TEXT NOT NULL,
  completed_at_ms INTEGER NOT NULL,
  conflicted INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT seev_table_completion_ms CHECK(typeof(completed_at_ms)='integer' AND completed_at_ms>=0),
  CONSTRAINT seev_table_completion_conflict CHECK(conflicted IN (0,1))
);
