'use client';
import {HostOverview,HostSearch,HostNotifications,HostTasks,useHostInbox} from './host-dashboard';
import {HostDirectoryPanel} from '../../admin/host-directory/directory';
import {HostPicker} from '../../admin/host-directory/host-controls';
import HostRsvpAlerts from './host-rsvp-alerts';
import Link from 'next/link';
import {useCallback,useRef,useState} from 'react';
import {useSearchParams} from 'next/navigation';
import {ArrowUpRight} from 'lucide-react';
import type {StaffRole} from '../../../lib/admin-session';
import {preferredHostEvent} from '../../../lib/host-guide';
import WorkspaceChrome,{hostAreas as areas} from '../../workspace-chrome';
import HelpCentre from '../../help/help-centre';
import PartySubmissionForm from '../submit/submission-form';
import AccountSecurity from '../../admin/account/account-security';
import OrganizerAssistant from '../assistant/organizer-assistant';
import LegacyWorkspace from './organizer-workspace';
import HostStart from './host-start';
import OrganizerAnalytics from '../analytics/organizer-analytics';
import type {RegistrationView} from '../../registration-manager';
import {Audience,Guests,Money} from './suite-records';
import {Promote,Team} from './suite-promote';
import {Tickets,Questions,Duplicate,Draft} from './suite-events';
import {date,readable,useRemote,RemoteState,type EventItem} from './suite-shared';
import './suite.css';
import '../../admin/staff.css';
import '../../admin/today/today.css';
import './host-dashboard.css';
const eventViews=[['overview','Overview'],['details','Details'],['tickets','Tickets'],['guests','Guests'],['room','Room & VIP'],['insights','Insights']];
type Navigate=(area:string,view?:string,event?:string,options?:{tab?:string;status?:string})=>void;
function Submissions({navigate}:{navigate:Navigate}){const [open,setOpen]=useState(false),r=useRemote<{submissions:{id:string;title:string;status:string;reviewNote:string|null;createdAt:string;eventSlug:string|null}[]}>('submissions','all','',open);return <details className="suite-disclosure" onToggle={e=>setOpen(e.currentTarget.open)}><summary>Submission history</summary><RemoteState error={r.error} loading={!r.data} refresh={r.refresh}/><div className="suite-rows">{r.data?.submissions.map(x=><article key={x.id}><div><b>{x.title}</b><p>{readable(x.status)} · {date(x.createdAt)}</p>{x.reviewNote?<p>{x.reviewNote}</p>:null}</div>{x.eventSlug?<button onClick={()=>navigate('events','overview',x.eventSlug!)}>Manage event</button>:null}</article>)}</div>{r.data&&!r.data.submissions.length?<p>Your submissions will appear here.</p>:null}</details>;}
function EventWorkspace({event,view,navigate,onRefresh,actor,role}:{event:EventItem;view:string;navigate:Navigate;onRefresh:()=>void;actor:string;role:StaffRole}){
 const params=useSearchParams();
 const tab=['settings','roster','guests'].includes(params.get('tab')??'')?params.get('tab') as RegistrationView:'settings';
 const status=['requested','confirmed','waitlisted','declined','cancelled','interested'].includes(params.get('status')??'')?params.get('status')! : '';
 const [visited,setVisited]=useState<string[]>([view]);
 if(!visited.includes(view))setVisited([...visited,view]);
 const open=(v:string)=>navigate(v==='entry'?'team':'events',({start:'overview',requests:'help',guests:'rsvp',pending:'rsvp'} as Record<string,string>)[v]??v,event.slug,v==='pending'?{tab:'roster',status:'requested'}:v==='guests'?{tab:'settings'}:undefined);
 const overviewTools=<><Duplicate event={event} onCreated={slug=>{onRefresh();navigate('events','overview',slug);}}/><details className="suite-disclosure"><summary>Guest questions</summary>{visited.includes('overview')?<Questions event={event.slug}/>:null}</details></>;
 return <><header className="suite-event-header"><div><p>{event.venue} · {date(event.startsAt)}</p><h1>{event.title}</h1></div>{event.status==='published'?<Link className="suite-button" href={`/event/${event.slug}`} target="_blank" rel="noopener noreferrer">View event <ArrowUpRight size={16}/></Link>:<span className="suite-badge">{readable(event.status)}</span>}</header><nav className="suite-event-nav segmented-control--light" aria-label="Event tools">{eventViews.map(([id,label])=><button key={id} aria-current={(view===id||(id==='guests'&&view==='rsvp'))?'page':undefined} onClick={()=>navigate('events',id,event.slug)}>{label}</button>)}<button aria-current={view==='help'?'page':undefined} onClick={()=>navigate('events','help',event.slug)}>Requests</button></nav><div hidden={view!=='overview'}>{role==='owner'?<HostPicker key={event.slug} target={{event:event.slug}}/>:null}{event.status==='draft'?<><Draft event={event.slug} onSaved={onRefresh}/>{overviewTools}</>:<HostStart eventSlug={event.slug} onOpen={open} active={view==='overview'}>{overviewTools}</HostStart>}</div><div hidden={view!=='tickets'}>{visited.includes('tickets')?<Tickets event={event.slug}/>:null}</div><div hidden={!['guests','rsvp'].includes(view)}>{visited.some(v=>['guests','rsvp'].includes(v))?<Guests event={event.slug} view={view==='rsvp'?'rsvp':'records'} registrationView={tab} registrationStatus={status} onNavigate={(next,tab,status)=>navigate('events',next==='rsvp'?'rsvp':'guests',event.slug,{tab,status})}/>:null}</div><div hidden={view!=='insights'}>{visited.includes('insights')?<OrganizerAnalytics actor={actor} role={role} initialEvent={event.slug} initialRange="all" embedded active={view==='insights'}/>:null}</div><div hidden={!['room','help','details'].includes(view)}>{visited.some(v=>['room','help','details'].includes(v))?<LegacyWorkspace actor={actor} role={role} embeddedEventSlug={event.slug} embeddedView={view==='room'?'room':view==='details'?'details':'requests'}/>:null}</div></>;
}
export default function OrganizerSuite({actor,role,email,accountId}:{actor:string;role:StaffRole;email:string;accountId?:string}){
 const inbox=useHostInbox();
 const params=useSearchParams(),returnHref=useRef('/organizer/workspace?area=overview'),r=useRemote<{events:EventItem[]}>('events','all'),[seen,setSeen]=useState<string[]>([]);
 const area=params.get('view')==='door'?'team':[...areas.map(a=>a.id),'search','notifications','tasks',...(role==='owner'?['hosts']:[]),'help','submit','account','desk'].includes(params.get('area')??'')?params.get('area')!:(params.has('event')?'events':'overview'),view=[...eventViews.map(x=>x[0]),'help','rsvp'].includes(params.get('view')??'')?params.get('view')!:'overview';
 const events=r.data?.events??[],requested=params.get('event'),selectedSlug=preferredHostEvent(events,requested==='all'?null:requested),selected=events.find(x=>x.slug===selectedSlug);
 const navigate:Navigate=useCallback((nextArea,nextView='overview',slug,options)=>{const p=new URLSearchParams({area:nextArea});if(slug??selectedSlug)p.set('event',slug??selectedSlug);if(nextArea==='events'){p.set('view',nextView);if(nextView==='rsvp'){if(options?.tab)p.set('tab',options.tab);if(options?.status)p.set('status',options.status);}}window.history.pushState(null,'',`/organizer/workspace?${p.toString()}`);},[selectedSlug]);
 const key=`${area}:${selectedSlug}`;
 if(!seen.includes(key))setSeen([...seen,key]);
 const shortcutReturn=useRef('');
 const shortcuts=['search','notifications','tasks','hosts'];
 const follow=(href:string)=>{
   const here=window.location.pathname+window.location.search;
   if(areas.some(a=>a.id===area))returnHref.current=here;
   const destination=new URL(href,window.location.href).searchParams.get('area')||'';
   if(!shortcuts.includes(area)&&shortcuts.includes(destination))shortcutReturn.current=here;
   window.history.pushState(null,'',href);
   window.scrollTo(0,0);
 };
 return <main className="organizer-suite workspace-boardui"><WorkspaceChrome actor={actor} role={role} host active={area} event={selectedSlug} unread={inbox.unread} onNavigate={follow}/><div className="suite-content">{['help','submit','account','desk','search','notifications','tasks','hosts'].includes(area)?<button className="workspace-back" onClick={()=>follow(shortcuts.includes(area)&&shortcutReturn.current||returnHref.current)}>← Back to workspace</button>:null}
 <div hidden={area!=='submit'}>{seen.some(x=>x.startsWith('submit:'))?<section className="suite-section workspace-submit"><header><div><p className="suite-eyebrow">New event</p><h1>Submit a Night</h1><p>Send your plan for review. Its progress will appear in Submission history.</p></div></header><PartySubmissionForm contactName={actor} contactEmail={email} owner={role==='owner'}/></section>:null}</div>
 <div hidden={area!=='help'}>{seen.some(x=>x.startsWith('help:'))?<HelpCentre workspace onNavigate={follow} event={selectedSlug}/>:null}</div>
 <div hidden={area!=='account'}>{seen.some(x=>x.startsWith('account:'))?<section className="suite-section"><header><div><p className="suite-eyebrow">Account settings</p><h1>{actor}</h1><p>{email}</p></div></header><AccountSecurity mustChangePassword={false}/>{(role==='organizer'||role==='owner')?<HostRsvpAlerts owner={role==='owner'} accountId={accountId}/>:null}</section>:null}</div>
 <div hidden={area!=='desk'}>{seen.some(x=>x.startsWith('desk:'))?<OrganizerAssistant actor={actor} role={role} embedded/>:null}</div>
 <RemoteState error={r.error} loading={!r.data} refresh={r.refresh}/>{r.data?<>{['events','money','promote','team'].includes(area)&&events.length?<div className="suite-event-picker"><label htmlFor="suite-event">{area==='money'?'Report scope':'Your event'}</label><select id="suite-event" value={area==='money'&&requested==='all'?'all':selectedSlug} onChange={e=>navigate(area,view,e.target.value)}>{area==='money'?<option value="all">All my events</option>:null}{events.map(x=><option key={x.slug} value={x.slug}>{x.title}</option>)}</select>{area!=='events'||selected?.status==='published'?<span>{area==='money'&&requested==='all'?'Across your assigned events':readable(selected?.status??'')}</span>:null}</div>:null}<div hidden={area!=='overview'}><HostOverview events={events} owner={role==='owner'} onNavigate={follow} refresh={r.refresh}/><Submissions navigate={navigate}/></div>
 {area==='hosts' && role==='owner'? <HostDirectoryPanel/>:null}
 {area==='search'?<HostSearch events={events} owner={role==='owner'} event={selectedSlug} onNavigate={follow}/>:null}
 {area==='notifications'?<HostNotifications inbox={inbox} onNavigate={follow}/>:null}
 {seen.some(x=>x.startsWith('tasks:'))&&accountId?<div hidden={area!=='tasks'}><HostTasks events={events} role={role} accountId={accountId} event={requested==='all'?'':selectedSlug} id={area==='tasks' ? params.get('task')||'':''} onNavigate={follow}/></div>:null}
 {area==='audience'||seen.some(x=>x.startsWith('audience:'))?<div hidden={area!=='audience'}><Audience/></div>:null}{area==='money'||seen.some(x=>x.startsWith('money:'))?<div hidden={area!=='money'}><Money key={requested==='all'?'all':selectedSlug||'all'} event={requested==='all'?'all':selectedSlug||'all'}/></div>:null}{events.filter(x=>seen.some(k=>k.endsWith(`:${x.slug}`))||x.slug===selectedSlug).map(event=><div key={event.slug} hidden={event.slug!==selectedSlug}>{(area==='events'&&event.slug===selectedSlug)||seen.includes(`events:${event.slug}`)?<div hidden={area!=='events'}><EventWorkspace event={event} view={view} navigate={navigate} onRefresh={r.refresh} actor={actor} role={role}/></div>:null}{(area==='promote'&&event.slug===selectedSlug)||seen.includes(`promote:${event.slug}`)?<div hidden={area!=='promote'}><Promote event={event.slug}/></div>:null}{(area==='team'&&event.slug===selectedSlug)||seen.includes(`team:${event.slug}`)?<div hidden={area!=='team'}><Team event={event.slug}/></div>:null}</div>)}{!events.length&&['events','promote','team'].includes(area)?<section className="suite-section"><h2>Your first Night starts here.</h2><p>Submit an event to open these tools after review.</p><button onClick={()=>follow('/organizer/workspace?area=submit')}>Submit a Night</button></section>:null}</>:null}{(role==='organizer'||role==='owner')&&accountId&&['overview','notifications'].includes(area)?<HostRsvpAlerts owner={role==='owner'} accountId={accountId} mode="prompt"/>:null}</div></main>;
}
