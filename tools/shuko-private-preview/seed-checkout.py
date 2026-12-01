"""Create a new synthetic Shuko database for the local browser preview."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
import os
from pathlib import Path
import runpy
import sqlite3


SLUG = 'shuko-clubhouse'
APPROVED_BUNDLES = (
    ('bundle-for-3', '3-ticket bundle', 50_000, 3, 4, 5),
    ('bundle-for-5', '5-ticket bundle', 90_000, 5, 4, 6),
)


def add_checkout_terms(database, now):
    original = database.execute('''SELECT code, price_minor, admissions_per_unit, capacity_admissions
        FROM event_ticket_tiers WHERE event_slug=? ORDER BY sort_order''', (SLUG,)).fetchall()
    expected = [('single', 20_000, 1, 200), ('pair', 30_000, 2, 100), ('table-for-3', 400_000, 3, 24),
                ('table-for-4', 500_000, 4, 24), ('table-for-5', 700_000, 5, 20)]
    if original != expected:
        raise ValueError('Existing fixture prices or allocations differ')
    event = database.execute('SELECT capacity, sales_close_at FROM curated_event_records WHERE slug=?', (SLUG,)).fetchone()
    if not event or event[0] != 400:
        raise ValueError('Shuko fixture capacity differs')
    close_at = event[1]
    database.executemany('''INSERT INTO event_ticket_tiers
        (id, event_slug, code, name, description, price_minor, admissions_per_unit, capacity_admissions,
         status, sales_open_at, sales_close_at, sort_order, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,'available',?,?,?,?,?)''', [
        (f'{SLUG}:{code}', SLUG, code, name, f'{admissions} admissions', price, admissions, units * admissions,
         now, close_at, index, now, now) for code, name, price, admissions, units, index in APPROVED_BUNDLES
    ])
    database.execute('''INSERT INTO booking_fee_rules
        (id, percentage_basis_points, scope, scope_id, effective_at, created_at, created_by)
        VALUES ('preview:shuko-booking-fee',600,'event',?,?,?,'Preview fixture')''', (SLUG, now, now))
    allocation = database.execute('SELECT COUNT(*), SUM(capacity_admissions) FROM event_ticket_tiers WHERE event_slug=?', (SLUG,)).fetchone()
    if allocation != (7, 400):
        raise ValueError('Shuko fixture requires exactly 400 allocated admissions')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('repository', type=Path)
    parser.add_argument('original_fixture', type=Path)
    parser.add_argument('database', type=Path)
    options = parser.parse_args()
    with os.fdopen(os.open(options.database, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'wb'):
        pass
    now = datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
    publish = runpy.run_path(str(options.original_fixture))['publish']
    with closing(sqlite3.connect(options.database)) as database:
        for migration in sorted((options.repository / 'drizzle').glob('*.sql')):
            database.executescript(migration.read_text())
        with database:
            publish(database, now)
            add_checkout_terms(database, now)
            database.execute('PRAGMA application_id=1397246800')
        if database.execute('SELECT COUNT(*) FROM orders').fetchone() != (0,):
            raise ValueError('Preview must start with zero orders')
    print('Created a synthetic Shuko preview with seven tiers, 400 admissions and a 6% event fee.')


if __name__ == '__main__':
    main()
