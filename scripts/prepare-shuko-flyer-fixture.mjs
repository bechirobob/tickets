// Only writes to the isolated local D1 used by the browser Worker.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const stamp = new Date().toISOString();
const start = new Date(Date.now() + 86_400_000).toISOString();
const end = new Date(Date.now() + 100_800_000).toISOString();
const slug = "shuko-clubhouse";
mkdirSync(".wrangler", { recursive: true });
const file = ".wrangler/shuko-flyer-fixture.sql";
writeFileSync(file, `
INSERT INTO party_submissions (id,organizer_name,contact_name,contact_email,contact_phone,title,concept,venue_name,area,starts_at,ends_at,vibe,lineup,capacity,price_from_minor,age_restriction,status,created_at,updated_at)
VALUES ('shuko-flyer-fixture','Fixture Host','Fixture Contact','shuko-flyer@example.com','233000000000','Shuko Clubhouse','Isolated flyer-release fixture','Shuko Bar & Lounge','Accra','${start}','${end}','Night','Fixture DJ',10,20000,'18+','in_review','${stamp}','${stamp}');
INSERT INTO curated_event_records (id,submission_id,slug,title,venue,area,starts_at,ends_at,vibe,price_from_minor,capacity,age_restriction,lineup,image_url,curation_note,status,created_at,updated_at,is_test_event,schedule_status,event_state)
VALUES ('shuko-flyer-fixture','shuko-flyer-fixture','${slug}','Shuko Clubhouse','Shuko Bar & Lounge','Accra','${start}','${end}','Night',20000,10,'18+','Fixture DJ','/announcements/shuko-clubhouse.webp','Isolated flyer-release fixture','published','${stamp}','${stamp}',0,'confirmed','on_sale');
INSERT INTO event_registration_settings (event_slug,mode,capacity,max_party_size,accepting,updated_at)
VALUES ('${slug}','paid',10,2,1,'${stamp}');
INSERT INTO event_ticket_tiers (id,event_slug,code,name,description,price_minor,admissions_per_unit,capacity_admissions,max_units_per_order,status,sort_order,created_at,updated_at)
VALUES ('shuko-flyer-fixture-single','${slug}','single','Single','A single admission',20000,1,10,2,'available',0,'${stamp}','${stamp}');
`);
execFileSync("npx", ["--no-install", "wrangler", "d1", "execute", "DB", "--local", "--persist-to", ".wrangler/state", "--file", file], { stdio: "inherit" });
