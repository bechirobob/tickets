"use client";
import RefreshButton from "../refresh-button";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import {
  ArrowRight,
  ArrowLeft,
  ChevronRight,
  ChevronDown,
  SlidersHorizontal,
  Search,
  MailCheck,
  CircleCheck,
  UsersRound,
  ClipboardCheck,
  Inbox,
  LifeBuoy,
  Radio,
  ShieldAlert,
  MessageSquare,
  ClipboardList,
  Wallet,
  CalendarDays,
} from "lucide-react";
import { STAFF_ROLE_DEFINITIONS, type StaffRole } from "../../../lib/staff-roles";
import { staffViews } from "../../../lib/staff-views";
import type {
  Activity,
  StaffMember,
  Device,
  Notice,
  CalendarEvent,
  SearchItem,
} from "../../../lib/staff-today";
import OperationsNav from "../operations-nav";
import { api, date, Pager, useData, useMutation } from "./data";
import Tasks from "./tasks";

const icons: Record<string, typeof Radio> = {
  gate: Radio,
  submission: Inbox,
  support: LifeBuoy,
  readiness: ClipboardCheck,
  approval: ClipboardCheck,
  room: MessageSquare,
  task: ClipboardList,
  refund: Wallet,
};
export default function Today({
  actor,
  role,
  accountId,
}: {
  actor: string;
  role: StaffRole;
  accountId: string;
}) {
  const params = useSearchParams();
  const views = staffViews(role);
  const current = views.find((x) => x.id === params.get("view"));
  const view = current?.id || "today";
  const home = view === "today" || view === "notifications";
  const { data, status, refresh } = useData<{ events: CalendarEvent[]; notices: Notice[] }>(
    home ? api : view === "search" || view === "activity" ? "" : api + "?view=events",
    undefined,
    home,
  );
  const [selected, setSelected] = useState("");
  const events = data?.events || [];
  const requested = params.get("event") || "";
  const [override, setOverride] = useState("");
  const event = override === view + requested ? selected : requested;
  const picked = events.find((e) => e.slug === event);
  const staffing = view === "staffing";
  const slug = picked?.slug || (staffing ? events[0]?.slug : "") || "";
  const notices = data?.notices || [];
  const unread = notices.filter((n) => !n.seen).length;
  const filtered = notices.filter((n) => !slug || n.event === slug);
  const today = view === "today";
  function focus(value: string) {
    setOverride(view + requested);
    setSelected(value);
  }
  const task = params.get("task") || "";
  const showPicker =
    !!events.length &&
    (staffing || today || view === "notifications" || (view === "tasks" && !task && role !== "support"));
  return (
    <main className="td-shell">
      <OperationsNav
        unread={home ? unread : undefined}
        event={slug}
        actor={actor}
        role={role}
        active={"/admin/today" + (current ? "?view=" + view : "")}
      />
      <section className="td-main">
        <header className="td-heading">
          <div>
            {!today ? (
              <Link
                className="td-back"
                href={view === "tasks" && task ? "/admin/today?view=tasks" : "/admin/today"}
              >
                <ArrowLeft size={16} />
                {view === "tasks" && task ? "All tasks" : "Today"}
              </Link>
            ) : null}
            <h1>{current?.label || "Today"}</h1>
            {today ? (
              <small suppressHydrationWarning>
                {new Date().toLocaleDateString("en-GB", {
                  weekday: "long",
                  day: "numeric",
                  month: "long",
                  timeZone: "Africa/Accra",
                })}{" "}
                · {STAFF_ROLE_DEFINITIONS[role].label}
              </small>
            ) : null}
          </div>
          {showPicker ? (
            <div className="td-picker">
              <SlidersHorizontal size={16} />
              <select aria-label="Filter by event" value={slug} onChange={(e) => focus(e.target.value)}>
                {!staffing ? <option value="">All events</option> : null}
                {events.map((e) => (
                  <option key={e.slug} value={e.slug}>
                    {e.title}
                  </option>
                ))}
              </select>
              <ChevronDown size={16} />
            </div>
          ) : null}
        </header>
        {status}
        {data || view === "search" || view === "activity" ? (
          <>
            {today || view === "notifications" ? (
              <>
                <Notices key={view + slug} items={filtered} centre={!today} refresh={refresh} />
                {today ? (
                  <Calendar key={slug} events={picked ? [picked] : events} role={role} selected={!!picked} />
                ) : null}
              </>
            ) : null}
            {view === "search" || view === "activity" ? (
              <Lookup key={view} role={role} history={view === "activity"} />
            ) : null}
            {staffing ? slug ? <Staffing slug={slug} /> : <p>No events to staff.</p> : null}
            {view === "tasks" ? (
              <Tasks id={task} role={role} accountId={accountId} event={slug} refresh={refresh} />
            ) : null}
          </>
        ) : null}
      </section>
    </main>
  );
}
function Notices({ items, centre, refresh }: { items: Notice[]; centre: boolean; refresh: () => void }) {
  const [unread, setUnread] = useState(false),
    [page, setPage] = useState(1);
  const { save, busy, feedback } = useMutation();
  const rows = unread ? items.filter((n) => !n.seen) : items;
  const size = centre ? 12 : 6;
  const current = Math.min(page, Math.ceil(rows.length / size) || 1);
  return (
    <>
      <div className="td-row td-section">
        {centre ? (
          <div className="td-tabs" role="group" aria-label="Notification filter">
            <button
              aria-pressed={!unread}
              onClick={() => {
                setUnread(false);
                setPage(1);
              }}
            >
              All
            </button>
            <button
              aria-pressed={unread}
              onClick={() => {
                setUnread(true);
                setPage(1);
              }}
            >
              Unread · {items.filter((n) => !n.seen).length}
            </button>
          </div>
        ) : (
          <h2>
            Needs attention <span className="td-count">{items.length}</span>
          </h2>
        )}
        <RefreshButton onClick={refresh} />
      </div>
      {feedback}
      <div className="td-list">
        {rows.slice((current - 1) * size, current * size).map((n) => {
          const Icon = icons[n.kind] || ShieldAlert;
          const [label, count] = n.kind === "task" ? [n.label, null] : n.label.split(" · ");
          return (
            <div key={n.key} className="td-row" data-kind={n.kind}>
              <Link href={n.href} className="td-link">
                <span className="td-symbol">
                  <Icon size={19} />
                </span>
                <span>
                  <b>{label}</b>
                  <small>
                    {n.title || "Across the platform"}
                    {centre ? (n.seen ? " · Read" : " · Unread") : ""}
                  </small>
                </span>
                {count ? <strong className="td-number">{count}</strong> : null}
                {!centre ? <ChevronRight size={17} /> : null}
              </Link>
              {centre && !n.seen ? (
                <button
                  className="td-icon"
                  aria-label="Mark read"
                  title="Mark read"
                  disabled={busy}
                  onClick={async () => {
                    if (await save({ action: "read", key: n.key, version: n.version }, "Marked as read."))
                      refresh();
                  }}
                >
                  <MailCheck size={19} />
                </button>
              ) : centre ? (
                <span className="td-read">
                  <CircleCheck size={18} />
                </span>
              ) : null}
            </div>
          );
        })}
        {!rows.length ? (
          <p className="td-empty">
            <CircleCheck size={22} />
            {unread ? "No unread notifications." : "Nothing needs attention here."}
          </p>
        ) : null}
      </div>
      <Pager total={rows.length} size={size} page={current} change={setPage} />
    </>
  );
}
function Calendar({
  events,
  role,
  selected,
}: {
  events: CalendarEvent[];
  role: StaffRole;
  selected: boolean;
}) {
  const [page, setPage] = useState(1);
  const [now] = useState(() => Date.now());
  const rows = events.filter((e) => selected || Date.parse(e.ends) >= now);
  const route = {
    owner: "/admin/operations",
    curator: "/admin/operations",
    support: "/admin/support",
    finance: "/admin/orders",
    gate: "/scan",
    moderator: "/admin/rooms",
    organizer: "",
  }[role];
  return (
    <>
      <div className="td-row td-section">
        <h2>On the calendar</h2>
        <small>Accra time</small>
      </div>
      <div className="td-list">
        {rows.slice((page - 1) * 5, page * 5).map((e) => (
          <Link
            key={e.slug}
            className="td-link td-calendar"
            href={route + "?event=" + encodeURIComponent(e.slug)}
          >
            <time dateTime={e.starts}>
              {new Date(e.starts).toLocaleDateString("en-GB", { month: "short", timeZone: "Africa/Accra" })}
              <strong>{new Date(e.starts).getUTCDate()}</strong>
            </time>
            <span>
              <b>{e.title}</b>
              <small>
                {new Date(e.starts).toLocaleTimeString("en-GH", {
                  hour: "numeric",
                  minute: "2-digit",
                  timeZone: "Africa/Accra",
                })}{" "}
                · {e.venue}
              </small>
            </span>
            {e.checks ? (
              <div className="td-checks">
                <small>
                  {e.passed} of {e.checks} checks complete
                </small>
                <progress aria-label="Readiness checks complete" value={e.passed} max={e.checks} />
                {e.tickets ? (
                  <small>
                    {e.checked} of {e.tickets} checked in
                  </small>
                ) : null}
              </div>
            ) : null}
            <ChevronRight size={17} />
          </Link>
        ))}
        {!rows.length ? (
          <p className="td-empty">
            <CalendarDays size={22} />
            No upcoming events.
          </p>
        ) : null}
      </div>
      <Pager page={page} size={5} total={rows.length} change={setPage} />
    </>
  );
}
const activityLabels: Record<string, string> = {
  "task.complete": "Completed a task",
  "task.assign": "Reassigned a task",
  "task.note": "Added a note",
  "task.reopen": "Reopened a task",
  "task.create": "Created a task",
  "workspace.search": "Searched the workspace",
};
function Lookup({ history, role }: { history: boolean; role: StaffRole }) {
  const [input, setInput] = useState(""),
    [query, setQuery] = useState(""),
    [page, setPage] = useState(1);
  const { data, status, refresh } = useData<{ total: number; results?: SearchItem[]; activity?: Activity[] }>(
    history || query ? api : "",
    JSON.stringify({ action: history ? "activity" : "search", query, page }),
  );
  const hint = history
    ? "Staff name, action or record ID"
    : role === "owner" || role === "finance"
      ? "Event, customer, order reference or ticket ID"
      : role === "support"
        ? "Guest, event, subject or order reference"
        : "Event or venue";
  return (
    <>
      <form
        className="td-lookup"
        onSubmit={(e) => {
          e.preventDefault();
          if (query === input.trim() && page === 1) refresh();
          setQuery(input.trim());
          setPage(1);
        }}
      >
        <label>
          <Search size={20} />
          <input
            aria-label={hint}
            placeholder={history ? "Find activity" : "Search workspace"}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            type="search"
            maxLength={100}
          />
        </label>
        <button className="td-primary" disabled={!history && input.trim().length < 2}>
          {history ? "Filter" : "Search"}
        </button>
      </form>
      <small className="td-hint">{hint}</small>
      {status}
      {data ? (
        <>
          <h2>
            {data.total} {history ? "activity record" : "result"}
            {data.total === 1 ? "" : "s"}
          </h2>
          <div className="td-list">
            {data.results?.map((x, i) => (
              <Link className="td-link" href={x.href} key={i}>
                <span>
                  <small>{x.kind}</small>
                  <b>{x.label}</b>
                  <small>{x.detail}</small>
                </span>
                <ArrowRight size={18} />
              </Link>
            ))}
            {data.activity?.map((x) => (
              <div key={x.id} className="td-activity">
                <b>
                  {x.actor} · {activityLabels[x.action] || x.action.replace(/[._]/g, " ")}
                </b>
                {x.taskId ? (
                  <Link href={"/admin/today?view=tasks&task=" + encodeURIComponent(x.taskId)}>
                    {x.target} <ArrowRight size={16} />
                  </Link>
                ) : (
                  <small>
                    {x.target} · {x.outcome}
                  </small>
                )}
                <small>{date(x.created)}</small>
              </div>
            ))}
            {!data.total ? (
              <p className="td-empty">
                <Search size={20} />
                No matches. Try a different search.
              </p>
            ) : null}
          </div>
          <Pager page={page} size={history ? 20 : 12} total={data.total} change={setPage} />
        </>
      ) : null}
    </>
  );
}
function Staffing({ slug }: { slug: string }) {
  const { data, status, refresh } = useData<{ staff: StaffMember[]; devices: Device[] }>(
    api + "?view=staffing&event=" + encodeURIComponent(slug),
    undefined,
    true,
  );
  return (
    <>
      {status}
      {data ? (
        <>
          <div className="td-row td-section">
            <h2>Gate devices</h2>
            <RefreshButton onClick={refresh} />
          </div>
          <small>Live devices have checked in within two minutes. Times are in Accra.</small>
          <div className="td-list">
            {data.devices.map((d) => (
              <div key={d.id} className="td-person">
                <span className="td-symbol">
                  <Radio size={19} />
                </span>
                <div>
                  <b>{d.gate}</b>
                  <small>
                    {d.name || "Former staff"} · {date(d.seen)}
                  </small>
                  <small>{d.pending ? d.pending + " waiting to sync" : "All scans synced"}</small>
                </div>
                <strong className="td-live" data-live={!!d.active}>
                  {d.active ? "Live" : "No recent signal"}
                </strong>
              </div>
            ))}
            {!data.devices.length ? <p>No scanners have connected for this event.</p> : null}
          </div>
          <div className="td-row td-section">
            <h2>
              Assigned team <span className="td-count">{data.staff.length}</span>
            </h2>
            <Link href={"/admin/accounts?event=" + encodeURIComponent(slug)}>Manage access</Link>
          </div>
          {!data.staff.some((s) => s.role === "gate") ? <p>No gate staff assigned.</p> : null}
          <div className="td-list">
            {data.staff.map((s) => (
              <div key={s.id} className="td-person">
                <span className="td-symbol">
                  <UsersRound size={19} />
                </span>
                <div>
                  <b>
                    {s.name} · {STAFF_ROLE_DEFINITIONS[s.role as StaffRole].label}
                  </b>
                  <small>
                    {data.devices.some((d) => d.active && d.accountId === s.id)
                      ? "Scanning device online"
                      : s.seen
                        ? "Session last seen " + date(s.seen)
                        : "No current session"}
                  </small>
                </div>
              </div>
            ))}
          </div>
        </>
      ) : null}
    </>
  );
}
