import { hasPermission, mutationHasValidOrigin, readAdminSession } from "../../../../lib/admin-session";
import { limitRequestBody } from "../../../../lib/request-body";
import { changeRoomHost, roomHostChoices, type RoomHostPair } from "../../../../lib/room-host-links";

const json=(data:unknown,status=200)=>Response.json(data,{status,headers:{"cache-control":"private, no-store"}});
async function owner(request:Request){
  const {env}=await import("cloudflare:workers");
  const session=await readAdminSession(request.headers.get("cookie"),env.DB);
  if(!session || session.role!=="owner" || session.mustChangePassword || !hasPermission(session,"accounts.manage"))return null;
  return {db:env.DB,session};
}
export async function GET(request:Request){
  const admin=await owner(request);
  return admin?json(await roomHostChoices(admin.db)):json({error:"Owner access required."},403);
}
export async function POST(request:Request){
  if(!mutationHasValidOrigin(request))return json({error:"Invalid origin."},403);
  const admin=await owner(request);
  if(!admin)return json({error:"Owner access required."},403);
  const bounded=await limitRequestBody(request,4096);
  if(bounded instanceof Response)return bounded;
  const data=await bounded.json().catch(()=>null) as {pair?:RoomHostPair & {linkId?:string};action?:unknown;confirmed?:unknown}|null;
  const pair=data?.pair;
  const fields:(keyof RoomHostPair)[]=["accountId","hostId","attendeeId","account","email","host","slug"];
  if(data?.confirmed!==true || (data.action!=="link" && data.action!=="revoke") ||
    !pair || fields.some(k=>typeof pair[k]!=="string" || pair[k].length>512) ||
    (data.action==="revoke" && typeof pair.linkId!=="string")){
    return json({error:"Review and confirm the selected pair."},400);
  }
  const saved=await changeRoomHost(admin.db,admin.session,data.action,pair,pair.linkId);
  return saved?json({saved:true}):json({error:"The selection changed or is no longer eligible. Refresh and review it again."},409);
}
