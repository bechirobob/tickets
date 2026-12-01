// Populate local D1 with the normal listing fixture before adding badge cases.
import "./prepare-shuko-flyer-fixture.mjs";
import { execFileSync } from "node:child_process";

const start = new Date(Date.now() + 7 * 86_400_000).toISOString();
const end = new Date(Date.now() + 8 * 86_400_000).toISOString();
execFileSync("npx", ["--no-install", "wrangler", "d1", "execute", "DB", "--local", "--persist-to", ".wrangler/state", "--command", `
  INSERT INTO event_ticket_tiers (
    id,event_slug,code,name,description,price_minor,admissions_per_unit,capacity_admissions,
    max_units_per_order,status,sort_order,room_badge,is_table,created_at,updated_at
  ) VALUES
    ('badge-table','shuko-clubhouse','table-for-3','Table for 3','Three admissions',400000,3,3,1,'available',1,NULL,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
    ('badge-booth','shuko-clubhouse','back-booth','Back booth','Custom table',500000,4,4,1,'available',2,NULL,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
    ('badge-guest','shuko-clubhouse','guest-vip','Guest pass','One admission',30000,1,1,1,'available',3,'VIP',0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
    ('badge-bundle','shuko-clubhouse','bundle-for-3','3-ticket bundle','Three tickets',50000,3,3,1,'available',4,NULL,0,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP);
  UPDATE curated_event_records SET starts_at='${start}', ends_at='${end}', sales_open_at=NULL,
    sales_close_at='${start}',is_test_event=0,schedule_status='confirmed',
    status='published',event_state='on_sale' WHERE slug='after-dark-osu';
  UPDATE event_ticket_tiers SET status='available', sales_open_at=NULL, sales_close_at='${start}'
    WHERE event_slug='after-dark-osu';
`], { stdio: "inherit" });
