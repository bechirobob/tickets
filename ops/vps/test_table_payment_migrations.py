"""Disposable SQLite tests runnable from the separately staged ops/vps tree."""
from contextlib import closing
import hashlib
from pathlib import Path
import sqlite3
import tempfile
import unittest

import test_code_release as existing

release = existing.release
PROOFS = "drizzle/0074_seev_table_completion_proofs.sql"
REFUNDS = "drizzle/0075_installment_review_refunds.sql"
# Exact candidate SQL blobs, embedded so the staged operator suite works
# without the candidate checkout or its Git history.
SQL = {
    PROOFS: b"""-- Only authenticated Seev completion timing, not the webhook body or payment amount.
-- The provider reference is immutable on the parent charge once bound.
CREATE TABLE seev_table_completion_proofs (
  charge_id TEXT PRIMARY KEY NOT NULL REFERENCES installment_charges(id),
  provider_reference TEXT NOT NULL,
  completed_at_ms INTEGER NOT NULL,
  conflicted INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT seev_table_completion_ms CHECK(typeof(completed_at_ms)='integer' AND completed_at_ms>=0),
  CONSTRAINT seev_table_completion_conflict CHECK(conflicted IN (0,1))
);
""",
    REFUNDS: b"""-- A refund of an uncredited capture is not an order refund or a payment credit.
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
""",
}
INVENTORY = {
    PROOFS: [("table", "seev_table_completion_proofs", "seev_table_completion_proofs")],
    REFUNDS: [
        ("index", "installment_review_refund_charge", "installment_review_refunds"),
        ("index", "installment_review_refund_reference", "installment_review_refunds"),
        ("table", "installment_review_refunds", "installment_review_refunds"),
        ("trigger", "installment_review_refund_hold", "installment_charges"),
        ("trigger", "installment_review_refund_order_duplicate", "provider_operation_records"),
    ],
}
# Exact 0058 from the live parent; 0072 and 0073 use the existing exact fixtures.
OLD_PROVIDER_SQL = """CREATE TABLE `provider_operation_records` (
  `id` text PRIMARY KEY NOT NULL,
  `order_id` text NOT NULL REFERENCES `orders`(`id`),
  `provider` text NOT NULL CHECK (`provider` IN ('paystack', 'seevplus')),
  `kind` text NOT NULL CHECK (`kind` IN ('refund', 'settlement')),
  `status` text NOT NULL CHECK (`status` IN ('pending', 'completed', 'closed_unpaid')),
  `version` integer NOT NULL CHECK (`version` > 0),
  `case_reference` text NOT NULL,
  `amount_minor` integer,
  `currency` text NOT NULL,
  `evidence_at` text,
  `recorded_by` text NOT NULL,
  `recorded_at` text NOT NULL,
  CHECK ((`kind` = 'refund' AND `amount_minor` IS NOT NULL AND `amount_minor` > 0) OR (`kind` = 'settlement' AND `amount_minor` IS NULL)),
  CHECK ((`status` = 'completed' AND `evidence_at` IS NOT NULL) OR (`status` IN ('pending','closed_unpaid') AND `evidence_at` IS NULL)),
  CHECK (`status` <> 'closed_unpaid' OR `kind` = 'refund')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `provider_operation_version_unique` ON `provider_operation_records` (`order_id`, `kind`, `version`);
--> statement-breakpoint
CREATE INDEX `provider_operation_order_idx` ON `provider_operation_records` (`order_id`, `kind`, `recorded_at`);
--> statement-breakpoint
-- Old application binaries also reserve a refund before contacting Paystack.
-- Preserve this invariant on rollback while allowing failed-preflight audit rows.
CREATE TRIGGER provider_refund_reservation_guard
BEFORE INSERT ON payment_refunds
WHEN NEW.status IN ('pending','processing') AND EXISTS (
  SELECT 1 FROM provider_operation_records r
  WHERE r.order_id=NEW.order_id AND r.kind='refund' AND (
    r.status='completed' OR (r.status='pending' AND NOT EXISTS (
      SELECT 1 FROM provider_operation_records n
      WHERE n.order_id=r.order_id AND n.kind=r.kind AND n.version>r.version
    ))
  )
)
BEGIN
  SELECT RAISE(ABORT, 'An external refund case requires provider review before another refund.');
END;
"""
# Statements used by the live parent's installment ledger and provider-case writer.
OLD_BALANCE = """SELECT p.total_minor AS totalMinor,p.step_minor AS stepMinor,
    p.buyer_email AS buyerEmail,p.environment,p.currency,
    COALESCE(SUM(CASE WHEN c.state='confirmed' THEN c.amount_minor ELSE 0 END),0) AS collectedMinor
    FROM installment_plans p LEFT JOIN installment_charges c ON c.order_id=p.order_id
    WHERE p.order_id=? GROUP BY p.order_id"""
OLD_CREDIT = """UPDATE installment_charges SET state='confirmed',provider_transaction_id=?,confirmed_at=COALESCE(confirmed_at,?)
    WHERE id=? AND state IN ('pending','review','confirmed')"""
OLD_PROVIDER_INSERT = """INSERT INTO provider_operation_records
        (id,order_id,provider,kind,status,version,case_reference,amount_minor,currency,evidence_at,recorded_by,recorded_at)
        SELECT ?,id,payment_provider,?,?,?,?,?,currency,?,?,? FROM orders
        WHERE id=? AND payment_provider=? AND payment_verified_at IS NOT NULL
          AND (?=(SELECT COALESCE(MAX(version),0) FROM provider_operation_records WHERE order_id=orders.id AND kind=?))
          AND (?<>'refund' OR (
            ?<=CASE WHEN EXISTS(SELECT 1 FROM installment_plans p WHERE p.order_id=orders.id) THEN COALESCE((SELECT SUM(c.amount_minor) FROM installment_charges c WHERE c.order_id=orders.id AND c.state='confirmed'),0) ELSE total_amount_minor END-refunded_amount_minor
            AND NOT EXISTS (SELECT 1 FROM payment_refunds WHERE order_id=orders.id AND status IN ('pending','processing'))))"""
NOW = "2026-12-01T10:00:00.000Z"


class TablePaymentMigrationTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.db = self.root / "tickets.sqlite"
        self.db.touch(mode=0o600)
        with closing(self.connect()) as connection:
            connection.executescript("""
                CREATE TABLE orders (id TEXT PRIMARY KEY, customer_email TEXT, total_amount_minor INTEGER,
                    currency TEXT, payment_provider TEXT, payment_environment TEXT, status TEXT,
                    payment_verified_at TEXT, refunded_amount_minor INTEGER NOT NULL DEFAULT 0);
                CREATE TABLE curated_event_records (slug TEXT PRIMARY KEY);
                CREATE TABLE payment_refunds (order_id TEXT REFERENCES orders(id), status TEXT);
                INSERT INTO curated_event_records VALUES ('keep-event');
            """)
            self.assertEqual(hashlib.sha256(OLD_PROVIDER_SQL.encode()).hexdigest(),
                             release.REVIEWED_MIGRATIONS["drizzle/0058_provider_operations_tracking.sql"]["sha256"])
            connection.executescript(OLD_PROVIDER_SQL)
            for old_sql in existing.InstallmentMigrationTests.raw.values():
                connection.executescript(old_sql.decode())
            for name in ("held", "ordinary", "legacy-credit"):
                connection.execute("INSERT INTO orders VALUES (?, 'fixture@example.invalid', 500, 'GHS', "
                                   "'seevplus', 'production', 'payment_pending', NULL, 0)", (name,))
                connection.execute("INSERT INTO installment_plans VALUES (?, 'fixture@example.invalid', 'seevplus', "
                                   "'production', '{}', 'GHS', 500, 100, ?)", (name, NOW))
                connection.execute("INSERT INTO installment_charges VALUES (?, ?, ?, 'request', 100, ?, "
                                   "NULL, 'pending', ?, NULL)", (name, name, name, "payment-" + name, NOW))
            connection.execute("UPDATE installment_charges SET state='review' WHERE id='held'")
            connection.execute("INSERT INTO orders VALUES ('order-case', 'fixture@example.invalid', 500, 'GHS', "
                               "'seevplus', 'production', 'paid', ?, 0)", (NOW,))
            # Positive controls: these same old statements find and modify valid rows on the old schema.
            self.assertEqual(connection.execute(OLD_CREDIT, ("txn-existing", NOW, "legacy-credit")).rowcount, 1)
            self.assertEqual(self.provider_insert(connection, "existing-case", "prior-case", previous=0).rowcount, 1)
            connection.commit()

    def connect(self):
        connection = sqlite3.connect(self.db)
        connection.execute("PRAGMA foreign_keys=ON")
        return connection

    def provider_insert(self, connection, identifier, reference, previous=1):
        return connection.execute(OLD_PROVIDER_INSERT,
                                  (identifier, "refund", "completed", previous + 1, reference, 100,
                                   NOW, "fixture", NOW, "order-case", "seevplus", previous, "refund", "refund", 100))

    def migrations(self):
        plan = release.migration_plan([REFUNDS, "drizzle/0099_unreviewed.sql", PROOFS])
        self.assertEqual([item["path"] for item in plan], [PROOFS, REFUNDS])
        return [(item, SQL[item["path"]]) for item in plan]

    def migrate(self, label="upgrade"):
        return release.migrate_database(self.db, self.root / label, self.migrations())

    def snapshot(self, connection):
        schema = release.schema_rows(connection)
        return schema, {name: connection.execute(f'SELECT * FROM "{name}" ORDER BY rowid').fetchall()
                        for kind, name, _, _ in schema if kind == "table"}

    def test_exact_plan_inventory_and_byte_tamper(self):
        for specification, raw in self.migrations():
            path = specification["path"]
            with self.subTest(path=path):
                statements, rows = release.reviewed_migration(raw, specification)
                self.assertEqual(len(statements), len(INVENTORY[path]))
                self.assertEqual([row[:3] for row in rows], INVENTORY[path])
                self.assertNotIn(path, release.REVIEWED_MIGRATIONS)  # Not an existing-source admission grant.
                for changed in (raw + b"\n", raw.replace(b"CREATE TABLE", b"CREATE TEMP TABLE", 1)):
                    with self.assertRaisesRegex(release.ReleaseError, "exact reviewed bytes"):
                        release.reviewed_migration(changed, specification)
                with self.assertRaisesRegex(release.ReleaseError, "exact reviewed bytes"):
                    release.reviewed_migration(raw, dict(specification, schemaSha256="0" * 64))
                self.assertEqual(release.migration_plan([path]), [specification])

    def test_refund_triggers_cannot_use_generic_parser_or_forged_byte_pins(self):
        specification, raw = self.migrations()[1]
        changed = raw.replace(b"BEFORE UPDATE OF state", b"BEFORE UPDATE OF confirmed_at")
        self.assertNotEqual(changed, raw)
        forged = dict(specification, sha256=hashlib.sha256(changed).hexdigest(),
                      blob=hashlib.sha1(b"blob " + str(len(changed)).encode() + b"\0" + changed).hexdigest())
        with self.assertRaisesRegex(release.ReleaseError, "exact reviewed bytes"):
            release.reviewed_migration(changed, forged)
        for triggers, message in ((specification["triggers"], "Only the reviewed refund rollback guard"),
                                  ({}, "Only reviewed additive schema creation")):
            with self.subTest(triggers=triggers), self.assertRaisesRegex(release.ReleaseError, message):
                release.reviewed_migration(changed, dict(forged, path="drizzle/0099_forged.sql", triggers=triggers))

    def test_upgrade_preserves_existing_schema_rows_and_backup_then_replays_exactly(self):
        with closing(self.connect()) as connection:
            before_schema, before_rows = self.snapshot(connection)
        result = self.migrate()
        self.assertTrue(result["created"])
        self.assertTrue(result["tablesPreservedOnRollback"])
        backup = self.root / "upgrade" / "before.sqlite"
        self.assertEqual(backup.stat().st_mode & 0o777, 0o600)
        self.assertEqual(hashlib.sha256(backup.read_bytes()).hexdigest(), result["backupSha256"])
        with closing(sqlite3.connect(backup.as_uri() + "?mode=ro", uri=True)) as connection:
            self.assertEqual(self.snapshot(connection), (before_schema, before_rows))
        with closing(self.connect()) as connection:
            after_schema, after_rows = self.snapshot(connection)
            self.assertEqual([row for row in after_schema if row in before_schema], before_schema)
            self.assertEqual([row[:3] for row in after_schema if row not in before_schema],
                             sorted(INVENTORY[PROOFS] + INVENTORY[REFUNDS]))
            self.assertEqual(after_rows, before_rows | {"seev_table_completion_proofs": [], "installment_review_refunds": []})
            self.assertEqual(connection.execute("PRAGMA foreign_key_check").fetchall(), [])
            connection.execute("INSERT INTO seev_table_completion_proofs VALUES ('held', 'payment-held', 12, 0)")
            connection.execute("INSERT INTO installment_review_refunds VALUES ('review-refund', 'held', 'case-001', 100, ?, ?)", (NOW, NOW))
            connection.commit()
            populated = self.snapshot(connection)
        replay = self.migrate("replay")
        self.assertFalse(replay["created"])
        self.assertEqual(replay["schemaSha256"], result["schemaSha256"])
        with closing(self.connect()) as connection:
            self.assertEqual(self.snapshot(connection), populated)

    def test_partial_or_tampered_schema_is_rejected_without_writes(self):
        self.migrate()
        for label, change in (
            ("missing", "DROP INDEX installment_review_refund_charge;"),
            ("altered", "DROP TRIGGER installment_review_refund_hold; CREATE TRIGGER installment_review_refund_hold "
                        "BEFORE UPDATE OF state ON installment_charges BEGIN SELECT 1; END;"),
        ):
            with self.subTest(label=label), closing(self.connect()) as connection:
                original = {row[1]: row[3] for row in release.schema_rows(connection)}
                connection.executescript(change)
                before = self.snapshot(connection)
                with self.assertRaisesRegex(release.ReleaseError, "Existing additive schema is partial or differs"):
                    self.migrate(label)
                self.assertEqual(self.snapshot(connection), before)
                if label == "missing":
                    connection.execute(original["installment_review_refund_charge"])

    def test_changed_prerequisite_rejects_before_any_additive_ddl(self):
        with closing(self.connect()) as connection:
            connection.execute("ALTER TABLE provider_operation_records ADD COLUMN changed TEXT")
            before = self.snapshot(connection)
            with self.assertRaisesRegex(release.ReleaseError, "Table payment migration prerequisite.*provider_operation_records"):
                self.migrate()
            self.assertEqual(self.snapshot(connection), before)

    def test_installed_tables_enforce_evidence_constraints(self):
        self.migrate()
        with closing(self.connect()) as connection:
            connection.execute("INSERT INTO seev_table_completion_proofs "
                               "(charge_id, provider_reference, completed_at_ms) VALUES ('held', 'payment-held', 12)")
            self.assertEqual(connection.execute("SELECT conflicted FROM seev_table_completion_proofs").fetchall(), [(0,)])
            proof_insert = "INSERT INTO seev_table_completion_proofs VALUES (?, 'payment-ordinary', ?, ?)"
            for attempt, error in (
                (("ordinary", -1, 0), "seev_table_completion_ms"),
                (("ordinary", 1.5, 0), "seev_table_completion_ms"),
                (("ordinary", 12, 2), "seev_table_completion_conflict"),
                (("nonexistent", 12, 0), "FOREIGN KEY constraint failed"),
            ):
                with self.subTest(attempt=attempt), self.assertRaisesRegex(sqlite3.IntegrityError, error):
                    connection.execute(proof_insert, attempt)
            refund_insert = "INSERT INTO installment_review_refunds VALUES (?, ?, ?, ?, ?, ?)"
            connection.execute(refund_insert, ("refund-a", "held", "Seev-X", 100, NOW, NOW))
            for attempt, error in (
                (("ordinary", "Seev-Y", 0), "installment_review_refund_amount_check"),
                (("ordinary", "Seev-Y", 12.5), "installment_review_refund_amount_check"),
                (("nonexistent", "Seev-Y", 12), "FOREIGN KEY constraint failed"),
                (("ordinary", "sEEV-x", 12), "UNIQUE constraint failed: installment_review_refunds.case_reference"),
            ):
                with self.subTest(attempt=attempt), self.assertRaisesRegex(sqlite3.IntegrityError, error):
                    connection.execute(refund_insert, ("refund-b", *attempt, NOW, NOW))

    def test_legacy_balance_and_unrelated_writes_work_but_refunded_credit_and_duplicate_cases_fail(self):
        # Application rollback is code-only; use statements from the live parent on the upgraded schema.
        self.migrate()
        with closing(self.connect()) as connection:
            connection.execute("INSERT INTO installment_review_refunds VALUES ('charge-case', 'held', 'SeeV-42', 100, ?, ?)", (NOW, NOW))
            for charge, expected in (("held", 0), ("legacy-credit", 100)):
                self.assertEqual(connection.execute(OLD_BALANCE, (charge,)).fetchone()[-1], expected)
            with self.assertRaisesRegex(sqlite3.IntegrityError, "Refund evidence is recorded for this charge"):
                connection.execute(OLD_CREDIT, ("txn-blocked", NOW, "held"))
            self.assertEqual(connection.execute("SELECT state, provider_transaction_id, confirmed_at "
                                                "FROM installment_charges WHERE id='held'").fetchone(),
                             ("review", None, None))
            self.assertEqual(connection.execute(OLD_BALANCE, ("held",)).fetchone()[-1], 0)
            self.assertEqual(connection.execute(OLD_CREDIT, ("txn-ordinary", NOW, "ordinary")).rowcount, 1)
            self.assertEqual(connection.execute(OLD_BALANCE, ("ordinary",)).fetchone()[-1], 100)
            for identifier, reference, error in (
                ("charge-case", "other-case", "This submission already belongs to a charge refund"),
                ("another-id", "  seev-42  ", "This provider case reference already belongs to a charge refund"),
            ):
                with self.subTest(identifier=identifier), self.assertRaisesRegex(sqlite3.IntegrityError, error):
                    self.provider_insert(connection, identifier, reference)
            self.assertEqual(self.provider_insert(connection, "ordinary-case", "new-case").rowcount, 1)
            self.assertEqual(connection.execute("SELECT id FROM provider_operation_records ORDER BY version").fetchall(),
                             [("existing-case",), ("ordinary-case",)])
            with self.assertRaisesRegex(sqlite3.IntegrityError, "An external refund case requires provider review"):
                connection.execute("INSERT INTO payment_refunds VALUES ('order-case', 'pending')")
            connection.commit()
