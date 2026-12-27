import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { transformSync } from 'esbuild';

const code = transformSync(await readFile(new URL('../app/my-nights/room-notification-opt-in.tsx',import.meta.url),'utf8'),{loader:'tsx',jsx:'automatic',format:'cjs'}).code;
const nodes = x => Array.isArray(x) ? x.flatMap(nodes) : x && typeof x === 'object' ? [x,...nodes(x.props.children)] : [];
const turn = () => new Promise(resolve => setImmediate(resolve));
function mount({ attendeeId='guest1', storage=new Map(), config={}, permission='default', response='granted', existing=false, unsupported=false, ios=false, installed=false, eventSlugs=['fixture-night'] }={}) {
  let index=0, dirty=false, setup, cleanup, tree;
  const slots=[], requests=[], counts={permission:0,subscribe:0,post:0};
  const window=new EventTarget();
  window.matchMedia=()=>({matches:installed});
  const subscription={endpoint:'https://fcm.googleapis.com/fcm/send/fixture',toJSON:()=>({endpoint:'https://fcm.googleapis.com/fcm/send/fixture',keys:{auth:'fixture',p256dh:'fixture'}})};
  let current=existing?subscription:null;
  const registration={pushManager:{getSubscription:async()=>current,subscribe:async()=>{counts.subscribe++;return current=subscription;}}};
  const navigator={userAgent:ios?'iPhone Safari':'Android Chrome',platform:ios?'iPhone':'Linux',standalone:installed,maxTouchPoints:0,serviceWorker:{ready:Promise.resolve(registration)}};
  const Notification={permission,requestPermission:async()=>{counts.permission++;Notification.permission=response;return response;}};
  if(!unsupported) {window.Notification=Notification;window.PushManager=class{};}
  const storageAPI={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)};
  const react={
    useState(initial){const slot=slots[index++]??={value:initial};return [slot.value,value=>{if(value!==slot.value){dirty=true;slot.value=value;}}];},
    useRef(initial){return slots[index++]??={current:initial};},
    useEffect(fn,deps){const slot=slots[index++]??={};if(JSON.stringify(slot.deps)!==JSON.stringify(deps)){slot.deps=deps;setup=fn;}},
  };
  const jsx=(type,props)=>({type,props}), componentModule={exports:{}};
  runInNewContext(code,{module:componentModule,exports:componentModule.exports,Event,window,navigator,Notification,localStorage:storageAPI,
    URLSearchParams,Promise,setTimeout,clearTimeout,atob,Uint8Array,
    require(name){ if(name==='react')return react;if(name==='react/jsx-runtime')return {jsx,jsxs:jsx};if(name==='lucide-react')return {Bell:'svg'};
      if(name.endsWith('/client-request'))return {requestJson:async(url,init)=>{requests.push({url,init});if(init?.method==='POST'){counts.post++;return {subscribed:true};}return {available:true,publicKey:'AQID',deviceSubscribed:existing,roomUpdates:false,roomOptInEligible:true,deviceRevoked:false,...config};}};
      return {};
    }});
  const Component=componentModule.exports.default;
  function render(){do {dirty=false;index=0;tree=Component({attendeeId,eventSlugs});if(setup){cleanup?.();const next=setup;setup=null;cleanup=next();}}while(dirty);}
  async function flush(){for(let i=0;i<4;i++){await turn();render();}}
  const button=(label)=>nodes(tree).find(n=>n.type==='button'&&(typeof n.props.children==='string'&&n.props.children===label||n.props['aria-label']===label));
  render();
  return {flush,counts,requests,storage,button,click:async(label)=>{const b=button(label);assert.ok(b,label);b.props.onClick();await flush();},
    get visible(){return nodes(tree).some(n=>n.props['aria-label']==='Room notification suggestion');},
    close:()=>cleanup?.(),
  };
}
const enable='Stay tuned to The Room — enable Room notifications';

test('asks only on an explicit tap and saves only Room preference; repeated mounts never re-prompt',async()=>{
  const p=mount();await p.flush();assert.ok(p.visible);assert.deepEqual(p.counts,{permission:0,subscribe:0,post:0});
  await p.click(enable);assert.equal(p.visible,false);assert.deepEqual(p.counts,{permission:1,subscribe:1,post:1});
  const body=JSON.parse(p.requests.find(r=>r.init?.method==='POST').init.body);
  assert.equal(body.roomUpdates,true);assert.equal(body.roomOptInEvent,'fixture-night');assert.equal(body.roomOptInAttendeeId,'guest1');assert.equal(body.hostUpdates,undefined);assert.equal(body.confirmationUpdates,undefined);
  p.close();const next=mount({storage:p.storage});await next.flush();assert.equal(next.visible,false);assert.equal(next.requests.length,0);next.close();
});
test('uses an existing browser subscription and never requests an already granted permission',async()=>{
  const p=mount({existing:true,permission:'granted'});await p.flush();await p.click(enable);
  assert.deepEqual(p.counts,{permission:0,subscribe:0,post:1});p.close();
});
test('not now is durable, but it does not dismiss another verified person or browser',async()=>{
  const p=mount();await p.flush();await p.click('Not now');assert.deepEqual(p.counts,{permission:0,subscribe:0,post:0});p.close();
  const same=mount({storage:p.storage});await same.flush();assert.equal(same.visible,false);same.close();
  const other=mount({storage:p.storage,attendeeId:'guest2'});await other.flush();assert.equal(other.visible,true);other.close();
  const device=mount();await device.flush();assert.equal(device.visible,true);device.close();
});
test('permission decline closes the prompt without a device registration or retry',async()=>{
  for(const response of ['denied','default']){
    const p=mount({response});await p.flush();await p.click(enable);assert.deepEqual(p.counts,{permission:1,subscribe:0,post:0});assert.equal(p.visible,false);p.close();
    const next=mount({storage:p.storage});await next.flush();assert.equal(next.visible,false);next.close();
  }
});
test('unsupported, OS denied, already enabled, revoked, muted or ineligible do not prompt',async()=>{
  for(const input of [{unsupported:true},{permission:'denied'},{existing:true,permission:'granted',config:{roomUpdates:true}},{existing:true,config:{deviceRevoked:true}},{config:{roomOptInEligible:false}},{eventSlugs:[]}]){
    const p=mount(input);await p.flush();assert.equal(p.visible,false,JSON.stringify(input));assert.deepEqual(p.counts,{permission:0,subscribe:0,post:0});p.close();
  }
});
test('iPhone outside Home Screen offers optional installation, never permission request',async()=>{
  const p=mount({ios:true,unsupported:true});await p.flush();assert.equal(p.visible,true);assert.equal(p.button(enable),undefined);assert.ok(p.button('Not now'));await p.click('Not now');assert.deepEqual(p.counts,{permission:0,subscribe:0,post:0});p.close();
});

test('double taps are coalesced and a changed local choice prevents a stale prompt from asking',async()=>{
  const p=mount();await p.flush();
  const button=p.button(enable);button.props.onClick();button.props.onClick();await p.flush();
  assert.deepEqual(p.counts,{permission:1,subscribe:1,post:1});p.close();
  const q=mount();await q.flush();q.storage.set('becore:room-notification-choice:v1:guest1','done');
  await q.click(enable);assert.deepEqual(q.counts,{permission:0,subscribe:0,post:0});assert.equal(q.visible,false);q.close();
});
