import {readFileSync,writeFileSync} from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const slug="shuko-clubhouse-2000s-night", now=new Date().toISOString(), token=randomBytes(32).toString('base64url');
const hash=(s,format='hex')=>createHash('sha256').update(s).digest(format);
const base=readFileSync('.wrangler/operations-fixture.sql','utf8').split('\n');
let sql=base.filter((line,i)=>line.startsWith("VALUES('rsvp-browser','rsvp-browser','rsvp-browser'")||base[i+1]?.startsWith("VALUES('rsvp-browser','rsvp-browser','rsvp-browser'")).join('\n').replaceAll("rsvp-browser",slug).replace('RSVP browser gathering','Shuko Clubhouse 2000s Night');
if(!sql.includes(slug))throw Error('missing isolated event');
sql+=`
INSERT INTO staff_accounts(id,normalized_email,display_name,role,password_hash,password_salt,password_iterations,must_change_password,status,password_changed_at,created_at,created_by,updated_at) VALUES ('gate-demo','door@example.com','Gate One','gate','test','test',1,0,'active','${now}','${now}','fixture','${now}');
INSERT INTO staff_sessions(id,account_id,token_hash,expires_at,created_at,last_seen_at) VALUES('gate-demo-session','gate-demo','${hash(token,'base64url')}','${new Date(Date.now()+7200000).toISOString()}','${now}','${now}');
INSERT INTO staff_event_assignments(account_id,event_slug,assigned_by,assigned_at) VALUES('gate-demo','${slug}','operations-audit','${now}');`;
for(const k of 'ABCDEFGHJKLMNPQRSTUVWXYZ'){
const event=k==='C'?'rsvp-browser':slug;
sql+=`
INSERT INTO orders(id,reference,event_slug,ticket_type,quantity,face_amount_minor,booking_fee_minor,total_amount_minor,currency,customer_email,customer_phone,customer_name,payment_channel,status,created_at,paid_at) VALUES('gate-${k}','GATE-${k}','${event}','general',1,20000,900,20900,'GHS','guest@example.com','233000000000','Demo Guest ${k}','mobile_money:mtn','${k==='D'?'pending':'paid'}','${now}','${now}');
INSERT INTO tickets(id,order_id,event_slug,ticket_type,qr_token_hash,status,issued_at) VALUES('demo-${k}','gate-${k}','${event}','general','${hash(k.repeat(16))}','${k==='E'?'expired':'issued'}','${now}');`;
}
writeFileSync('.wrangler/gate.sql',sql,{mode:0o600});
execFileSync('npx',['wrangler','d1','execute','DB','--local','--persist-to','.wrangler/state','--file','.wrangler/gate.sql'],{stdio:'inherit'});
writeFileSync('.wrangler/gate.json',JSON.stringify({token,slug}),{mode:0o600});
