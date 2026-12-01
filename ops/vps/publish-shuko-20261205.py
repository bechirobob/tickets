"""Publish the owner-approved December 5 Shuko listing on the active VPS."""

from contextlib import closing
from datetime import datetime, timezone
import fcntl
from html.parser import HTMLParser
import json
import os
from pathlib import Path
import pwd
import sqlite3
import stat
import subprocess
import urllib.parse
import urllib.request


SLUG = 'shuko-clubhouse'
TITLE = 'Shuko Clubhouse'
VENUE = 'Shuko Bar & Lounge'
AREA = 'Labone, Accra'
STARTS = '2026-12-05T21:00:00.000Z'
REVISION = 'a8e8ddfa76cb5ba85c96012d047315d057465fae'
HOST = 'tickets.becoreops.com'
DATABASE = Path('/var/lib/becore-tickets/tickets.sqlite')
LOCK = '/run/lock/becore-tickets-deploy.lock'
# Prices are pesewas per unit. The database stores capacity in admissions.
TIERS = (
    ('single', 'Single', 20_000, 1, 200, 10),
    ('pair', 'Pair', 30_000, 2, 50, 10),
    ('table-for-3', 'Table for 3', 400_000, 3, 8, 1),
    ('table-for-4', 'Table for 4', 500_000, 4, 6, 1),
    ('table-for-5', 'Table for 5', 700_000, 5, 4, 1),
)
CAP = 400
ALLOCATION = sum(admissions * units for _, _, _, admissions, units, _ in TIERS)
SUBMISSION = 'listing:shuko-clubhouse'
AUDIT = 'publish:shuko-clubhouse:20261205'


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def publish(db, now):
    require(now < STARTS and ALLOCATION == 368, 'Shuko sales window or allocation differs')
    db.execute('BEGIN IMMEDIATE')
    event = db.execute('''SELECT submission_id,title,venue,area,starts_at,ends_at,capacity,
        price_from_minor,schedule_status,event_state,status,is_test_event,archived_at,removed_at,sales_close_at
        FROM curated_event_records WHERE slug=?''', (SLUG,)).fetchone()
    tiers = db.execute('''SELECT code,name,price_minor,admissions_per_unit,capacity_admissions,max_units_per_order,status
        FROM event_ticket_tiers WHERE event_slug=? ORDER BY sort_order''', (SLUG,)).fetchall()
    registration = db.execute('SELECT mode,accepting,closes_at FROM event_registration_settings WHERE event_slug=?', (SLUG,)).fetchone()
    expected_event = (SUBMISSION, TITLE, VENUE, AREA, STARTS, STARTS, CAP, 20_000,
                      'end_pending', 'on_sale', 'published', 0, None, None, STARTS)
    expected_tiers = [(code, name, price, admissions, admissions * units, maximum, 'available')
                      for code, name, price, admissions, units, maximum in TIERS]
    if event is not None or tiers or registration is not None:
        prior_publication = db.execute('SELECT 1 FROM curation_audit_events WHERE id=? AND submission_id=?', (AUDIT, SUBMISSION)).fetchone()
        require(event == expected_event and tiers == expected_tiers and registration == ('paid', 1, STARTS)
                and prior_publication, 'Existing Shuko records differ. No records were changed.')
        return False
    require(not db.execute('''SELECT 1 FROM party_submissions WHERE event_slug=? OR id=?
        UNION ALL SELECT 1 FROM orders WHERE event_slug=?
        UNION ALL SELECT 1 FROM inventory_reservations WHERE event_slug=? LIMIT 1''',
        (SLUG, SUBMISSION, SLUG, SLUG)).fetchone(), 'Existing Shuko drafts or bookings need review')

    # As in the existing end_pending listing migration, the database's required
    # end field uses the start as a storage bound. The public event has no end.
    map_url = 'https://www.google.com/maps/search/?api=1&query=' + urllib.parse.quote_plus(f'{VENUE}, Olootsi Street, {AREA}')
    db.execute('''INSERT INTO curated_event_records (
        id,submission_id,slug,title,venue,area,starts_at,ends_at,vibe,price_from_minor,capacity,
        sales_open_at,sales_close_at,venue_map_url,age_restriction,lineup,event_state,is_test_event,
        schedule_status,is_verified,image_url,curation_note,status,published_at,created_at,updated_at
        ) VALUES (?,?,?,?,?,?,?,?,'Late night',20000,?,?,?,?,?,?,'on_sale',0,
        'end_pending',1,'/announcements/shuko-clubhouse.webp',?,'published',?,?,?)''',
        ('event:' + SLUG, SUBMISSION, SLUG, TITLE, VENUE, AREA, STARTS, STARTS, CAP, now, STARTS,
         map_url, 'Confirm entry requirements with the organiser',
         'BigBadSound, MOONC4KE, Master Bruce, DJ OJ, DREDW',
         'Shuko Clubhouse at Shuko Bar & Lounge in Labone. Hosted by Kofi Billz and curated by Yorkeway.',
         now, now, now))
    db.executemany('''INSERT INTO event_ticket_tiers (
        id,event_slug,code,name,description,price_minor,admissions_per_unit,capacity_admissions,
        max_units_per_order,status,sales_open_at,sales_close_at,sort_order,created_at,updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,'available',?,?,?,?,?)''', [
        (f'{SLUG}:{code}', SLUG, code, name, f'{admissions} admission' + ('s' if admissions != 1 else ''),
         price, admissions, admissions * units, maximum, now, STARTS, index, now, now)
        for index, (code, name, price, admissions, units, maximum) in enumerate(TIERS)
    ])
    db.execute('''INSERT INTO event_registration_settings (event_slug,mode,accepting,closes_at,updated_at)
        VALUES (?,'paid',1,?,?)''', (SLUG, STARTS, now))
    db.execute('''INSERT INTO curation_audit_events (id,submission_id,action,to_status,note,actor,created_at)
        VALUES (?,?,'publish','published',?,'Hermes operator',?)''',
        (AUDIT, SUBMISSION, 'Owner-approved Paystack launch. Five tiers, 368 allocated of 400 admissions.', now))
    require(db.execute('SELECT COUNT(*),SUM(capacity_admissions) FROM event_ticket_tiers WHERE event_slug=?',
                       (SLUG,)).fetchone() == (len(TIERS), ALLOCATION), 'Published allocation differs')
    return True


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def get(url):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    request = urllib.request.Request(url, headers={'Host': HOST, 'User-Agent': 'BeCoreTicketsHealth/1.0', 'Cache-Control': 'no-cache'})
    with opener.open(request, timeout=10) as response:
        return response.read(2 * 1024 * 1024).decode()


class EventMetadata(HTMLParser):
    event = None
    is_json = False

    def handle_starttag(self, tag, attrs):
        self.is_json = tag == 'script' and dict(attrs).get('type') == 'application/ld+json'

    def handle_data(self, data):
        if self.is_json:
            value = json.loads(data)
            if isinstance(value, dict) and value.get('@type') == 'Event':
                self.event = value


def verify_site(origin):
    page = EventMetadata()
    page.feed(get(f'{origin}/event/{SLUG}'))
    event = page.event
    require(event and event.get('name') == TITLE and event.get('startDate') == STARTS
            and event.get('endDate') is None, 'Public event metadata differs')
    offers = [(offer.get('name'), offer.get('price'), offer.get('priceCurrency'), offer.get('availability'))
              for offer in event.get('offers', [])]
    require(offers == [(name, f'{price // 100}.{price % 100:02}', 'GHS', 'https://schema.org/InStock')
                       for _, name, price, *_ in TIERS],
            'Published prices or ticket types differ')
    for code, name, *_ in TIERS:
        checkout = get(f'{origin}/checkout/{SLUG}?tier={code}')
        for fragment in (name, 'Mobile Money', 'Visa or Mastercard through Paystack', 'Booking fee', 'handles the money'):
            require(fragment in checkout, 'Checkout option or fee missing')
        require('40% table deposit' not in checkout and 'Checkout opens soon' not in checkout,
                'Expected full payment via Paystack')


def main():
    require(os.geteuid() == 0, 'Run this only in the authorized Hermes operator terminal')
    user = pwd.getpwnam('becore-tickets')
    with os.fdopen(os.open(LOCK, os.O_RDWR | os.O_NOFOLLOW), 'rb') as lock:
        info = os.fstat(lock.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and info.st_nlink == 1, 'Deployment lock differs')
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        local = json.loads(get('http://127.0.0.1:3119/healthz'))
        public = json.loads(get(f'https://{HOST}/healthz'))
        for health in (local, public):
            require(health.get('service') == 'becore-tickets' and health.get('revision') == REVISION
                    and health.get('runtime') == 'vps' and health.get('active') is True, 'Active Hermes release differs')
        pid = subprocess.check_output(['systemctl', 'show', 'becore-tickets.service', '--property=MainPID', '--value'],
                                      text=True, timeout=5).strip()
        require(pid.isdecimal() and int(pid) > 1, 'Active Tickets process is unavailable')
        entries = (Path('/proc') / pid / 'environ').read_bytes().split(b'\0')
        require(b'TICKETS_STATE=/var/lib/becore-tickets' in entries
                and b'TICKETS_CONFIG=/run/becore-tickets-runtime/runtime.json' in entries,
                'Tickets service has a different state or configuration binding')
        config = json.loads(Path('/run/becore-tickets-runtime/runtime.json').read_text())
        require(config.get('ENVIRONMENT') == 'production' and config.get('PAYSTACK_SECRET_KEY', '').startswith('sk_live_'),
                'Paystack live checkout is unavailable')
        del config
        db_info = DATABASE.lstat()
        require(stat.S_ISREG(db_info.st_mode) and db_info.st_uid == user.pw_uid and db_info.st_nlink == 1
                and not db_info.st_mode & 0o077, 'Expected the private Tickets database')
        os.setgroups([])
        os.setgid(user.pw_gid)
        os.setuid(user.pw_uid)
        now = datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        with closing(sqlite3.connect(DATABASE.as_uri() + '?mode=rw', uri=True, timeout=8)) as db:
            db.execute('PRAGMA foreign_keys=ON')
            with db:
                changed = publish(db, now)
        print(json.dumps({'published': True, 'newPublication': changed, 'tiers': len(TIERS),
                          'allocatedAdmissions': ALLOCATION, 'unallocatedAdmissions': CAP - ALLOCATION}), flush=True)
        verify_site(f'https://{HOST}')
        print(json.dumps({'publicCheckoutVerified': True, 'paymentRoutes': ['paystack_momo', 'paystack_card'],
                          'bookingFeeSeparate': True, 'paymentRequests': 0}), flush=True)


if __name__ == '__main__':
    try:
        main()
    except (OSError, RuntimeError, ValueError, sqlite3.Error, subprocess.SubprocessError) as error:
        raise SystemExit(f'Shuko publication stopped. {error}') from None
