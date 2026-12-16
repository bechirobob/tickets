-- A refund of an uncredited capture is not an order refund or a payment credit.
CREATE TABLE installment_review_refunds (
  id TEXT PRIMARY KEY NOT NULL,
  charge_id TEXT NOT NULL REFERENCES installment_charges(id),
  case_reference TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CONSTRAINT installment_review_refund_amount_check CHECK(typeof(amount_minor)='integer' AND amount_minor>0),
  evidence_at TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX installment_review_refund_charge ON installment_review_refunds(charge_id);
CREATE UNIQUE INDEX installment_review_refund_reference ON installment_review_refunds(case_reference COLLATE NOCASE);

-- A late verification/replay must not turn a refunded capture into a credit,
-- including if an older application build is running after rollback.
CREATE TRIGGER installment_review_refund_hold
BEFORE UPDATE OF state ON installment_charges
WHEN NEW.state<>'review' AND EXISTS (SELECT 1 FROM installment_review_refunds r WHERE r.charge_id=OLD.id)
BEGIN
  SELECT RAISE(ABORT, 'Refund evidence is recorded for this charge; keep it in review.');
END;

-- Prevent the same SeevPlus refund reference from being re-recorded as an order
-- refund (which could block entitlement or release inventory for a separate credit).
CREATE TRIGGER installment_review_refund_order_duplicate BEFORE INSERT ON provider_operation_records
BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM installment_review_refunds r WHERE r.id=NEW.id)
    THEN RAISE(ABORT, 'This submission already belongs to a charge refund.') END;
  SELECT CASE WHEN NEW.provider='seevplus' AND NEW.kind='refund' AND EXISTS (
    SELECT 1 FROM installment_review_refunds r WHERE r.case_reference=trim(NEW.case_reference) COLLATE NOCASE)
    THEN RAISE(ABORT, 'This provider case reference already belongs to a charge refund.') END;
END;
