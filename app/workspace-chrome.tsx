"use client";

import { clearGateManifests } from "../lib/scanner-manifest";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import { usePathname, useSearchParams, useRouter } from "next/navigation";
import { ChevronDown, Settings, DoorOpen, Menu, X, LogOut, LayoutDashboard, CalendarDays, Users, Send, Wallet, UserRoundCog, Inbox, LifeBuoy, ScanLine, MessageSquare, SlidersHorizontal, Link2, UserRound, BookOpen, Sparkles } from "lucide-react";
import { STAFF_WORKSPACE_LINKS, STAFF_ROLE_DEFINITIONS, type StaffRole } from "../lib/staff-roles";
import { operationsFetch } from "../lib/operations-client";
import { useLayerHistory } from "./use-layer-history";
import { api, useData } from "./admin/today/data";
import { staffViews } from "../lib/staff-views";
import BrandLogo from "./brand-logo";

export const hostAreas = [
  { id: "overview", label: "Overview", Icon: LayoutDashboard },
  { id: "events", label: "Events", Icon: CalendarDays },
  { id: "audience", label: "Audience", Icon: Users },
  { id: "promote", label: "Promote", Icon: Send },
  { id: "money", label: "Money", Icon: Wallet },
  { id: "team", label: "Team", Icon: UserRoundCog },
];
const icons: Record<(typeof STAFF_WORKSPACE_LINKS)[number]["href"], typeof Menu> = { "/admin/today": LayoutDashboard, "/admin/yorkeway-audience": Users, "/admin/platform-audience": Users, "/admin/hosts": UserRoundCog, "/admin/host-directory": Users, "/admin/operations": LayoutDashboard, "/admin": Inbox, "/admin/events": CalendarDays, "/admin/registrations": Users, "/admin/promoters": Link2, "/admin/orders": Wallet, "/admin/support": LifeBuoy, "/scan": ScanLine, "/admin/rooms": MessageSquare, "/admin/fees": SlidersHorizontal, "/admin/accounts": UserRoundCog };
type Item = { href: string; label: string; Icon: typeof Menu; active: boolean };

const subscribeToReadiness = () => () => {};
const clientIsReady = () => true;
const serverIsReady = () => false;

export default function WorkspaceChrome({ actor, role, active, host = false, event = "", unread, onNavigate }: { actor: string; role: StaffRole; active: string; host?: boolean; event?: string; unread?: number; onNavigate?: (href: string) => void }) {
  const ready = useSyncExternalStore(subscribeToReadiness, clientIsReady, serverIsReady);
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const menuTrigger = useRef<HTMLButtonElement>(null), menuPanel = useRef<HTMLElement>(null);
  const closeMenu = useCallback(() => { setOpen(false); menuTrigger.current?.focus({ preventScroll: true }); }, []);
  const releaseHistory = useLayerHistory(open, closeMenu);
  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); closeMenu(); } };
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !menuPanel.current?.contains(event.target) && !menuTrigger.current?.contains(event.target)) setOpen(false); };
    const focus = (event: FocusEvent) => { if (event.target instanceof Node && !menuPanel.current?.contains(event.target) && !menuTrigger.current?.contains(event.target)) setOpen(false); };
    document.addEventListener("keydown", key); document.addEventListener("pointerdown", outside); document.addEventListener("focusin", focus);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("pointerdown", outside); document.removeEventListener("focusin", focus); };
  }, [closeMenu, open]);
  const pathname = usePathname(), params = useSearchParams(), router = useRouter();
  const hostHref = (area: string) => `/organizer/workspace?area=${area}${event ? `&event=${encodeURIComponent(event)}` : ""}`;
  const main: Item[] = host ? hostAreas.map(x => ({ ...x, href: hostHref(x.id), active: active === x.id })) :
    STAFF_WORKSPACE_LINKS.filter(x => (x.roles as readonly StaffRole[]).includes(role)).map(x => ({
      ...x, label: x.href === "/admin/operations" && role === "finance" ? "Finance overview" : x.label,
      Icon: icons[x.href], active: active === x.href,
    }));
  const tools = staffViews(role).map(x => {
    if(host) return {...x,href:hostHref(x.id),active:active===x.id};
    const href = "/admin/today?view=" + x.id;
    return { ...x, href, active: active === href };
  });
  const badge = useData<{ unread: number }>(!host && tools.length && unread === undefined ? api + "?view=unread" : "", undefined, true);
  const groupIcons = [CalendarDays, DoorOpen, Users, Wallet, UserRoundCog];
  const groups = [
    ["Events", "/admin", "/admin/events", "/admin/promoters"],
    ["Event day", "/admin/operations", "/admin/registrations", "/scan", "/admin/rooms", "/admin/today?view=staffing"],
    ["Customers", "/admin/support", "/admin/platform-audience", "/admin/yorkeway-audience"],
    ["Finance", "/admin/orders", "/admin/fees"],
    ["Team & access", "/admin/accounts", "/admin/host-directory", "/admin/hosts", "/admin/today?view=activity"],
  ];
  const settings: Item[] = [
    ...(host ? [{ href: hostHref("desk"), label: "Event desk", Icon: Sparkles, active: active === "desk" }] : []),
    { href: host ? hostHref("account") : "/admin/account", label: "Account settings", Icon: UserRound, active: active === "account" || active === "/admin/account" },
    { href: host ? hostHref("help") : "/admin/help", label: "Help centre", Icon: BookOpen, active: active === "help" || active === "/admin/help" },
  ];
  useEffect(() => {
    try { sessionStorage.setItem("bct-workspace-return", pathname + (params.toString() ? `?${params}` : "")); } catch { /* Navigation remains available without storage. */ }
  }, [pathname, params]);
  function follow(e: MouseEvent<HTMLAnchorElement>, href: string) {
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (open && window.matchMedia("(max-width: 760px)").matches) {
      e.preventDefault();
      const ready = releaseHistory(); setOpen(false);
      void ready.then(() => { if (onNavigate && href.startsWith("/organizer/workspace")) onNavigate(href); else router.push(href); });
    } else if (onNavigate && href.startsWith("/organizer/workspace")) { e.preventDefault(); onNavigate(href); }
    setOpen(false);
  }
  async function signOut() {
    if (busy) return;
    setBusy(true); setError("");
    const response = await operationsFetch("/api/admin/session", { method: "DELETE" });
    if (response.ok) {
      try { sessionStorage.removeItem("bct-workspace-return"); } catch {}
      try { clearGateManifests(window.localStorage); } catch { /* Server logout still wins. */ }
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/staff");
    } else { setBusy(false); setError("Sign out could not be confirmed. Try again."); }
  }
  const link = (x: Item) => <Link key={x.href} href={x.href} aria-current={x.active ? "page" : undefined} onClick={e => follow(e, x.href)}><x.Icon size={18}/><span>{x.label}</span></Link>;
  const switcher = role === "owner" ? <label className="workspace-switch"><span className="sr-only">Workspace</span><select aria-label="Workspace" value={host ? "host" : "operations"} onChange={e => { const href = e.target.value === "host" ? "/organizer/workspace" : "/admin/today"; const ready = releaseHistory(); setOpen(false); void ready.then(() => router.push(href)); }}><option value="operations">Operations</option><option value="host">Host workspace</option></select></label> : <span className="workspace-role">{host ? "Host workspace" : STAFF_ROLE_DEFINITIONS[role].label}</span>;
  return <>
    <header className="workspace-topbar" data-staff="true">
      <button ref={menuTrigger} type="button" className="workspace-menu" aria-label="Toggle workspace navigation" aria-controls="workspace-navigation" aria-expanded={open} onClick={event => { if (open) closeMenu(); else { setOpen(true); if (event.detail === 0) requestAnimationFrame(() => menuPanel.current?.querySelector<HTMLElement>("button,a[href]")?.focus({ preventScroll: true })); } }}><Menu size={19}/></button>
      <Link className="night-brand-link" href={host ? hostHref("overview") : main[0]?.href ?? "/admin/account"} onClick={e => follow(e, host ? hostHref("overview") : main[0]?.href ?? "/admin/account")} aria-label="Workspace home"><BrandLogo/></Link>
      {switcher}
      {!!tools.length && <nav className="staff-actions" aria-label="Staff shortcuts">
        {tools.filter(x => x.id !== "staffing" && x.id !== "activity").map(x => {
          const scoped = !host && event && x.id === "tasks" && role !== "support" ? x.href + "&event="+encodeURIComponent(event) : x.href;
          const count = x.id === "notifications" ? unread ?? badge.data?.unread ?? 0 : 0;
          const label = count ? x.label + ", " + count + " unread" : x.label;
          return <Link key={x.id} aria-current={x.active ? "page" : undefined} title={label} aria-label={label} href={scoped} onClick={e=>follow(e, scoped)}>
            <x.Icon size={20} aria-hidden="true"/><span>{x.label}</span>
            {count > 0 && <b aria-hidden="true">{count>99?"99+":count}</b>}
          </Link>;
        })}
      </nav>}
      <span className="workspace-actor">{actor}</span>
      <button type="button" aria-label="Sign out" disabled={!ready || busy} onClick={() => void signOut()}><LogOut size={17}/></button>
    </header>
    <aside ref={menuPanel} className="workspace-sidebar" data-open={open} data-staff="true">
      <div className="workspace-menu-heading"><b>{host ? "Host workspace" : "Operations"}</b><button type="button" aria-label="Close workspace navigation" onClick={closeMenu}><X size={20}/></button></div>
      <div className="staff-identity"><strong>{actor}</strong>{switcher}</div>
      <nav data-staff="true" id="workspace-navigation" aria-label={host ? "Organiser workspace" : "Workspace navigation"}>
        {host ? <>
          {main.slice(0,1).map(link)}
          <span className="host-nav-group">Program</span>
          {main.slice(1,2).map(link)}
          {role==="owner" ? link({href:hostHref("hosts"),label:"Hosts",Icon:UserRoundCog,active:active==="hosts"}) : null}
          {main.slice(2,4).map(link)}
          <span className="host-nav-group">Management</span>
          {main.slice(4).map(link)}
        </> : <>
          {main.filter(x => x.href === "/admin/today").map(link)}
          {groups.map(([name, ...paths],index) => {
            const Icon = groupIcons[index];
            const items = paths.flatMap(path => [...main, ...tools].filter(x => x.href === path));
            if (!items.length) return null;
            if (items.length === 1) return link(items[0]);
            return <details key={name} className="staff-group" open={items.some(x => x.active) || undefined}>
              <summary><Icon size={18}/><span>{name}</span><ChevronDown size={16}/></summary>{items.map(link)}
            </details>;
          })}
        </>}
        <details className="workspace-tools" open={settings.some(x => x.active) || undefined}><summary>{<><Settings size={18}/><span>{host ? "Tools & settings" : "Personal"}</span><ChevronDown size={16}/></>}</summary>{settings.map(link)}</details>
      </nav>
      {error ? <p role="alert">{error}</p> : null}
      <Link className="workspace-public" href="/staff/install">Install staff app</Link>
      <Link className="workspace-public" href="/events" onClick={e => follow(e, "/events")}>View public site ↗</Link>
    </aside>
  </>;
}
