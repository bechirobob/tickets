"""Exercise table package migration and old-writer compatibility on isolated SQLite."""

import re
import sqlite3
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
MIGRATION = ROOT / "drizzle/0075_table_package_badges.sql"
SHUKO = "shuko-clubhouse"
LEGACY = "after-dark-osu"
NOW = "2026-12-01T12:00:00.000Z"
START = "2026-12-05T21:00:00.000Z"
EXPIRY = "2026-12-06T21:00:00.000Z"
SHUKO_TIERS = (
    ("single", "Single", 20_000, 1, 200),
    ("pair", "Pair", 30_000, 2, 100),
    ("bundle-for-3", "3-ticket bundle", 50_000, 3, 12),
    ("bundle-for-5", "5-ticket bundle", 90_000, 5, 20),
    ("table-for-3", "Table for 3", 400_000, 3, 24),
    ("table-for-4", "Table for 4", 500_000, 4, 24),
    ("table-for-5", "Table for 5", 700_000, 5, 20),
)


class TablePackageBadgesTest(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        for script in sorted(MIGRATION.parent.glob("*.sql")):
            if script.name < MIGRATION.name:
                self.db.executescript(script.read_text())
        self.db.execute("PRAGMA recursive_triggers = ON")
        self.db.execute(
            """INSERT INTO curated_event_records
            (id, submission_id, slug, title, venue, area, starts_at, ends_at, vibe,
             price_from_minor, capacity, image_url, curation_note, status, created_at, updated_at)
            VALUES (?, ?, ?, 'Shuko Clubhouse', 'Shuko Bar & Lounge', 'Accra', ?, ?, 'Late night',
                    20000, 400, '/flyer.webp', 'Fixture', 'published', ?, ?)""",
            (SHUKO, SHUKO, SHUKO, START, START, NOW, NOW),
        )
        for code, name, price, admissions, capacity in SHUKO_TIERS:
            max_units = 1 if code.startswith("table-for-") else 10
            self.insert_tier(SHUKO, code, name, admissions, price=price, capacity=capacity, max_units=max_units)
        self.db.execute(
            """INSERT INTO booking_fee_rules
            (id, percentage_basis_points, scope, scope_id, effective_at, created_at, created_by)
            VALUES ('test-shuko-fee', 600, 'event', ?, ?, ?, 'fixture')""",
            (SHUKO, NOW, NOW),
        )

    def apply_migration(self):
        self.db.executescript(MIGRATION.read_text())

    def insert_tier(self, event, code, name, admissions, *, badge=None, price=50_000,
                    capacity=20, max_units=1, is_table=None):
        tier_id = f"{event}:{code}"
        columns = """id, event_slug, code, name, description, price_minor, admissions_per_unit,
                     capacity_admissions, max_units_per_order, room_badge, created_at, updated_at"""
        values = [tier_id, event, code, name, 'Fixture tier', price, admissions,
                  capacity, max_units, badge, NOW, NOW]
        if is_table is not None:
            columns += ", is_table"
            values.append(is_table)
        placeholders = ",".join("?" for _ in values)
        self.db.execute(f"INSERT INTO event_ticket_tiers({columns}) VALUES ({placeholders})", values)
        return tier_id

    def tier_state(self, tier_id):
        return self.db.execute(
            "SELECT is_table, room_badge FROM event_ticket_tiers WHERE id=?", (tier_id,),
        ).fetchone()

    def order(self, label, tier, status="paid"):
        order_id = f"order-{label}"
        price, admissions, code, event = self.db.execute(
            "SELECT price_minor, admissions_per_unit, code, event_slug FROM event_ticket_tiers WHERE id=?",
            (tier,),
        ).fetchone()
        fee = price * 6 // 100
        self.db.execute(
            """INSERT INTO orders(id,reference,event_slug,ticket_type,ticket_tier_id,quantity,
                  face_amount_minor,booking_fee_minor,total_amount_minor,customer_email,customer_phone,
                  payment_channel,status,created_at)
            VALUES (?,?,?,?,?,?,?,?,?,?, '233200000000','card',?,?)""",
            (order_id, f"REF-{label}", event, code, tier, admissions,
             price, fee, price + fee, f"{label}@example.test", status, NOW),
        )
        self.db.execute(
            """INSERT INTO inventory_reservations(order_id,event_slug,ticket_tier_id,unit_quantity,
                  admission_count,status,expires_at,created_at,updated_at)
            VALUES (?,?,?,1,?,?,?,?,?)""",
            (order_id, event, tier, admissions, "consumed" if status == "paid" else "held", EXPIRY, NOW, NOW),
        )
        return order_id

    def holder(self, label, tier, *, order_status="paid", assignment="active", issue=True):
        order_id = self.order(label, tier, order_status)
        attendee = f"attendee-{label}"
        token_hash = f"fixture-token-hash-{label}"
        ticket = f"ticket-{label}"
        self.db.execute(
            """INSERT INTO attendee_profiles(id,normalized_email,display_name,email_verified_at,created_at,updated_at)
            VALUES (?,?,?,?,?,?)""",
            (attendee, f"{label}@example.test", f"Fixture {label}", NOW, NOW, NOW),
        )
        self.db.execute(
            "INSERT INTO attendee_sessions(id,attendee_id,token_hash,expires_at,created_at,last_seen_at) VALUES (?,?,?,?,?,?)",
            (f"session-{label}", attendee, token_hash, EXPIRY, NOW, NOW),
        )
        if issue:
            self.db.execute(
                """INSERT INTO tickets(id,order_id,event_slug,ticket_type,admission_number,qr_token_hash,status,issued_at)
                SELECT ?,id,event_slug,ticket_type,1,?,'issued',? FROM orders WHERE id=?""",
                (ticket, f"test-qr-hash-{label}", NOW, order_id),
            )
            self.db.execute(
                "INSERT INTO ticket_assignments(ticket_id,attendee_id,assigned_by,status,assigned_at) VALUES (?,?,?,?,?)",
                (ticket, attendee, f"order:{order_id}", assignment, NOW),
            )
        return token_hash, ticket

    def room_badge(self, token_hash, event=SHUKO):
        # Execute the shared production Room admission predicates against the migrated database.
        source = (ROOT / "lib/attendee-auth.ts").read_text()
        admission = re.search(r"export const attendeeRoomAdmissionSource = `([^`]+)`", source).group(1)
        return self.db.execute(
            f"SELECT t.id,tier.room_badge {admission} AND t.event_slug = ?",
            (token_hash, NOW, 1, 1, 1, event),
        ).fetchone()

    def test_backfill_updates_only_table_classification_and_badge(self):
        ordinary = [
            ("vip-single", "VIP single", 1, "VIP"),
            ("vip-pair", "VIP pair", 2, "VIP"),
            ("vip-bundle", "VIP bundle", 5, "VIP"),
            ("tablet", "Tablet", 5, None),
            ("table-of-contents", "Table of contents", 5, None),
            ("table-for-0", "Dinner admission", 5, None),
            ("table-for-05", "Dinner admission", 5, None),
            ("table-for-5x", "Table for 5x", 5, None),
            ("table-for-5-extra", "Table for 5 extra", 5, None),
            ("vip-table-guest", "VIP Table Guest", 1, "VIP"),
        ]
        untouched = {
            self.insert_tier(LEGACY, code, name, admissions, badge=badge): (0, badge)
            for code, name, admissions, badge in ordinary
        }
        self.order("existing-table", f"{SHUKO}:table-for-3")
        self.order("existing-bundle-hold", f"{SHUKO}:bundle-for-5", "payment_pending")
        self.db.execute(
            "INSERT INTO event_vip_settings(event_slug,assistance_enabled,updated_by,updated_at) VALUES (?,1,'fixture',?)",
            (LEGACY, NOW),
        )
        preserved_tables = ("orders", "inventory_reservations", "booking_fee_rules", "curated_event_records", "event_vip_settings")
        before = {table: self.db.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall() for table in preserved_tables}
        preserved_columns = ",".join(
            f'"{column[1]}"' for column in self.db.execute("PRAGMA table_info(event_ticket_tiers)")
            if column[1] != "room_badge"
        )
        tier_details = f"SELECT {preserved_columns} FROM event_ticket_tiers ORDER BY id"
        before_tiers = self.db.execute(tier_details).fetchall()

        self.apply_migration()
        self.assertEqual(self.db.execute(tier_details).fetchall(), before_tiers)
        for table in preserved_tables:
            with self.subTest(table=table):
                self.assertEqual(self.db.execute(f"SELECT * FROM {table} ORDER BY rowid").fetchall(), before[table])

        for code, _, _, _, _ in SHUKO_TIERS:
            with self.subTest(tier=code):
                expected = (1, "VIP") if code.startswith("table-for-") else (0, None)
                self.assertEqual(self.tier_state(f"{SHUKO}:{code}"), expected)
        for event in (LEGACY, "longitude-spintex", "noir-room-labone", "sun-chasers-labadi"):
            with self.subTest(event=event):
                self.assertEqual(self.tier_state(f"preview:tier:{event}:table"), (1, "VIP"))
                self.assertEqual(self.tier_state(f"preview:tier:{event}:vip"), (0, "VIP"))
                self.assertEqual(self.tier_state(f"preview:tier:{event}:general"), (0, None))
        for tier, expected in untouched.items():
            with self.subTest(tier=tier):
                self.assertEqual(self.tier_state(tier), expected)

    def test_old_writer_normalizes_table_inserts_renames_and_badge_updates(self):
        self.apply_migration()
        exact_code = self.insert_tier(LEGACY, " TABLE ", "Terrace package", 6)
        numbered_code = self.insert_tier(LEGACY, " TABLE-FOR-6 ", "Terrace seating", 6)
        exact_name = self.insert_tier(LEGACY, "patio-package", " TABLE ", 6)
        numbered_name = self.insert_tier(LEGACY, "late-dining", " Table for 6 ", 6)
        for tier in (exact_code, numbered_code, exact_name, numbered_name):
            with self.subTest(tier=tier):
                self.assertEqual(self.tier_state(tier), (1, "VIP"))
                self.db.execute("UPDATE event_ticket_tiers SET room_badge=NULL WHERE id=?", (tier,))
                self.assertEqual(self.tier_state(tier), (1, "VIP"))
                self.db.execute("UPDATE event_ticket_tiers SET room_badge=NULL, is_table=0 WHERE id=?", (tier,))
                self.assertEqual(self.tier_state(tier), (1, "VIP"))

        renamed = self.insert_tier(LEGACY, "garden-group", "Garden group", 7)
        self.assertEqual(self.tier_state(renamed), (0, None))
        self.db.execute("UPDATE event_ticket_tiers SET name='Table for 7' WHERE id=?", (renamed,))
        self.assertEqual(self.tier_state(renamed), (1, "VIP"))

        ordinary = self.insert_tier(LEGACY, "vip-pair", "VIP Pair", 2)
        self.db.execute("UPDATE event_ticket_tiers SET room_badge='VIP' WHERE id=?", (ordinary,))
        self.assertEqual(self.tier_state(ordinary), (0, "VIP"))
        self.db.execute("UPDATE event_ticket_tiers SET room_badge=NULL WHERE id=?", (ordinary,))
        self.assertEqual(self.tier_state(ordinary), (0, None))

    def test_explicit_custom_table_is_vip_and_schema_rejects_invalid_type(self):
        self.apply_migration()
        custom = self.insert_tier(LEGACY, "skyline-booth", "Skyline Booth", 5, is_table=1)
        other = self.insert_tier(LEGACY, "garden-booth", "Garden Booth", 5, is_table=0)
        self.assertEqual(self.tier_state(custom), (1, "VIP"))
        self.assertEqual(self.tier_state(other), (0, None))
        self.db.execute("UPDATE event_ticket_tiers SET name='Garden booth special', is_table=1 WHERE id=?", (other,))
        self.assertEqual(self.tier_state(other), (1, "VIP"))
        self.db.execute("UPDATE event_ticket_tiers SET room_badge=NULL WHERE id=?", (custom,))
        self.assertEqual(self.tier_state(custom), (1, "VIP"))
        for invalid in (None, -1, 2, "table"):
            with self.subTest(value=invalid), self.assertRaises(sqlite3.IntegrityError):
                self.db.execute("UPDATE event_ticket_tiers SET is_table=? WHERE id=?", (invalid, custom))
        self.db.execute("UPDATE event_ticket_tiers SET is_table=0 WHERE id=?", (custom,))
        self.assertEqual(self.tier_state(custom), (0, "VIP"))
        self.db.execute("UPDATE event_ticket_tiers SET is_table=0, room_badge=NULL WHERE id=?", (other,))
        self.assertEqual(self.tier_state(other), (0, None))

    def test_existing_paid_holder_inherits_badge_without_bypassing_room_admission(self):
        table = f"{SHUKO}:table-for-3"
        paid, ticket = self.holder("paid-table", table)
        general, general_ticket = self.holder("paid-single", f"{SHUKO}:single")
        unpaid, _ = self.holder("unconfirmed-table", table, order_status="payment_pending")
        deposit, _ = self.holder("table-deposit", table, order_status="part_paid", issue=False)
        inactive, _ = self.holder("former-holder", table, assignment="revoked")
        self.assertEqual(self.room_badge(paid), (ticket, None))

        self.apply_migration()
        self.assertEqual(self.room_badge(paid), (ticket, "VIP"))
        self.assertEqual(self.room_badge(general), (general_ticket, None))
        self.assertIsNone(self.room_badge(unpaid))
        self.assertIsNone(self.room_badge(deposit))
        self.assertIsNone(self.room_badge(inactive))
        self.assertIsNone(self.room_badge(paid, LEGACY))
        self.assertIsNone(self.db.execute("SELECT 1 FROM event_vip_settings WHERE event_slug=?", (SHUKO,)).fetchone())
        self.db.execute(
            """INSERT INTO room_suspensions(event_slug,attendee_id,reason,suspended_at,suspended_by)
            VALUES (?,'attendee-paid-table','Fixture restraint',?,'fixture')""",
            (SHUKO, NOW),
        )
        self.assertIsNone(self.room_badge(paid))


if __name__ == "__main__":
    unittest.main()
