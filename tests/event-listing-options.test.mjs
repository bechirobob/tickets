import assert from 'node:assert/strict';
import { readdirSync,readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { readEventSchedule,unlistedEnd } from '../lib/event-listing.ts';

test('a blank end is an overnight staff window, not a public closing time', () => {
  const start = '2027-01-16T21:00';
  const open = readEventSchedule(start,'');
  assert.deepEqual(open,{startsAt:'2027-01-16T21:00:00.000Z',endsAt:'2027-01-17T06:00:00.000Z',openEnded:true});
  assert.ok(unlistedEnd(Date.parse(open.startsAt)) > Date.parse('2027-01-17T05:30:00Z'));
  assert.equal(readEventSchedule(start,'2027-01-17T01:00').openEnded,false);
  assert.throws(()=>readEventSchedule(start,start),/after the start/);
  assert.throws(()=>readEventSchedule(start,'not a date'),/after the start/);
});

test('migration preserves older events and announcement mode blocks commerce and entry at the database', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const dir = new URL('../drizzle/', import.meta.url);
    const execute = file => db.exec(readFileSync(new URL(file,dir),'utf8'));
    for(const file of readdirSync(dir).filter(file=>file.endsWith('.sql') && file < '0074').sort()) execute(file);
    const before = db.prepare('SELECT slug, starts_at, ends_at, schedule_status FROM curated_event_records ORDER BY slug').all();
    execute('0074_event_listing_options.sql');
    assert.deepEqual(db.prepare('SELECT slug, starts_at, ends_at, schedule_status FROM curated_event_records ORDER BY slug').all(),before);
    assert.ok(db.prepare('SELECT 1 FROM curated_event_records WHERE announcement_only<>0 OR open_ended<>0').all().length===0);
    db.exec(`INSERT INTO curated_event_records(id, submission_id, slug, title, venue, area, starts_at, ends_at, vibe, price_from_minor,capacity,image_url,curation_note,status,created_at,updated_at,announcement_only,open_ended,schedule_status)
      VALUES ('test-options','test-options','test-options','Fixture','Venue','Osu','2027-01-16T21:00:00Z','2027-01-17T06:00:00Z','Late night',0,0,'/fixture.webp','Fixture','published','2027-01-01','2027-01-01',1,1,'end_pending')`);
    assert.throws(()=>db.exec("UPDATE curated_event_records SET schedule_status='confirmed' WHERE slug='test-options'"),/CHECK constraint/);
    for(const table of ['orders','event_registrations','guest_entries','event_ticket_tiers']) {
      assert.throws(()=>db.exec(`INSERT INTO ${table}(event_slug) VALUES ('test-options')`),/announcement only|before creating inventory/);
    }
    db.exec("UPDATE curated_event_records SET announcement_only=0, schedule_status='confirmed' WHERE slug='test-options'");
    db.exec(`INSERT INTO event_ticket_tiers(id,event_slug,code,name,description,price_minor,admissions_per_unit,capacity_admissions,max_units_per_order,status,created_at,updated_at)
      VALUES ('test-options-tier','test-options','general','General','One admission',10000,1,50,5,'available','2027-01-01','2027-01-01')`);
    assert.equal(db.prepare("SELECT capacity_admissions AS capacity FROM event_ticket_tiers WHERE id='test-options-tier'").get().capacity,50);
  } finally { db.close(); }
});
