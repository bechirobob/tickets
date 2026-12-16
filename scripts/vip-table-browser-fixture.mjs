// Only consumed by the local D1 browser fixtures. Keep existing generic tiers intact.
export function vipTableBrowserFixture({ start, end, stamp, isTestEvent = 0 }) {
  return `
INSERT OR REPLACE INTO curated_event_records(id,submission_id,slug,title,venue,area,starts_at,ends_at,vibe,price_from_minor,capacity,age_restriction,lineup,image_url,curation_note,status,created_at,updated_at,is_test_event,schedule_status,event_state)
VALUES('vip-table-browser','vip-table-browser','vip-table-browser','VIP table browser fixture','Test Venue','Accra','${start}','${end}','Night',12000,500,'18+','Test DJ','/events/the-weekend-braai.jpeg','Isolated local VIP table presentation fixture.','published','${stamp}','${stamp}',${isTestEvent},'confirmed','on_sale');
INSERT OR REPLACE INTO event_registration_settings(event_slug,mode,capacity,max_party_size,updated_at) VALUES('vip-table-browser','paid',500,6,'${stamp}');
INSERT OR REPLACE INTO event_ticket_tiers(id,event_slug,code,name,description,price_minor,admissions_per_unit,capacity_admissions,max_units_per_order,status,sort_order,created_at,updated_at,room_badge) VALUES
  ('vip-table-browser-general','vip-table-browser','general','General admission','Standing entry',12000,1,100,6,'available',0,'${stamp}','${stamp}',NULL),
  ('vip-table-browser-generic','vip-table-browser','table','Table for 4','Standard table seating',50000,4,40,2,'available',1,'${stamp}','${stamp}',NULL),
  ('vip-table-browser-3','vip-table-browser','vip-3','Garden booth','Minimum Spend, Admits 3',800000,3,30,1,'available',2,'${stamp}','${stamp}','VIP'),
  ('vip-table-browser-5','vip-table-browser','vip-5','VIP lounge table','Minimum spend. Admits 5. Reserved terrace seating.',1000000,5,50,1,'available',3,'${stamp}','${stamp}','VIP'),
  ('vip-table-browser-6','vip-table-browser','vip-6','Balcony booth','Minimum spend. Admits 2',1500000,6,60,1,'available',4,'${stamp}','${stamp}','VIP'),
  ('vip-table-browser-7','vip-table-browser','vip-7','VIP upper table','Minimum spend. Admits 7',2000000,7,70,1,'available',5,'${stamp}','${stamp}','VIP');`;
}