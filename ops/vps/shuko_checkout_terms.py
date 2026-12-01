"""Apply the approved Shuko checkout terms on the active Hermes release."""

import argparse
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import fcntl
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import pwd
import re
import sqlite3
import stat
import subprocess
import urllib.request


SLUG = 'shuko-clubhouse'
SUBMISSION = 'listing:shuko-clubhouse'
START = '2026-12-05T21:00:00.000Z'
OPERATION = 'shuko:checkout-terms:20261201'
REVERSAL = OPERATION + ':reversal'
PUBLICATION = 'publish:shuko-clubhouse:20261205'
ORIGINAL_TIERS = (
    ('single', 'Single', 20_000, 1, 200, 10),
    ('pair', 'Pair', 30_000, 2, 100, 10),
    ('table-for-3', 'Table for 3', 400_000, 3, 24, 1),
    ('table-for-4', 'Table for 4', 500_000, 4, 24, 1),
    ('table-for-5', 'Table for 5', 700_000, 5, 20, 1),
)
BUNDLES = (
    ('bundle-for-3', '3-ticket bundle', 50_000, 3, 12, 10),
    ('bundle-for-5', '5-ticket bundle', 90_000, 5, 20, 10),
)
FEE_BASIS_POINTS = 600
HOST = 'tickets.becoreops.com'
PUBLIC_ORIGIN = f'https://{HOST}'
LOCAL_ORIGIN = 'http://127.0.0.1:3119'
STATE = Path('/var/lib/becore-tickets')
DATABASE = STATE / 'tickets.sqlite'
LOCK = Path('/run/lock/becore-tickets-deploy.lock')
RUNTIME_CONFIG = Path('/run/becore-tickets-runtime/runtime.json')
ACTOR = 'Hermes operator'


def require(condition, message):
    if not condition:
        raise ValueError(message)


@contextmanager
def transaction(db):
    require(not db.in_transaction, 'Start with a connection outside a transaction')
    require(db.execute('PRAGMA foreign_keys').fetchone() == (1,), 'Foreign keys must be enabled')
    db.execute('BEGIN IMMEDIATE')
    try:
        yield
        db.commit()
    except BaseException:
        db.rollback()
        raise


def valid_timestamp(now):
    require(isinstance(now, str) and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z', now),
            'Use an exact UTC timestamp with milliseconds')
    datetime.fromisoformat(now)


def expected_tiers(tiers, status, first_sort):
    return [(f'{SLUG}:{code}', code, name, price, admissions, capacity, maximum, status, START, index, None)
            for index, (code, name, price, admissions, capacity, maximum) in enumerate(tiers, first_sort)]


def read_tiers(db):
    return db.execute('''SELECT id, code, name, price_minor, admissions_per_unit, capacity_admissions,
        max_units_per_order, status, sales_close_at, sort_order, room_badge
        FROM event_ticket_tiers WHERE event_slug=? ORDER BY sort_order,id''', (SLUG,)).fetchall()


def verify_event(db):
    event = db.execute('''SELECT id,submission_id,title,venue,area,starts_at,ends_at,capacity,
        price_from_minor,schedule_status,event_state,status,is_test_event,archived_at,removed_at,sales_close_at
        FROM curated_event_records WHERE slug=?''', (SLUG,)).fetchone()
    require(event == (f'event:{SLUG}', SUBMISSION, 'Shuko Clubhouse', 'Shuko Bar & Lounge', 'Labone, Accra',
                      START, START, 400, 20_000, 'end_pending', 'on_sale', 'published', 0, None, None, START),
            'Shuko live identity, no-end schedule or 400-person cap differs')
    registration = db.execute('''SELECT mode,accepting,closes_at FROM event_registration_settings
        WHERE event_slug=?''', (SLUG,)).fetchone()
    require(registration == ('paid', 1, START) and audit_row(db, PUBLICATION) is not None,
            'Shuko prior paid publication differs')
    tiers = read_tiers(db)
    require(tiers[:5] == expected_tiers(ORIGINAL_TIERS, 'available', 0), 'Original Shuko tier inventory differs')
    return tiers[5:]


def audit_row(db, entry):
    return db.execute('SELECT note FROM curation_audit_events WHERE id=? AND submission_id=?',
                      (entry, SUBMISSION)).fetchone()


def audit(db, entry, note, actor, now):
    db.execute('''INSERT INTO curation_audit_events
        (id,submission_id,action,from_status,to_status,note,actor,created_at)
        VALUES (?,?,'edit_event_inventory','published','published',?,?,?)''',
               (entry, SUBMISSION, json.dumps(note, sort_keys=True), actor, now))


def managed_fee(db):
    return db.execute('''SELECT id,percentage_basis_points,scope,scope_id,effective_at,created_at,created_by
        FROM booking_fee_rules WHERE id=?''', (OPERATION,)).fetchone()


def current_fee(db, now):
    rules = db.execute('''SELECT id,percentage_basis_points,scope,effective_at FROM booking_fee_rules
        WHERE effective_at<=? AND ((scope='event' AND scope_id=?) OR scope='global')
        ORDER BY CASE scope WHEN 'event' THEN 0 ELSE 1 END, effective_at DESC LIMIT 2''',
                       (now, SLUG)).fetchall()
    if len(rules) == 2:
        require(rules[0][2:] != rules[1][2:], 'Current Shuko fee rule has an ambiguous effective time')
    return rules[0] if rules else (None, 750, 'default', None)


def verified_fee(db, operation, now):
    record = json.loads(operation[0])
    fee = managed_fee(db)
    expected = (OPERATION, FEE_BASIS_POINTS, 'event', SLUG, record['appliedAt'], record['appliedAt'], record['actor'])
    require(fee == expected and current_fee(db, now)[0] == OPERATION,
            'Managed Shuko fee is missing, changed or no longer current')
    require(db.execute('''SELECT 1 FROM booking_fee_rules WHERE scope='event' AND scope_id=?
        AND id<>? AND effective_at>=? AND effective_at<? LIMIT 1''',
                       (SLUG, OPERATION, fee[4], START)).fetchone() is None,
            'Another Shuko fee rule takes effect during the sale')
    return fee


def apply(db, now, actor):
    valid_timestamp(now)
    require(now < START and actor.strip(), 'Shuko sales are closed or the authorized actor is missing')
    with transaction(db):
        extras = verify_event(db)
        require(audit_row(db, REVERSAL) is None, 'The Shuko operation was reversed and needs fresh approval')
        operation = audit_row(db, OPERATION)
        if operation is not None:
            require(extras == expected_tiers(BUNDLES, 'available', 5), 'Existing approved Shuko bundles differ')
            verified_fee(db, operation, now)
            return False
        require(not extras and managed_fee(db) is None, 'Unexpected Shuko bundles or managed fee already exist')
        previous_fee = current_fee(db, now)
        require(db.execute('''SELECT 1 FROM booking_fee_rules WHERE scope='event' AND scope_id=?
            AND effective_at>=? AND effective_at<? LIMIT 1''', (SLUG, now, START)).fetchone() is None,
                'Another Shuko fee rule takes effect during the sale')
        db.executemany('''INSERT INTO event_ticket_tiers (id,event_slug,code,name,description,price_minor,
            admissions_per_unit,capacity_admissions,max_units_per_order,status,sales_open_at,sales_close_at,
            sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,'available',?,?,?,?,?)''',
            [(f'{SLUG}:{code}', SLUG, code, name, f'{admissions} admissions', price, admissions, capacity,
              maximum, now, START, index, now, now)
             for index, (code, name, price, admissions, capacity, maximum) in enumerate(BUNDLES, 5)])
        db.execute('''INSERT INTO booking_fee_rules
            (id,percentage_basis_points,scope,scope_id,effective_at,created_at,created_by)
            VALUES (?,?,'event',?,?,?,?)''', (OPERATION, FEE_BASIS_POINTS, SLUG, now, now, actor))
        audit(db, OPERATION, {'actor': actor, 'appliedAt': now, 'previousFee': previous_fee,
                               'newFeeBasisPoints': FEE_BASIS_POINTS, 'newAdmissions': 32}, actor, now)
        require(verify_event(db) == expected_tiers(BUNDLES, 'available', 5)
                and sum(tier[5] for tier in read_tiers(db)) == 400,
                'Shuko tiers do not allocate the exact 400 admissions')
        verified_fee(db, audit_row(db, OPERATION), now)
        return True


def reverse(db, now, actor):
    """Stop new bundle sales, retaining tier IDs and all payment and admission history."""
    valid_timestamp(now)
    require(actor.strip(), 'The authorized actor is missing')
    with transaction(db):
        extras = verify_event(db)
        operation = audit_row(db, OPERATION)
        if audit_row(db, REVERSAL) is not None:
            require(operation is not None and managed_fee(db) is None
                    and extras == expected_tiers(BUNDLES, 'hidden', 5), 'Reversed Shuko terms differ')
            return False
        require(operation is not None and extras == expected_tiers(BUNDLES, 'available', 5),
                'Only the exact managed Shuko terms can be reversed')
        fee = verified_fee(db, operation, now)
        require(now >= fee[4], 'Reversal cannot precede activation')
        changed = db.execute("""UPDATE event_ticket_tiers SET status='hidden',updated_at=?
            WHERE event_slug=? AND id IN (?,?) AND status='available'""",
                             (now, SLUG, *(tier[0] for tier in extras))).rowcount
        require(changed == 2, 'Expected exactly two Shuko bundle sales to stop')
        require(db.execute('DELETE FROM booking_fee_rules WHERE id=?', (OPERATION,)).rowcount == 1,
                'Expected exactly one managed Shuko fee to be removed')
        audit(db, REVERSAL, {'removedFeeRule': fee, 'restoredFee': current_fee(db, now),
                              'retainedBundleCodes': [tier[1] for tier in extras]}, actor, now)
        require(verify_event(db) == expected_tiers(BUNDLES, 'hidden', 5), 'Reversed Shuko bundle inventory differs')
        return True


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def get(origin, route):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    request = urllib.request.Request(origin + route, headers={
        'Host': HOST, 'User-Agent': 'BeCoreTicketsHealth/1.0', 'Cache-Control': 'no-cache',
    }, method='GET')
    limit = 2 * 1024 * 1024
    with opener.open(request, timeout=10) as response:
        body = response.read(limit + 1)
        require(response.status == 200 and len(body) <= limit, 'Unexpected verification response')
    return body.decode()


def verify_health(revision):
    for origin in (LOCAL_ORIGIN, PUBLIC_ORIGIN):
        health = json.loads(get(origin, '/healthz'))
        require(health.get('service') == 'becore-tickets' and health.get('revision') == revision
                and health.get('runtime') == 'vps' and health.get('active') is True,
                'Active Hermes revision differs')


def verify_runtime(uid):
    pid = subprocess.check_output(
        ['/usr/bin/systemctl', 'show', 'becore-tickets.service', '--property=MainPID', '--value'],
        text=True, timeout=5,
    ).strip()
    require(pid.isdecimal() and int(pid) > 1, 'Active Tickets process is unavailable')
    entries = (Path('/proc') / pid / 'environ').read_bytes().split(b'\0')
    require(os.fsencode(f'TICKETS_STATE={STATE}') in entries
            and os.fsencode(f'TICKETS_CONFIG={RUNTIME_CONFIG}') in entries,
            'Tickets service state or configuration binding differs')
    private_file(RUNTIME_CONFIG, uid, 'Tickets runtime configuration is not private')
    config = json.loads(RUNTIME_CONFIG.read_bytes())
    key = config.get('PAYSTACK_SECRET_KEY')
    require(config.get('ENVIRONMENT') == 'production' and isinstance(key, str) and key.startswith('sk_live_'),
            'Paystack live checkout is unavailable')


def private_file(path, uid, error):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == uid and info.st_nlink == 1
            and not info.st_mode & 0o077, error)


def verify_selection(origin):
    checkout = get(origin, f'/checkout/{SLUG}')
    require(all(fragment in checkout for fragment in
                ('shuko-pick', 'General admission', 'Tables', 'Continue to checkout')),
            'Two-step Shuko ticket selection is unavailable')


class EventMetadata(HTMLParser):
    def __init__(self):
        super().__init__()
        self.in_json = False
        self.event = None

    def handle_starttag(self, tag, attrs):
        if tag == 'script':
            self.in_json = dict(attrs).get('type') == 'application/ld+json'

    def handle_endtag(self, tag):
        if tag == 'script':
            self.in_json = False

    def handle_data(self, data):
        if self.in_json:
            value = json.loads(data)
            if isinstance(value, dict) and value.get('@type') == 'Event':
                self.event = value


def read_public_event():
    page = EventMetadata()
    page.feed(get(PUBLIC_ORIGIN, f'/event/{SLUG}'))
    return page.event


def verify_public_terms():
    event = read_public_event()
    require(event and event.get('name') == 'Shuko Clubhouse' and event.get('startDate') == START
            and event.get('endDate') is None and event.get('location', {}).get('name') == 'Shuko Bar & Lounge',
            'Public Shuko schedule or venue differs')
    offers = [(offer.get('name'), offer.get('price'), offer.get('priceCurrency')) for offer in event.get('offers', [])]
    require(offers == [(name, f'{price // 100}.{price % 100:02}', 'GHS')
                       for _, name, price, *_ in ORIGINAL_TIERS + BUNDLES],
            'Public Shuko tier labels or prices differ')
    fee = json.loads(get(PUBLIC_ORIGIN, f'/api/config/booking-fee?event={SLUG}'))
    require(fee == {'percentage': FEE_BASIS_POINTS / 100}, 'Public Shuko booking fee differs')
    return verify_available_checkout(event)


def offer_availability(event):
    return {offer.get('name'): offer.get('availability') for offer in event.get('offers', [])}


def verify_available_checkout(event):
    in_stock = 'https://schema.org/InStock'
    sold_out = 'https://schema.org/SoldOut'
    availability = offer_availability(event)
    if in_stock not in availability.values():
        return None
    checkout = get(PUBLIC_ORIGIN, f'/checkout/{SLUG}')
    require(all(name in checkout for _, name, *_ in ORIGINAL_TIERS + BUNDLES),
            'Public checkout tier labels differ')
    for code, name, price, *_ in tuple(reversed(BUNDLES)) + ORIGINAL_TIERS:
        if availability.get(name) != in_stock:
            continue
        payment = get(PUBLIC_ORIGIN, f'/checkout/{SLUG}?step=payment&tier={code}&quantity=1')
        if 'Back to tickets' not in payment:
            # An order can reserve the last unit between these public GETs.
            refreshed = read_public_event()
            if refreshed and offer_availability(refreshed).get(name) == sold_out:
                continue
        fee_minor = (price * FEE_BASIS_POINTS + 5000) // 10000
        total_minor = price + fee_minor
        verify_payment_markup(payment, fee_minor, total_minor)
        return {'sampleTier': code, 'sampleBookingFeeMinor': fee_minor, 'sampleTotalMinor': total_minor}
    return None


def verify_payment_markup(payment, fee_minor, total_minor):
    payment = re.sub(r'<!--.*?-->', '', payment)
    require(all(fragment in payment for fragment in (
        'Back to tickets', 'Mobile Money', 'Visa or Mastercard through Paystack', 'Paystack handles the money',
    )) and not any(fragment in payment for fragment in (
        'name="paymentChoice"', '40% table deposit', 'USDC through SeevPlus', 'SeevCash handles the money',
    )), 'Full-payment Paystack MoMo and card options differ')
    require(re.findall(r'<span>Booking fee\s*<b>([^<]+)</b></span>', payment) == [f'GH₵{fee_minor // 100:,}']
            and re.findall(r'class="checkout-final-total">Total\s*<b>([^<]+)</b></strong>', payment)
            == [f'GH₵{total_minor // 100:,}'], 'Rendered Shuko checkout fee or total differs')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--revision', required=True, help='Exact approved, deployed Hermes Git commit')
    args = parser.parse_args()
    require(re.fullmatch(r'[a-f0-9]{40}', args.revision), 'Expected a full Git commit SHA')
    require(os.geteuid() == 0, 'Run this in the authorized Hermes operator terminal')
    user = pwd.getpwnam('becore-tickets')
    with os.fdopen(os.open(LOCK, os.O_RDWR | os.O_NOFOLLOW), 'rb') as lock:
        opened = os.fstat(lock.fileno())
        named = LOCK.lstat()
        require(all(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1
                    and not info.st_mode & 0o022 for info in (opened, named))
                and (opened.st_dev, opened.st_ino) == (named.st_dev, named.st_ino),
                'Protected deployment lock differs')
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        verify_health(args.revision)
        verify_runtime(user.pw_uid)
        verify_selection(LOCAL_ORIGIN)
        verify_selection(PUBLIC_ORIGIN)
        private_file(DATABASE, user.pw_uid, 'Expected the private Tickets database')
        os.setgroups([])
        os.setgid(user.pw_gid)
        os.setuid(user.pw_uid)
        now = datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        with closing(sqlite3.connect(DATABASE.as_uri() + '?mode=rw', uri=True, timeout=8)) as db:
            db.execute('PRAGMA foreign_keys=ON')
            changed = apply(db, now, ACTOR)
        print(json.dumps({'operation': OPERATION, 'revision': args.revision, 'newActivation': changed,
                          'tiers': 7, 'allocatedAdmissions': 400,
                          'bookingFeeBasisPoints': FEE_BASIS_POINTS}), flush=True)
        verify_health(args.revision)
        quote = verify_public_terms()
        result = {'publicCatalogueVerified': True, 'publicCheckoutTermsVerified': quote is not None,
                  'providerRequests': 0, 'customerMessages': 0}
        if quote is not None:
            result.update(quote, paymentOptionsRendered=['paystack_momo', 'paystack_card'])
        else:
            result['checkoutVerificationSkipped'] = 'No approved tier available during verification'
        print(json.dumps(result), flush=True)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, sqlite3.Error, subprocess.SubprocessError) as error:
        raise SystemExit(f'Shuko checkout terms stopped. {error}') from None
