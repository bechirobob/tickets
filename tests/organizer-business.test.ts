import {GET as hostTools, POST as changeHostTools} from "../app/api/organizer/tools/route";
import { GET as analytics } from '../app/api/organizer/analytics/route';
import { GET as legacyWorkspace } from '../app/api/organizer/workspace/route';
import { GET as assistantEvents } from '../app/api/organizer/assistant/events/route';
import { POST as assistant } from '../app/api/organizer/assistant/route';
import { GET as hostReport } from '../app/api/organizer/reports/route';
import { GET as adminEvents } from '../app/api/admin/events/route';
import { GET as adminAccounts } from '../app/api/admin/accounts/route';
import { GET as adminOrders } from '../app/api/admin/orders/route';
import { GET as adminOperations } from '../app/api/admin/operations/route';
import { GET as registrations } from '../app/api/admin/registrations/route';
import { GET as campaigns } from '../app/api/admin/campaigns/route';
import { saveOrganizerTier } from '../lib/organizer-inventory';
import { GET as workspaceSession } from '../app/api/admin/workspace/route';
import {env} from 'cloudflare:test';
import {describe,it,expect,vi,afterEach} from 'vitest';
import {adminCookieHeader,createStaffSession,readAdminSession} from '../lib/admin-session';
import {GET,POST} from '../app/api/organizer/business/route';
import {POST as checkout} from '../app/api/payments/initialize/route';
import {createCoupon,couponQuote,managePromoter,promoterReport} from '../lib/organizer-promotions';
import {issueComplimentary,duplicateEvent,saveQuestion,saveDraft} from '../lib/organizer-events';
import {inviteTeam,resendTeamInvite,readTeam,inspectTeamInvite,acceptTeamInvite,revokeTeam} from '../lib/organizer-team';
import {readGuests,guestDetails,readMoney,readAudience,listOrganizerEvents} from '../lib/organizer-records';
import {fulfillVerifiedPayment,deliverOrderConfirmationByReference} from '../lib/payment-operations';
import {retryFailedDeliveries} from '../lib/email-delivery';
import {parseComplimentaryCsv} from '../lib/complimentary-csv';
import {readHostSummary} from '../lib/host-summary';
import {PASSWORD_ITERATIONS} from '../lib/staff-password-policy';
const origin='https://tickets.becoreops.com',now=()=>new Date().toISOString(),future=(days=10)=>new Date(Date.now()+days*86400000).toISOString();
const password={password:'TeamPassword1234',passwordProof:'XTlKa_gLf3KD0M8mv-ZrlYn-p7YiT-JYfq52B4UNCVI',passwordSalt:'AAECAwQFBgcICQoLDA0ODw',passwordIterations:PASSWORD_ITERATIONS};
async function staff(role='organizer'){
 const id=crypto.randomUUID(),email=`${id}@example.com`,at=now();
 await env.DB.prepare(`INSERT INTO staff_accounts(id,normalized_email,display_name,role,password_hash,password_salt,password_iterations,must_change_password,status,password_changed_at,created_at,created_by,updated_at) VALUES (?,?,'Suite host',?,'test','test',600000,0,'active',?,?,'test',?)`).bind(id,email,role,at,at,at).run();
 const cookie=adminCookieHeader(await createStaffSession(env.DB,{id}));return {id,email,cookie,session:(await readAdminSession(cookie,env.DB))!};
}
async function fixture(capacity=20){const host=await staff(),slug=`suite-${crypto.randomUUID()}`,tier=`${slug}-general`,at=now();await env.DB.batch([
 env.DB.prepare(`INSERT INTO curated_event_records(id,submission_id,slug,title,venue,area,starts_at,ends_at,vibe,price_from_minor,capacity,image_url,curation_note,status,created_at,updated_at,organizer_owner_id) VALUES (?,?,?,'Suite event','Venue','Accra',?,?,'Late night',10000,?,'/test.jpg','A special event for testing the organizer suite.','published',?,?,?)`).bind(slug,slug,slug,future(),future(11),capacity,at,at,host.id),
 env.DB.prepare(`INSERT INTO event_ticket_tiers(id,event_slug,code,name,description,price_minor,admissions_per_unit,capacity_admissions,max_units_per_order,status,created_at,updated_at) VALUES (?,?,'general','General','One admission',10000,1,?,10,'available',?,?)`).bind(tier,slug,capacity,at,at),
 env.DB.prepare(`INSERT INTO staff_event_assignments(account_id,event_slug,assigned_by,assigned_at) VALUES (?,?,?,?)`).bind(host.id,slug,host.id,at),
 env.DB.prepare(`INSERT INTO event_registration_settings(event_slug,mode,capacity,updated_at) VALUES (?,'paid',?,?)`).bind(slug,capacity,at),
 ]);return {...host,slug,tier};}
function req(cookie:string,section:string,slug:string,extra=''){return new Request(`${origin}/api/organizer/business?section=${section}&event=${slug}&${extra}`,{headers:{cookie}});}
const comp=(f:Awaited<ReturnType<typeof fixture>>,extra:object={})=>({action:'complimentary',eventSlug:f.slug,tierId:f.tier,name:'Ama Guest',email:'ama@example.com',quantity:2,mutationId:crypto.randomUUID(),...extra});
async function coupon(f:Awaited<ReturnType<typeof fixture>>,extra:object={}){return createCoupon(env.DB,f.session,{eventSlug:f.slug,code:'WELCOME',kind:'percent',value:1000,maxUses:1,startsAt:new Date(Date.now()-60000).toISOString(),expiresAt:future(),...extra});}
function mockPayment(){vi.spyOn(globalThis,'fetch').mockImplementation(async(_url,init)=>{const b=JSON.parse(String(init?.body??'{}'));return Response.json({id:'mail',status:true,data:{reference:b.reference,status:'pay_offline'}});});}
async function buy(f:Awaited<ReturnType<typeof fixture>>,email:string,extra:object={}){const r=await checkout(new Request(`${origin}/api/payments/initialize`,{method:'POST',headers:{origin,'content-type':'application/json','idempotency-key':crypto.randomUUID()},body:JSON.stringify({eventSlug:f.slug,ticketTierId:'general',quantity:1,email,phone:'233200000000',fullName:'Buyer',acceptedPolicies:true,network:'mtn',couponCode:'WELCOME',...extra})}));return {r,data:await r.json() as {reference:string;error?:string}};}
afterEach(()=>vi.restoreAllMocks());
describe('organizer business suite',()=>{
 it('keeps platform fees owner-only in money, analytics, workspace and CSV without altering settlement obligations',async()=>{
  const f=await fixture(),other=await fixture(),owner=await staff('owner'),stamp=now();
  await env.DB.prepare(`INSERT INTO event_ticket_tiers(id,event_slug,code,name,description,price_minor,admissions_per_unit,capacity_admissions,max_units_per_order,status,created_at,updated_at) VALUES (?,?,'vip','VIP','One admission',203,1,20,10,'available',?,?)`).bind(`${f.slug}-vip`,f.slug,stamp,stamp).run();
  for(const [suffix,face,fee,refund] of [['partial',101,9,5],['full',203,17,220],['paid',307,23,0]] as const){
   await env.DB.prepare(`INSERT INTO orders(id,reference,event_slug,ticket_type,ticket_tier_id,quantity,face_amount_minor,booking_fee_minor,total_amount_minor,currency,customer_email,customer_phone,payment_channel,status,refunded_amount_minor,created_at,paid_at) VALUES(?,?,?,'general',?,1,?,?,?,'GHS','finance@example.com','','card','paid',?,?,?)`).bind(`${f.slug}-${suffix}`,`BCT-${f.slug}-${suffix}`,f.slug,suffix==='full'?`${f.slug}-vip`:f.tier,face,fee,face+fee,refund,stamp,stamp).run();
  }
  for(const event of [f,other])await env.DB.prepare(`INSERT INTO event_settlements(id,run_id,event_slug,period_start,period_end,gross_minor,booking_fees_minor,refunds_minor,net_ticket_sales_minor,currency,status,created_at) VALUES(?,?,?,?,?,611,49,225,386,'GHS','ready',?)`).bind(`${event.slug}-settlement`,'test',event.slug,stamp,stamp,stamp).run();
  await env.DB.prepare(`INSERT INTO payout_transfers(id,settlement_id,event_slug,payout_account_id,reference,amount_minor,currency,status,initiated_by,created_at,updated_at) VALUES(?,?,?,'test-account',?,386,'GHS','success','test',?,?)`).bind(`${f.slug}-transfer`,`${f.slug}-settlement`,f.slug,`${f.slug}-ref`,stamp,stamp).run();
  const before=await env.DB.prepare('SELECT * FROM event_settlements WHERE event_slug=?').bind(f.slug).all();
  const hostMoney=await readMoney(env.DB,f.session,'all');
  expect(hostMoney.financialScope).toBe('tickets');
  expect(hostMoney.totals).toMatchObject({collectedMinor:611,faceMinor:611,refundsMinor:208,ticketRefundsMinor:208});
  expect(hostMoney.totals).not.toHaveProperty('feesMinor');
  expect(hostMoney.payoutTotals).toMatchObject({paidMinor:386,pendingMinor:0});
  expect(hostMoney.transfers).toEqual(expect.arrayContaining([expect.objectContaining({amountMinor:386,currency:'GHS',status:'success'})]));
  expect(hostMoney.statements).toHaveLength(1);
  expect(hostMoney.statements[0]).toMatchObject({grossMinor:611,refundsMinor:225,netMinor:386,currency:'GHS'});
  expect(hostMoney.statements[0]).not.toHaveProperty('feesMinor');
  expect(JSON.stringify(hostMoney)).not.toContain(other.slug);
  const ownerMoney=await readMoney(env.DB,owner.session,f.slug);
  expect(ownerMoney.totals).toMatchObject({collectedMinor:660,feesMinor:49,refundsMinor:225});
  expect(ownerMoney.statements[0]).toMatchObject({grossMinor:611,feesMinor:49,refundsMinor:225,netMinor:386});
  for(const person of [f,owner]){
   const isOwner=person===owner;
   const guestList=await readGuests(env.DB,person.session,f.slug,new URLSearchParams('show=1'));
   expect(guestList.rows.reduce((sum,row)=>sum+Number(row.amountMinor),0)).toBe(isOwner?660:611);
   const detail=await guestDetails(env.DB,person.session,f.slug,'order',`${f.slug}-paid`);
   expect(detail.record.amountMinor).toBe(isOwner?330:307);
   expect(detail.financialScope).toBe(isOwner?'platform':'tickets');expect(detail.canRequestRefund).toBe(true);
   const audience=await (await GET(req(person.cookie,'audience_history',f.slug,'email=finance%40example.com'))).json() as {rows:{amountMinor:number}[]};
   expect(audience.rows.reduce((sum,row)=>sum+row.amountMinor,0)).toBe(isOwner?660:611);

   const csv=await (await GET(req(person.cookie,'money',f.slug,'format=csv'))).text();
   expect(csv.includes('Fees (GHS minor)')).toBe(isOwner);
   expect(csv).not.toContain(other.slug);
   const workspace=await (await legacyWorkspace(new Request(`${origin}/api/organizer/workspace?event=${f.slug}`,{headers:{cookie:person.cookie}}))).json() as {settlements:Record<string,unknown>[]};
   expect(Object.hasOwn(workspace.settlements[0],'bookingFeesMinor')).toBe(isOwner);
   expect(workspace.settlements[0]).toMatchObject({grossMinor:611,refundsMinor:225,netTicketSalesMinor:386});
   const report=await (await analytics(new Request(`${origin}/api/organizer/analytics?eventSlug=${f.slug}&range=all`,{headers:{cookie:person.cookie}}))).json() as {overview:Record<string,unknown>;salesTrend:{revenueMinor:number}[];ticketTiers:{revenueMinor:number}[];paymentMethods:{revenueMinor:number}[];promoters:{revenueMinor:number}[]};
   expect(Object.hasOwn(report.overview,'bookingFeesMinor')).toBe(isOwner);
   expect(report.overview).toMatchObject({revenueMinor:isOwner?660:611,refundsMinor:isOwner?225:208});
   for(const rows of [report.salesTrend,report.ticketTiers,report.paymentMethods,report.promoters])expect(rows.reduce((sum,row)=>sum+row.revenueMinor,0)).toBe(isOwner?660:611);
   const analyticsCsv=await (await analytics(new Request(`${origin}/api/organizer/analytics?eventSlug=${f.slug}&range=all&format=csv`,{headers:{cookie:person.cookie}}))).text();
   expect(analyticsCsv.includes('Booking fees')).toBe(isOwner);
  }
  expect((await env.DB.prepare('SELECT * FROM event_settlements WHERE event_slug=?').bind(f.slug).all()).results).toEqual(before.results);
  await env.DB.prepare('UPDATE orders SET face_amount_minor=0,booking_fee_minor=total_amount_minor WHERE id=?').bind(`${f.slug}-paid`).run();
  const zeroFace=await guestDetails(env.DB,f.session,f.slug,'order',`${f.slug}-paid`);
  expect(zeroFace.record.amountMinor).toBe(0);expect(zeroFace.canRequestRefund).toBe(true);
 });

 it('sends only role-scoped ticket sales to the event assistant model',async()=>{
  const f=await fixture(),owner=await staff('owner'),stamp=now();
  await env.DB.prepare(`INSERT INTO orders(id,reference,event_slug,ticket_type,ticket_tier_id,quantity,face_amount_minor,booking_fee_minor,total_amount_minor,currency,customer_email,customer_phone,payment_channel,status,created_at,paid_at) VALUES(?,?,?,'general',?,1,10000,1250,11250,'GHS','assistant@example.com','','card','paid',?,?)`).bind(`${f.slug}-order`,`BCT-${f.slug}`,f.slug,f.tier,stamp,stamp).run();
  const previous={key:env.OPENAI_API_KEY,cost:env.AI_COST_CONTROL_REQUIRED,gateway:env.OPENAI_GATEWAY_BASE_URL};
  env.OPENAI_API_KEY='test-only-key';env.AI_COST_CONTROL_REQUIRED='false';env.OPENAI_GATEWAY_BASE_URL='';
  const transport=vi.spyOn(globalThis,'fetch').mockImplementation(async()=>new Response(JSON.stringify({output:[{type:'message',content:[{type:'output_text',text:'Test answer'}]}]}),{status:200}));
  try {
   for(const person of [f,owner]){
    const response=await assistant(new Request(`${origin}/api/organizer/assistant`,{method:'POST',headers:{origin,cookie:person.cookie,'content-type':'application/json'},body:JSON.stringify({eventSlug:f.slug,message:'What are my ticket sales?'})}));
    expect(response.status).toBe(200);
    const body=JSON.parse(String(transport.mock.calls.at(-1)?.[1]?.body)) as {input:string};
    const context=JSON.parse(body.input.split('\n')[1]) as {event:Record<string,unknown>};
    if(person===owner){expect(context.event.grossCollected).toMatch(/112\.50/u);expect(context.event).not.toHaveProperty('ticketSales');}
    else {expect(context.event.ticketSales).toMatch(/100\.00/u);expect(context.event).not.toHaveProperty('grossCollected');expect(body.input).not.toMatch(/112\.50|12\.50/u);}
   }
  } finally {env.OPENAI_API_KEY=previous.key;env.AI_COST_CONTROL_REQUIRED=previous.cost;env.OPENAI_GATEWAY_BASE_URL=previous.gateway;}
 });

 it('requires an explicit event assignment across every host report, even when a submission repeats their email',async()=>{
  const a=await fixture(),b=await fixture(),owner=await staff('owner'),stamp=now();
  await env.DB.prepare(`INSERT INTO party_submissions(id,organizer_name,contact_name,contact_email,contact_phone,title,concept,venue_name,area,starts_at,ends_at,vibe,lineup,capacity,price_from_minor,age_restriction,status,event_slug,created_at,updated_at) VALUES (?,'Another host','Contact',?,'123','Private other event','Other private concept','Venue','Accra',?,?,'Late night','DJ',20,10000,'18+','published',?,?,?)`).bind(b.slug,a.email,future(),future(11),b.slug,stamp,stamp).run();
  const read=(path:string,cookie=a.cookie)=>new Request(`${origin}${path}`,{headers:{cookie}});
  for(const [handler,path] of [
    [analytics,`/api/organizer/analytics?eventSlug=${b.slug}`],
    [legacyWorkspace,`/api/organizer/workspace?event=${b.slug}`],
    [hostReport,`/api/organizer/reports?eventSlug=${b.slug}`],
    [registrations,`/api/admin/registrations?eventSlug=${b.slug}`],
    [campaigns,`/api/admin/campaigns?eventSlug=${b.slug}`],
  ] as const)expect((await handler(read(path))).status,path).toBe(403);
  for(const [handler,path] of [[analytics,'/api/organizer/analytics'],[legacyWorkspace,'/api/organizer/workspace'],[assistantEvents,'/api/organizer/assistant/events']] as const){
    const response=await handler(read(path));expect(response.status,path).toBe(200);const data=await response.json();expect(JSON.stringify(data),path).not.toContain(b.slug);expect(JSON.stringify(data),path).toContain(a.slug);
  }
  expect(await (await GET(req(a.cookie,'submissions','all'))).text()).not.toContain(b.slug);
  const ask=await assistant(new Request(`${origin}/api/organizer/assistant`,{method:'POST',headers:{origin,cookie:a.cookie,'content-type':'application/json'},body:JSON.stringify({eventSlug:b.slug,message:'Show me the private sales and guests'})}));expect(ask.status).toBe(403);
  for(const handler of [adminEvents,adminAccounts,adminOrders,adminOperations])expect((await handler(read('/api/admin/private'))).status).toBe(403);
  const all=await (await GET(req(owner.cookie,'events','all'))).text();expect(all).toContain(a.slug);expect(all).toContain(b.slug);
  // Grant and revoke using explicit membership; matching email must not keep access alive.
  await env.DB.prepare('INSERT INTO staff_event_assignments(account_id,event_slug,assigned_by,assigned_at) VALUES(?,?,?,?)').bind(a.id,b.slug,owner.id,stamp).run();
  expect((await GET(req(a.cookie,'tickets',b.slug))).status).toBe(200);
  await env.DB.prepare('DELETE FROM staff_event_assignments WHERE account_id=? AND event_slug=?').bind(a.id,b.slug).run();
  expect((await GET(req(a.cookie,'tickets',b.slug))).status).toBe(403);
  expect((await hostReport(read(`/api/organizer/reports?eventSlug=${b.slug}`))).status).toBe(403);
  await env.DB.prepare('DELETE FROM staff_event_assignments WHERE account_id=? AND event_slug=?').bind(a.id,a.slug).run();
  expect((await GET(req(a.cookie,'tickets',a.slug))).status).toBe(403);
  expect((await hostReport(read(`/api/organizer/reports?eventSlug=${a.slug}`))).status).toBe(403);
 });

 async function tierEdit(f: Awaited<ReturnType<typeof fixture>>, extra: object = {}) {
  const response = await GET(req(f.cookie,'tickets',f.slug));
  const {tiers} = await response.json() as {tiers: Record<string,unknown>[]};
  return {action:'ticket_save',eventSlug:f.slug,...tiers[0],...extra};
 }
 it('keeps the same staff session when public pages check the workspace return path',async()=>{
  const f=await fixture();
  for(let i=0;i<3;i++) { const r=await workspaceSession(new Request(`${origin}/api/admin/workspace`,{headers:{cookie:f.cookie}})); expect(await r.json()).toEqual({role:'organizer',returnTo:'/organizer/workspace'});expect(r.headers.get('set-cookie')).toBeNull();expect(r.headers.get('cache-control')).toContain('no-store'); }
  expect((await readAdminSession(f.cookie,env.DB))?.sessionId).toBe(f.session.sessionId);
  expect((await workspaceSession(new Request(`${origin}/api/admin/workspace`))).status).toBe(401);
 });
 it('lets hosts edit their allocation and grade while protecting issued passes and commercial snapshots',async()=>{
  const f=await fixture(10);await issueComplimentary(env.DB,f.session,comp(f));
  const orders=await env.DB.prepare('SELECT ticket_type,quantity,face_amount_minor,total_amount_minor FROM orders WHERE event_slug=?').bind(f.slug).all();
  const passes=await env.DB.prepare('SELECT id,ticket_type,status FROM tickets WHERE event_slug=?').bind(f.slug).all();
  const b=await tierEdit(f,{name:'General release',description:'One admission, updated details',capacity:15,priceMinor:12000});
  await saveOrganizerTier(env.DB,f.session,b);
  expect(await env.DB.prepare('SELECT name,capacity_admissions,price_minor FROM event_ticket_tiers WHERE id=?').bind(f.tier).first()).toEqual({name:'General release',capacity_admissions:15,price_minor:12000});
  expect(await env.DB.prepare('SELECT capacity,price_from_minor FROM curated_event_records WHERE slug=?').bind(f.slug).first()).toEqual({capacity:15,price_from_minor:12000});
  expect((await env.DB.prepare('SELECT ticket_type,quantity,face_amount_minor,total_amount_minor FROM orders WHERE event_slug=?').bind(f.slug).all()).results).toEqual(orders.results);
  expect((await env.DB.prepare('SELECT id,ticket_type,status FROM tickets WHERE event_slug=?').bind(f.slug).all()).results).toEqual(passes.results);
  for(const extra of [{capacity:1},{roomBadge:'VIP'},{admissionsPerUnit:2},{status:'hidden'}])await expect(saveOrganizerTier(env.DB,f.session,await tierEdit(f,extra))).rejects.toThrow();
 });
 it('rejects stale concurrent edits and protects stock held by a checkout',async()=>{
  const f=await fixture(10);await coupon(f);mockPayment();const booking=await buy(f,'held@example.com');expect(booking.r.ok,booking.data.error).toBe(true);
  const body=await tierEdit(f,{capacity:12});
  const results=await Promise.allSettled([saveOrganizerTier(env.DB,f.session,body),saveOrganizerTier(env.DB,f.session,{...body,capacity:14})]);
  expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
  // A live checkout and complimentary issue both count against the same limit.
  await issueComplimentary(env.DB,f.session,comp(f,{quantity:3}));
  await expect(saveOrganizerTier(env.DB,f.session,await tierEdit(f,{capacity:3}))).rejects.toThrow();
  await saveOrganizerTier(env.DB,f.session,await tierEdit(f,{capacity:4}));
  await expect(issueComplimentary(env.DB,f.session,comp(f,{quantity:1,email:'no-space@example.com'}))).rejects.toThrow('capacity');
 });
 it('price edits leave an active checkout payable at its original amount',async()=>{
  const f=await fixture();await coupon(f,{maxUses:3});mockPayment();
  const held=await buy(f,'before@example.com');expect(held.r.ok,held.data.error).toBe(true);
  const before=await env.DB.prepare('SELECT id,face_amount_minor AS face,total_amount_minor AS total,discount_minor AS discount FROM orders WHERE reference=?').bind(held.data.reference).first<{id:string;face:number;total:number;discount:number}>();
  await saveOrganizerTier(env.DB,f.session,await tierEdit(f,{priceMinor:20000}));
  expect(await env.DB.prepare('SELECT id,face_amount_minor AS face,total_amount_minor AS total,discount_minor AS discount FROM orders WHERE reference=?').bind(held.data.reference).first()).toEqual(before);
  const verification={id:10,reference:held.data.reference,status:'success',amount:before!.total,currency:'GHS',paidAt:now(),channel:'mobile_money',gatewayResponse:'Approved',environment:'test' as const};
  expect((await fulfillVerifiedPayment(env.DB,verification)).result).toBe('paid');
  const later=await buy(f,'after@example.com');expect(later.r.ok,later.data.error).toBe(true);
  expect(await env.DB.prepare('SELECT face_amount_minor AS face FROM orders WHERE reference=?').bind(later.data.reference).first()).toEqual({face:18000});
 });
 it('serializes allocation reductions with concurrent issuing',async()=>{
  const f=await fixture(3),edit=await tierEdit(f,{capacity:1});
  const results=await Promise.allSettled([saveOrganizerTier(env.DB,f.session,edit),issueComplimentary(env.DB,f.session,comp(f,{quantity:2}))]);
  expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
  const stock=await env.DB.prepare(`SELECT capacity_admissions AS capacity,(SELECT COALESCE(SUM(admission_count),0) FROM inventory_reservations WHERE ticket_tier_id=t.id AND status='consumed') AS allocated FROM event_ticket_tiers t WHERE id=?`).bind(f.tier).first<{capacity:number;allocated:number}>();
  expect(stock!.allocated).toBeLessThanOrEqual(stock!.capacity);
 });
 it('adds a fresh VIP grade, rejects duplicate codes, and enforces role, event and lifecycle scope',async()=>{
  const f=await fixture(),other=await fixture(),gate=await staff('gate');
  const b={...await tierEdit(f),id:undefined,code:'vip',name:'VIP',description:'Two admissions with concierge',admissionsPerUnit:2,capacity:10,priceMinor:40000,roomBadge:'VIP'};
  await saveOrganizerTier(env.DB,f.session,b);
  await expect(saveOrganizerTier(env.DB,f.session,b)).rejects.toThrow('already in use');
  const send=(cookie:string,body:object,originHeader=origin)=>POST(new Request(`${origin}/api/organizer/business`,{method:'POST',headers:{cookie,origin:originHeader,'content-type':'application/json'},body:JSON.stringify(body)}));
  expect((await send(other.cookie,await tierEdit(f))).status).toBe(403);
  expect((await send(gate.cookie,await tierEdit(f))).status).toBe(403);
  expect((await send(f.cookie,await tierEdit(f),'https://untrusted.example')).status).toBe(403);
  await env.DB.prepare("UPDATE curated_event_records SET event_state='cancelled' WHERE slug=?").bind(f.slug).run();
  expect((await send(f.cookie,await tierEdit(f))).status).toBe(409);
 });

 it('scopes every report and mutation and does not fetch contact lists by default',async()=>{const a=await fixture(),b=await fixture();await issueComplimentary(env.DB,b.session,comp(b,{email:'private@example.com'}));for(const section of ['money','guests','questions','team','promote','tickets'])expect((await GET(req(a.cookie,section,b.slug))).status,section).toBe(403);const guests=await readGuests(env.DB,b.session,b.slug,new URLSearchParams());expect(guests.rows).toEqual([]);const audience=await readAudience(env.DB,a.session,new URLSearchParams({show:'1'}));expect(JSON.stringify(audience)).not.toContain('private@example.com');expect((await GET(req(a.cookie,'events','all'))).status).toBe(200);await expect(issueComplimentary(env.DB,a.session,comp(b))).rejects.toThrow('not assigned');});
 it('excludes expired and failed checkouts from guest lists, counts, search and CSV without deleting payment records',async()=>{
  const f=await fixture(),other=await fixture(),owner=await staff('owner'),stamp=now();
  for(const [event,status] of [[f,'paid'],[f,'payment_pending'],[f,'expired'],[f,'failed'],[other,'paid']] as const){
   await env.DB.prepare(`INSERT INTO orders(id,reference,event_slug,ticket_type,ticket_tier_id,quantity,face_amount_minor,booking_fee_minor,total_amount_minor,currency,customer_name,customer_email,customer_phone,payment_channel,payment_provider,status,created_at) VALUES(?,?,?,'general',?,1,10000,0,10000,'GHS',?,?, '','card','paystack',?,?)`).bind(`${event.slug}-${status}`,`BCT-${event.slug}-${status}`,event.slug,event.tier,`Example ${status}`,`${status}@example.com`,status,stamp).run();
  }
  const rsvpId=`${f.slug}-rsvp`;
  await env.DB.prepare(`INSERT INTO event_registrations(id,event_slug,guest_name,normalized_email,party_size,kind,status,created_at,updated_at) VALUES(?,?,'Example RSVP','rsvp@example.com',1,'rsvp','confirmed',?,?)`).bind(rsvpId,f.slug,stamp,stamp).run();
  for(const person of [f,owner]){
   const list=await readGuests(env.DB,person.session,f.slug,new URLSearchParams({show:'1'}));
   expect(list.rows.map(row=>row.status).sort()).toEqual(['confirmed','paid','payment_pending']);
   expect(list.counts).toMatchObject({records:3,admissions:3});
   for(const status of ['expired','failed']){
    const search=await readGuests(env.DB,person.session,f.slug,new URLSearchParams({q:`${status}@example.com`}));
    expect(search.rows).toEqual([]);expect(search.counts).toMatchObject({records:0,admissions:0});
    const historicalStatus=await readGuests(env.DB,person.session,f.slug,new URLSearchParams({status,show:'1'}));expect(historicalStatus.rows).toEqual([]);expect(historicalStatus.counts).toMatchObject({records:0,admissions:0});
    const detail=await guestDetails(env.DB,person.session,f.slug,'order',`${f.slug}-${status}`);
    expect(detail.record.status).toBe(status);
   }
   const csv=await (await GET(req(person.cookie,'guests',f.slug,'format=csv'))).text();
   expect(csv).toContain('rsvp@example.com');expect(csv).toContain('paid@example.com');
   expect(csv).not.toContain('expired@example.com');expect(csv).not.toContain('failed@example.com');expect(csv).not.toContain(other.slug);
  }
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE event_slug=? AND status IN ('expired','failed')").bind(f.slug).first()).toEqual({n:2});
 });
 it('reserves complimentary admissions once under retry and capacity races, including queued confirmations',async()=>{const f=await fixture(3),body=comp(f);const results=await Promise.all([issueComplimentary(env.DB,f.session,body),issueComplimentary(env.DB,f.session,body)]);expect(results[0].reference).toBe(results[1].reference);await expect(issueComplimentary(env.DB,f.session,comp(f,{email:'second@example.com'}))).rejects.toThrow('capacity');expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM tickets WHERE event_slug=?').bind(f.slug).first()).toEqual({n:2});expect((await readMoney(env.DB,f.session,f.slug)).totals).toMatchObject({collectedMinor:0});const rows=(await readGuests(env.DB,f.session,f.slug,new URLSearchParams({show:'1'}))).rows;expect(rows).toHaveLength(1);const detail=await guestDetails(env.DB,f.session,f.slug,'order',String(rows[0].id));expect(detail.confirmation).toMatchObject({status:'pending'});expect(JSON.stringify(detail)).not.toContain('qr_token');await expect(issueComplimentary(env.DB,f.session,{...body,quantity:1})).rejects.toThrow('request changed');});
 it('keeps complimentary admissions out of paid sales across an analytics reset without changing live access',async()=>{
  const f=await fixture(),old=new Date(Date.now()-60000).toISOString(),baseline=new Date(Date.now()-30000).toISOString();
  const before=await issueComplimentary(env.DB,f.session,comp(f,{quantity:2}));
  await env.DB.prepare('UPDATE orders SET created_at=?,paid_at=? WHERE reference=?').bind(old,old,before.reference).run();
  const after=await issueComplimentary(env.DB,f.session,comp(f,{quantity:1,email:'new@example.com'}));
  await env.DB.prepare("UPDATE tickets SET status='checked_in' WHERE order_id=(SELECT id FROM orders WHERE reference=?)").bind(after.reference).run();
  expect(await readHostSummary(env.DB,f.slug)).toMatchObject({sales:{orders:0,admissions:0},expected:3,checkedIn:1});
  try {
   await env.DB.prepare('INSERT INTO analytics_baseline(id,reset_key,started_at) VALUES(1,?,?)').bind(f.slug,baseline).run();
   expect(await readHostSummary(env.DB,f.slug)).toMatchObject({baseline,sales:{orders:0,ticketSalesMinor:0,admissions:0},expected:1,checkedIn:1});
   expect((await listOrganizerEvents(env.DB,f.session)).find(e=>e.slug===f.slug)).toMatchObject({admissions:3,arrivals:1});
   expect((await readGuests(env.DB,f.session,f.slug,new URLSearchParams())).counts).toMatchObject({records:2,admissions:3,arrivals:1});
   expect((await readMoney(env.DB,f.session,f.slug)).totals).toMatchObject({collectedMinor:0});
  } finally { await env.DB.prepare('DELETE FROM analytics_baseline WHERE id=1').run(); }
 });
 it('delivers complimentary copy without claiming a payment',async()=>{const f=await fixture(),c=await issueComplimentary(env.DB,f.session,comp(f));mockPayment();await deliverOrderConfirmationByReference(env,c.reference,origin);const mail=vi.mocked(fetch).mock.calls.find(([,init])=>String(init?.body).includes('complimentary'));expect(mail).toBeTruthy();expect(String(mail?.[1]?.body)).not.toContain('Paid. Verified.');});
 it('coupons have atomic checkout limits and a payment after a reused slot goes to refund review',async()=>{const f=await fixture();await coupon(f);mockPayment();const purchases=await Promise.all([buy(f,'one@example.com'),buy(f,'two@example.com')]);expect(purchases.filter(x=>x.r.ok)).toHaveLength(1);const first=purchases.find(x=>x.r.ok)!;const order=await env.DB.prepare('SELECT id,total_amount_minor AS amount,coupon_id AS couponId,discount_minor AS discount FROM orders WHERE reference=?').bind(first.data.reference).first<{id:string;amount:number;couponId:string;discount:number}>();expect(order?.discount).toBe(1000);await env.DB.batch([env.DB.prepare("UPDATE orders SET status='expired',reservation_expires_at='2000-01-01' WHERE id=?").bind(order!.id),env.DB.prepare("UPDATE inventory_reservations SET status='expired',expires_at='2000-01-01' WHERE order_id=?").bind(order!.id)]);const second=await buy(f,'new@example.com');expect(second.r.ok,second.data.error).toBe(true);const verification={id:9,reference:first.data.reference,status:'success',amount:order!.amount,currency:'GHS',paidAt:now(),channel:'mobile_money',gatewayResponse:'Approved',environment:'test' as const};expect((await fulfillVerifiedPayment(env.DB,verification)).result).toBe('requires_refund');expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM tickets WHERE order_id=?').bind(order!.id).first()).toEqual({n:0});});
 it('rejects coupon scope, expiry, subtotal tampering and keeps commission snapshots through rate changes and refunds',async()=>{const f=await fixture();await coupon(f,{maxUses:3});await managePromoter(env.DB,f.session,{action:'promoter_create',eventSlug:f.slug,code:'AMA',label:'Ama promoter',commissionBps:1000});const p=await env.DB.prepare('SELECT id FROM event_promoter_codes WHERE event_slug=?').bind(f.slug).first<{id:string}>();mockPayment();expect((await buy(f,'bad@example.com',{expectedTotalMinor:1})).r.status).toBe(409);const a=await buy(f,'good@example.com',{promoterCode:'AMA'});expect(a.r.ok,a.data.error).toBe(true);await managePromoter(env.DB,f.session,{action:'promoter_update',eventSlug:f.slug,id:p!.id,commissionBps:2000,status:'active'});await env.DB.prepare("UPDATE orders SET status='paid' WHERE reference=?").bind(a.data.reference).run();expect((await promoterReport(env.DB,p!.id)).earnedMinor).toBe(900);await env.DB.prepare('UPDATE orders SET refunded_amount_minor=total_amount_minor WHERE reference=?').bind(a.data.reference).run();expect((await promoterReport(env.DB,p!.id)).balanceMinor).toBe(0);await expect(managePromoter(env.DB,f.session,{action:'promoter_payment',eventSlug:f.slug,id:p!.id,amountMinor:1,reference:'bank-123',paidAt:now(),paymentId:crypto.randomUUID()})).rejects.toThrow('unpaid commission');await expect(couponQuote(env.DB,'other',f.tier,'WELCOME',10000,0)).rejects.toThrow('unavailable');});
 it('records promoter payments once and stops concurrent overpayment',async()=>{const f=await fixture();await coupon(f);mockPayment();const p=await managePromoter(env.DB,f.session,{action:'promoter_create',eventSlug:f.slug,code:'PAY',label:'Promoter',commissionBps:1000}) as {id:string};const a=await buy(f,'earner@example.com',{promoterCode:'PAY'});await env.DB.prepare("UPDATE orders SET status='paid' WHERE reference=?").bind(a.data.reference).run();const payment={action:'promoter_payment',eventSlug:f.slug,id:p.id,amountMinor:600,reference:'bank-ref-1',paidAt:now(),paymentId:crypto.randomUUID()};await managePromoter(env.DB,f.session,payment);await managePromoter(env.DB,f.session,payment);expect((await promoterReport(env.DB,p.id)).paidMinor).toBe(600);await expect(managePromoter(env.DB,f.session,{...payment,paymentId:crypto.randomUUID(),reference:'bank-ref-2'})).rejects.toThrow('unpaid commission');});
 it('duplicates configuration to a private draft without orders, contacts, commissions or other team access',async()=>{const f=await fixture();await issueComplimentary(env.DB,f.session,comp(f));await saveQuestion(env.DB,f.session,{eventSlug:f.slug,prompt:'Arrival time?',kind:'text',status:'active',required:false,sortOrder:0});const b={eventSlug:f.slug,title:'The next edition',startsAt:future(30),endsAt:future(31),mutationId:crypto.randomUUID()};const a=await duplicateEvent(env.DB,f.session,b),again=await duplicateEvent(env.DB,f.session,b);expect(a.eventSlug).toBe(again.eventSlug);const slug=a.eventSlug!;expect(await env.DB.prepare('SELECT status,organizer_owner_id AS owner FROM curated_event_records WHERE slug=?').bind(slug).first()).toEqual({status:'draft',owner:f.id});for(const table of ['orders','event_audience_contacts','event_promoter_codes','event_coupons'])expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE event_slug=?`).bind(slug).first()).toEqual({n:0});expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM event_questions WHERE event_slug=?').bind(slug).first()).toEqual({n:1});await saveDraft(env.DB,f.session,{eventSlug:slug,action:'draft_submit',title:'The next edition',venue:'New venue',lineup:'Another DJ',tagline:`A fresh kind of night ${slug.slice(-8)}`,startsAt:future(30),endsAt:future(31),acceptedPolicies:true});expect(await env.DB.prepare('SELECT status FROM party_submissions WHERE event_slug=?').bind(slug).first()).toEqual({status:'submitted'});expect(await env.DB.prepare('SELECT status FROM curated_event_records WHERE slug=?').bind(slug).first()).toEqual({status:'unpublished'});});
 it('team invitations grant only their event, cannot elevate roles, and revocation removes co-host access',async()=>{const f=await fixture(),cohost=await staff(),other=await fixture();await inviteTeam(env.DB,f.session,{eventSlug:f.slug,email:cohost.email,name:'Co host',role:'organizer'});const inv=await env.DB.prepare('SELECT id FROM organizer_team_invites WHERE event_slug=?').bind(f.slug).first<{id:string}>(),delivery=await env.DB.prepare('SELECT payload_json AS payload FROM delivery_events WHERE recovery_grant_id=?').bind(inv!.id).first<{payload:string}>();const token=JSON.parse(delivery!.payload).text.match(/#token=([A-Za-z0-9_-]+)/u)[1];expect((await inspectTeamInvite(env.DB,token))?.needsPassword).toBe(0);const old=await env.DB.prepare('SELECT password_hash FROM staff_accounts WHERE id=?').bind(cohost.id).first();await acceptTeamInvite(env.DB,token,password);expect(await env.DB.prepare('SELECT password_hash FROM staff_accounts WHERE id=?').bind(cohost.id).first()).toEqual(old);expect((await GET(req(cohost.cookie,'guests',f.slug))).status).toBe(200);expect((await GET(req(cohost.cookie,'guests',other.slug))).status).toBe(403);await expect(inviteTeam(env.DB,cohost.session,{eventSlug:f.slug,email:'new@example.com',name:'New',role:'gate'})).rejects.toThrow('lead host');await revokeTeam(env.DB,f.session,{action:'team_remove',eventSlug:f.slug,id:cohost.id});expect((await GET(req(cohost.cookie,'guests',f.slug))).status).toBe(403);await expect(inviteTeam(env.DB,f.session,{eventSlug:f.slug,email:cohost.email,name:'Host',role:'gate'})).rejects.toThrow('another staff role');});
 it('resends only an unchanged scoped invitation, honors cooldown and replaces the old token',async()=>{
  const f=await fixture(),other=await fixture(),email=`resend-${crypto.randomUUID()}@example.com`;
  const invitation=await inviteTeam(env.DB,f.session,{eventSlug:f.slug,email,name:'Door teammate',role:'gate'});
  const tokenFor=async(id:string)=>{const row=await env.DB.prepare('SELECT payload_json AS payload FROM delivery_events WHERE id=?').bind(`team-invitation/${id}`).first<{payload:string}>();return JSON.parse(row!.payload).text.match(/#token=([A-Za-z0-9_-]+)/u)[1] as string;};
  const oldToken=await tokenFor(invitation.id);
  await expect(resendTeamInvite(env.DB,f.session,{eventSlug:f.slug,id:invitation.id})).rejects.toThrow('Wait a minute');
  await expect(resendTeamInvite(env.DB,other.session,{eventSlug:f.slug,id:invitation.id})).rejects.toThrow();
  await expect(resendTeamInvite(env.DB,f.session,{eventSlug:other.slug,id:invitation.id})).rejects.toThrow();
  await env.DB.prepare("UPDATE organizer_team_invites SET created_at=datetime('now','-2 minutes'),expires_at=datetime('now','-1 minute') WHERE id=?").bind(invitation.id).run();
  const fresh=await resendTeamInvite(env.DB,f.session,{eventSlug:f.slug,id:invitation.id,email:'ignored@example.com',role:'owner'});
  expect(await inspectTeamInvite(env.DB,oldToken)).toBeNull();
  const inspected=await inspectTeamInvite(env.DB,await tokenFor(fresh.id));expect(inspected).toMatchObject({email,role:'gate',eventSlug:f.slug});
  const accepted=await acceptTeamInvite(env.DB,await tokenFor(fresh.id),password);expect(accepted).toMatchObject({accepted:true,role:'gate',eventSlug:f.slug});
  await expect(resendTeamInvite(env.DB,f.session,{eventSlug:f.slug,id:fresh.id})).rejects.toThrow('already accepted');
  const team=await readTeam(env.DB,f.session,f.slug);expect(team.canManage).toBe(true);expect(team.invites.some(x=>x.id===fresh.id&&x.usedAt)).toBe(true);
 });
 it('new team account activation sets a password once and suppresses expired invitations',async()=>{const f=await fixture();const newEmail=`gate-${crypto.randomUUID()}@example.com`;const {id}=await inviteTeam(env.DB,f.session,{eventSlug:f.slug,email:newEmail,name:'Door crew',role:'gate'});const delivery=await env.DB.prepare('SELECT payload_json AS payload FROM delivery_events WHERE recovery_grant_id=?').bind(id).first<{payload:string}>();const token=JSON.parse(delivery!.payload).text.match(/#token=([A-Za-z0-9_-]+)/u)[1];expect((await inspectTeamInvite(env.DB,token))?.needsPassword).toBe(1);const attempts=await Promise.allSettled([acceptTeamInvite(env.DB,token,password),acceptTeamInvite(env.DB,token,password)]);expect(attempts.filter(x=>x.status==='fulfilled')).toHaveLength(1);expect(await inspectTeamInvite(env.DB,token)).toBeNull();const expired=await inviteTeam(env.DB,f.session,{eventSlug:f.slug,email:`old-${crypto.randomUUID()}@example.com`,name:'Expired',role:'gate'});await env.DB.prepare("UPDATE organizer_team_invites SET expires_at='2000-01-01' WHERE id=?").bind(expired.id).run();mockPayment();await retryFailedDeliveries(env,20,'invitations');expect(await env.DB.prepare('SELECT status FROM delivery_events WHERE recovery_grant_id=?').bind(expired.id).first()).toEqual({status:'suppressed'});});
 it('guest recovery contacts the current holder and never returns access tokens to the host',async()=>{const f=await fixture(),c=await issueComplimentary(env.DB,f.session,comp(f,{quantity:1}));const t=await env.DB.prepare('SELECT t.id FROM tickets t JOIN orders o ON o.id=t.order_id WHERE o.reference=?').bind(c.reference).first<{id:string}>();const aid=crypto.randomUUID();await env.DB.batch([env.DB.prepare("INSERT INTO attendee_profiles(id,normalized_email,display_name,email_verified_at,status,created_at,updated_at) VALUES (?,'newholder@example.com','New Holder',?,'active',?,?)").bind(aid,now(),now(),now()),env.DB.prepare("INSERT INTO ticket_assignments(ticket_id,attendee_id,assigned_by,status,assigned_at) VALUES (?,?,'transfer','active',?)").bind(t!.id,aid,now())]);expect((await readGuests(env.DB,f.session,f.slug,new URLSearchParams({q:'newholder@example.com'}))).rows).toHaveLength(1);mockPayment();const response=await POST(new Request(`${origin}/api/organizer/business`,{method:'POST',headers:{origin,cookie:f.cookie,'content-type':'application/json'},body:JSON.stringify({action:'guest_recovery',eventSlug:f.slug,ticketId:t!.id,email:'attacker@example.com'})}));expect(response.status).toBe(200);expect(await response.text()).not.toContain('token');const mail=vi.mocked(fetch).mock.calls.find(([,init])=>String(init?.body).includes('newholder@example.com'));expect(mail).toBeTruthy();});
 it('CSV handles quoted names and rejects duplicate recipients or malformed imports',()=>{expect(parseComplimentaryCsv('name,email,quantity\r\n"Mensah, Ama",AMA@example.com,2')).toEqual([{name:'Mensah, Ama',email:'ama@example.com',quantity:2}]);expect(()=>parseComplimentaryCsv('name,email,quantity\nAma,a@example.com,1\nOther,A@example.com,2')).toThrow('appears twice');expect(()=>parseComplimentaryCsv('name,email,quantity\n"unclosed,a@example.com,1')).toThrow('not closed');});
 it('CSV exports neutralize formulas and protect cross-event records',async()=>{const f=await fixture();await issueComplimentary(env.DB,f.session,comp(f,{name:'=HYPERLINK("evil")'}));const csv=await GET(req(f.cookie,'guests',f.slug,'format=csv'));expect(csv.headers.get('content-type')).toContain('text/csv');expect(await csv.text()).toContain('"\'=HYPERLINK');});
});

describe("Host workspace shortcuts", () => {
  const url = origin + "/api/organizer/tools";
  const read = (cookie: string, query = "view=notifications") =>
    hostTools(new Request(url + "?" + query, { headers: { cookie } }));
  const update = (cookie: string, body: object, from = origin) =>
    changeHostTools(
      new Request(url, {
        method: "POST",
        headers: { cookie, origin: from, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  it("isolates task history by account, assignment and current role", async () => {
    const a = await fixture(),
      b = await fixture(),
      id = crypto.randomUUID();
    const draft = {
      id,
      action: "create",
      title: "Confirm the stage time",
      event: a.slug,
      note: "Call the sound team",
    };
    expect((await read("")).status).toBe(403);
    expect((await read((await staff("support")).cookie)).status).toBe(403);
    expect((await update(a.cookie, draft, "https://other.example")).status).toBe(403);
    expect((await update(b.cookie, draft)).status).toBe(409);
    expect((await update(a.cookie, { ...draft, assignee: b.id })).status).toBe(409);
    expect((await update(a.cookie, draft)).status).toBe(200);
    const detail = "view=tasks&task=" + id;
    expect(await (await read(a.cookie, detail)).json()).toMatchObject({
      tasks: [{ title: draft.title }],
      updates: [{ note: draft.note }],
    });
    expect((await read(b.cookie, detail)).status).toBe(404);
    expect((await update(b.cookie, { action: "complete", id, revision: 1 })).status).toBe(409);
    expect((await update(a.cookie, { action: "note", id, revision: 1, note: "Confirmed" })).status).toBe(200);
    expect((await update(a.cookie, { action: "complete", id, revision: 2 })).status).toBe(200);
    await env.DB.prepare("DELETE FROM staff_event_assignments WHERE account_id=?").bind(a.id).run();
    expect((await read(a.cookie, detail)).status).toBe(404);
    expect((await update(a.cookie, { action: "reopen", id, revision: 3 })).status).toBe(409);
  });
  it("keeps activity summaries and read receipts scoped to the host", async () => {
    const a = await fixture(),
      b = await fixture(),
      owner = await staff("owner");
    for (const event of [a.slug, b.slug]) {
      await env.DB.prepare(
        `INSERT INTO event_registrations(id,event_slug,normalized_email,guest_name,party_size,kind,status,created_at,updated_at)
      VALUES (?,?,?,'Guest',1,'rsvp','requested',?,?)`,
      )
        .bind(crypto.randomUUID(), event, "guest@example.com", now(), now())
        .run();
    }
    type Alert = { key: string; slug: string; latest: string; seen: number };
    async function notices(cookie: string) {
      return ((await (await read(cookie)).json()) as { notices: Alert[] }).notices;
    }
    const first = await notices(a.cookie);
    expect(first).toMatchObject([{ kind: "requests", slug: a.slug, count: 1, seen: 0 }]);
    expect(JSON.stringify(first)).not.toContain("guest@example.com");
    const mark = { action: "read", key: first[0].key, latest: first[0].latest };
    expect((await update(b.cookie, mark)).status).toBe(409);
    expect((await update(a.cookie, mark)).status).toBe(200);
    expect((await notices(a.cookie))[0].seen).toBe(1);
    expect((await notices(owner.cookie)).find((x) => x.slug === a.slug)?.seen).toBe(0);
    await env.DB.prepare("UPDATE event_registrations SET updated_at=? WHERE event_slug=?")
      .bind(future(1), a.slug)
      .run();
    expect((await notices(a.cookie))[0].seen).toBe(0);
    expect((await update(a.cookie, mark)).status).toBe(409);
  });
});
