"""Publish only the December 30 Shuko 2000s Night on the verified Tickets release."""

import argparse
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import fcntl
import hashlib
import time
import urllib.parse
import json
import os
from pathlib import Path
import pwd
import re
import sqlite3
import stat
import subprocess
import urllib.request


SLUG = 'shuko-clubhouse-2000s-night'
SUBMISSION = 'listing:' + SLUG
AUDIT = 'publish:' + SLUG + ':20261230'
TITLE = 'Shuko Clubhouse 2000s Night'
START = '2026-12-30T21:00:00.000Z'
VENUE = 'Shuko Bar & Lounge'
AREA = 'Labone, Accra'
IMAGE = '/events/' + SLUG + '.webp'
DIGEST = 'd4c1c1b71ccb376dab04830ddd349500c366096ad5c8668e5bac3dd959b186ba'
NOTE = ('The first 50 guests get in free. One spot per RSVP. After that, tickets are GH₵200 each plus the booking fee.'
        '\n\nFind us on Olootsi Street in Labone.\n\nEnquiries: 025 608 6445')
MAP = 'https://www.google.com/maps/search/?api=1&query=' + urllib.parse.quote_plus(f'{VENUE}, Olootsi Street, {AREA}')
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



def verify_listing(db):
    event = db.execute("""SELECT submission_id,title,venue,area,starts_at,ends_at,capacity,price_from_minor,
        schedule_status,event_state,status,is_test_event,archived_at,removed_at,sales_close_at,image_url,
        curation_note,venue_map_url,lineup FROM curated_event_records WHERE slug=?""", (SLUG,)).fetchone()
    tiers = db.execute("""SELECT code,name,price_minor,admissions_per_unit,capacity_admissions,
        max_units_per_order,status,sales_close_at FROM event_ticket_tiers WHERE event_slug=?""", (SLUG,)).fetchall()
    settings = db.execute("""SELECT mode,capacity,max_party_size,approval_required,room_access,accepting,closes_at
        FROM event_registration_settings WHERE event_slug=?""", (SLUG,)).fetchone()
    approved = db.execute("""SELECT 1 FROM curation_audit_events WHERE id=? AND submission_id=?
        AND action='publish' AND to_status='published' AND actor=?""", (AUDIT, SUBMISSION, ACTOR)).fetchone()
    if not any((event, tiers, settings, approved)):
        return False
    require(settings and settings[0] in ('rsvp', 'paid') and settings[1:] == (50, 1, 0, 1, 1, START),
            'Registration settings differ')
    price = 0 if settings[0] == 'rsvp' else 20000
    require(approved and event == (SUBMISSION, TITLE, VENUE, AREA, START, START, 250, price, 'end_pending',
            'on_sale', 'published', 0, None, None, START, IMAGE, NOTE, MAP, 'Curated by Yorkeway')
            and tiers == [('general', 'General admission', 20000, 1, 200, 10, 'available', START)],
            'Existing event, audit or ticket inventory differs')
    return True


def publish(db, now):
    valid_timestamp(now)
    require(now < START, 'Sales have closed')
    with transaction(db):
        require(db.execute("""SELECT id,verification_status FROM hosts WHERE slug='kofi-bills'""").fetchall()
                == [('host:kofi-bills', 'verified')], 'The verified host profile differs')
        if verify_listing(db):
            return False
        require(not db.execute("""SELECT 1 FROM party_submissions WHERE event_slug=? OR id=?
            UNION ALL SELECT 1 FROM curated_event_records WHERE submission_id=? OR (starts_at=? AND lower(venue)=lower(?))
            UNION ALL SELECT 1 FROM orders WHERE event_slug=?
            UNION ALL SELECT 1 FROM inventory_reservations WHERE event_slug=?
            UNION ALL SELECT 1 FROM event_registrations WHERE event_slug=? LIMIT 1""",
            (SLUG, SUBMISSION, SUBMISSION, START, VENUE, SLUG, SLUG, SLUG)).fetchone(),
            'Existing event, draft or admissions need review')
        # An end_pending listing uses the start for its non-null internal end bound.
        db.execute("""INSERT INTO curated_event_records (
            id,submission_id,slug,title,venue,area,starts_at,ends_at,vibe,price_from_minor,capacity,
            sales_open_at,sales_close_at,venue_map_url,age_restriction,lineup,event_state,is_test_event,
            schedule_status,is_verified,image_url,curation_note,tagline,status,published_at,created_at,updated_at
            ) VALUES (?,?,?,?,?,?,?,?,'Late night',0,250,?,?,?,?,'Curated by Yorkeway','on_sale',0,
            'end_pending',1,?,?,?,'published',?,?,?)""",
            ('event:' + SLUG, SUBMISSION, SLUG, TITLE, VENUE, AREA, START, START, now, START, MAP,
             'Confirm entry requirements with the organiser', IMAGE, NOTE,
             'You still know the words. All of them.', now, now, now))
        db.execute("""INSERT INTO event_ticket_tiers (
            id,event_slug,code,name,description,price_minor,admissions_per_unit,capacity_admissions,
            max_units_per_order,status,sales_open_at,sales_close_at,sort_order,created_at,updated_at)
            VALUES (?,?,'general','General admission','One guest',20000,1,200,10,'available',?,?,0,?,?)""",
            (SLUG + ':general', SLUG, now, START, now, now))
        db.execute("""INSERT INTO event_registration_settings (event_slug,mode,capacity,max_party_size,
            approval_required,room_access,accepting,closes_at,updated_at)
            VALUES (?,'rsvp',50,1,0,1,1,?,?)""", (SLUG, START, now))
        db.execute("""INSERT INTO curation_audit_events (id,submission_id,action,to_status,note,actor,created_at)
            VALUES (?,?,'publish','published',?,?,?)""",
            (AUDIT, SUBMISSION, 'First 50 single RSVPs free, then 200 admissions at GHS 200 plus the booking fee.',
             ACTOR, now))
        require(verify_listing(db), 'Published data differs')
        return True


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def get(origin, route, binary=False):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    request = urllib.request.Request(origin + route, headers={
        'Host': HOST, 'User-Agent': 'BeCoreTicketsHealth/1.0', 'Cache-Control': 'no-cache',
    }, method='GET')
    limit = 2 * 1024 * 1024
    with opener.open(request, timeout=10) as response:
        body = response.read(limit + 1)
        require(response.status == 200 and len(body) <= limit, 'Unexpected verification response')
    return body if binary else body.decode()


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



def verify_art_and_fee(origin):
    require(hashlib.sha256(get(origin, IMAGE, True)).hexdigest() == DIGEST, 'Flyer differs')
    require(json.loads(get(origin, '/api/config/booking-fee?event=' + SLUG)).get('percentage') == 5,
            'The booking fee differs')


def verify_public(origin):
    for attempt in range(8):
        catalogue = json.loads(get(origin, '/api/public/events?listing=' + SLUG))
        matches = [e for e in catalogue['events'] if e['slug'] == SLUG]
        screens = [s for s in catalogue['screens'] if s['event']['slug'] == SLUG]
        if matches and screens:
            break
        time.sleep(5)
    require(len(matches) == len(screens) == 1, 'Expected exactly one public listing')
    event, screen = matches[0], screens[0]
    require(event['title'] == TITLE and event['image'] == IMAGE and event['startsAt'] == START
            and event['venue'] == VENUE and event['area'] == AREA and event['scheduleStatus'] == 'end_pending'
            and [h['slug'] for h in screen['hosts']] == ['kofi-bills'], 'Public event details differ')
    if event['registrationMode'] == 'rsvp':
        require(event['registrationOpen'] and event['priceFromMinor'] == 0 and not event['ticketsAvailable']
                and screen['registration']['maxPartySize'] == 1 and not screen['registration']['approvalRequired'],
                'Expected free single-guest registration')
    else:
        require(event['registrationMode'] == 'paid' and event['priceFromMinor'] == 20000
                and not event['registrationOpen'], 'Expected paid admission')
    return event['registrationMode']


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
        verify_art_and_fee(LOCAL_ORIGIN)
        verify_art_and_fee(PUBLIC_ORIGIN)
        private_file(DATABASE, user.pw_uid, 'Expected the private Tickets database')
        os.setgroups([])
        os.setgid(user.pw_gid)
        os.setuid(user.pw_uid)
        now = datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
        with closing(sqlite3.connect(DATABASE.as_uri() + '?mode=rw', uri=True, timeout=8)) as db:
            db.execute('PRAGMA foreign_keys=ON')
            changed = publish(db, now)
        print(json.dumps(dict(slug=SLUG, newPublication=changed, free=50, paid=200, capacity=250,
                              priceMinor=20000, revision=args.revision)), flush=True)
        verify_health(args.revision)
        verify_public(LOCAL_ORIGIN)
        print(json.dumps(dict(verified=True, mode=verify_public(PUBLIC_ORIGIN), paymentRequests=0)), flush=True)


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, KeyError, sqlite3.Error, subprocess.SubprocessError) as error:
        raise SystemExit(f'Shuko publication stopped. {error}') from None
