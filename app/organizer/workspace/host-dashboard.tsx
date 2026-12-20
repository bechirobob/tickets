"use client";
import { useState } from "react";
import {
  ArrowRight,
  Bell,
  CalendarDays,
  Check,
  CheckCheck,
  ClipboardList,
  Plus,
  Search,
  Ticket,
  Users,
  UserRoundCheck,
} from "lucide-react";
import { hostEventEnded } from "../../../lib/analytics-period";
import { preferredHostEvent } from "../../../lib/host-guide";
import type { StaffRole } from "../../../lib/staff-roles";
import { Pager, useData, useMutation } from "../../admin/today/data";
import Tasks from "../../admin/today/tasks";
import RefreshButton from "../../admin/refresh-button";
import { date, readable, type EventItem } from "./suite-shared";

type Navigate = (href: string) => void;
type Context = { events: EventItem[]; owner: boolean; onNavigate: Navigate };
const tools = "/api/organizer/tools";
const href = (area: string, event = "", extra: Record<string, string> = {}) =>
  "/organizer/workspace?" + new URLSearchParams({ area, ...(event ? { event } : {}), ...extra });
const requests = (slug: string) => href("events", slug, { view: "rsvp", tab: "roster", status: "requested" });
const qty = (n: number) => n.toLocaleString("en-GH");
const match = (e: EventItem, query: string) =>
  [e.title, e.venue, e.area, e.slug].join(" ").toLowerCase().includes(query.trim().toLowerCase());
const eventDate = (s: string, part: "day" | "month") =>
  new Date(s).toLocaleDateString("en-GB", {
    timeZone: "Africa/Accra",
    ...(part === "day" ? { day: "numeric" } : { month: "short" }),
  });

function EventRows({ events, onNavigate }: { events: EventItem[]; onNavigate: Navigate }) {
  return (
    <div className="hw-list">
      {events.map((e) => (
        <article key={e.slug}>
          <button
            className="hw-record"
            onClick={() => onNavigate(href("events", e.slug, { view: "overview" }))}
          >
            <span className="hw-calendar" aria-hidden="true">
              {Number.isFinite(Date.parse(e.startsAt)) ? (
                <>
                  <strong>{eventDate(e.startsAt, "day")}</strong>
                  {eventDate(e.startsAt, "month")}
                </>
              ) : (
                <CalendarDays size={20} />
              )}
            </span>
            <span>
              <strong>{e.title}</strong>
              <small>{[e.venue, date(e.startsAt)].filter(Boolean).join(" · ")}</small>
            </span>
            <span className="hw-state">{readable(e.status)}</span>
            <ArrowRight size={18} />
          </button>
          {e.pendingRequests > 0 ? (
            <button className="hw-review" onClick={() => onNavigate(requests(e.slug))}>
              {e.pendingRequests} {e.pendingRequests === 1 ? "RSVP" : "RSVPs"} waiting for review{" "}
              <ArrowRight size={15} />
            </button>
          ) : null}
        </article>
      ))}
    </div>
  );
}

export function HostOverview({ events, owner, onNavigate, refresh }: Context & { refresh: () => void }) {
  const [query, setQuery] = useState(""),
    [filter, setFilter] = useState("All"),
    [page, setPage] = useState(1);
  const [now, setNow] = useState(() => Date.now());
  const next = preferredHostEvent(events, null, now);
  const active = (e: EventItem) => !hostEventEnded(e, now) && e.eventState !== "cancelled";
  const visible = events
    .filter(
      (e) =>
        match(e, query) && (filter === "All" || (filter === "Upcoming" ? active(e) : e.pendingRequests > 0)),
    )
    .sort(
      (a, b) =>
        Number(active(b)) - Number(active(a)) ||
        (active(a) ? 1 : -1) * (Date.parse(a.startsAt) - Date.parse(b.startsAt)),
    );
  const pageNumber = Math.min(page, Math.ceil(visible.length / 10) || 1);
  const metrics = [
    [CalendarDays, "Your events", events.length],
    [Ticket, "Admissions issued", events.reduce((n, e) => n + e.admissions, 0)],
    [UserRoundCheck, "Checked in", events.reduce((n, e) => n + e.arrivals, 0)],
    [ClipboardList, "RSVPs to review", events.reduce((n, e) => n + e.pendingRequests, 0)],
  ] as const;
  return (
    <section className="hw-home">
      <header className="hw-head">
        <h1>Host overview</h1>
        <div className="hw-actions">
          {owner && (
            <button onClick={() => onNavigate(href("hosts", next))}>
              <Users size={17} />
              Hosts
            </button>
          )}
          <button className="hw-primary" onClick={() => onNavigate(href("submit", next))}>
            <Plus size={18} />
            Submit a Night
          </button>
        </div>
      </header>
      <div className="hw-stats">
        {metrics.map(([Icon, label, count]) => (
          <div key={label}>
            <span>
              <Icon size={17} />
              {label}
            </span>
            <strong>{qty(count)}</strong>
          </div>
        ))}
      </div>
      <div className="hw-head">
        <h2>Events</h2>
        <RefreshButton
          label="Refresh events"
          onClick={() => {
            setNow(Date.now());
            refresh();
          }}
        />
      </div>
      {events.length ? (
        <>
          <div className="hw-filters">
            <label className="hw-search">
              <Search size={18} />
              <input
                type="search"
                aria-label="Find an event"
                value={query}
                placeholder="Event or venue"
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
              />
            </label>
            <div role="group" aria-label="Filter events" className="hw-tabs">
              {["All", "Upcoming", "Needs review"].map((value) => (
                <button
                  key={value}
                  aria-pressed={filter === value}
                  onClick={() => {
                    setFilter(value);
                    setPage(1);
                  }}
                >
                  {value}
                </button>
              ))}
            </div>
          </div>
          {visible.length ? (
            <EventRows
              events={visible.slice((pageNumber - 1) * 10, pageNumber * 10)}
              onNavigate={onNavigate}
            />
          ) : (
            <p className="hw-empty">
              {filter === "Needs review" && !query
                ? "No pending RSVP requests."
                : "No events match these filters."}
            </p>
          )}
          <Pager page={pageNumber} total={visible.length} change={setPage} />
        </>
      ) : (
        <p className="hw-empty">
          No events assigned yet. Submit a Night to send your first event for review.
        </p>
      )}
    </section>
  );
}

export function HostSearch({ events, event, owner, onNavigate }: Context & { event: string }) {
  const [query, setQuery] = useState(""),
    [page, setPage] = useState(1);
  const results = events.filter((e) => match(e, query));
  const actions = [
    ["Submit a Night", "submit"],
    ...(owner ? [["Manage hosts", "hosts"]] : []),
    ["Tasks & notes", "tasks"],
    ["Notifications", "notifications"],
    ["Audience", "audience"],
    ["Money", "money"],
    ["Promote", "promote"],
    ["Team", "team"],
    ["Help centre", "help"],
    ["Account settings", "account"],
  ];
  const matches = actions.filter(([label]) => label.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <section className="hw-tool">
      <h1>Search</h1>
      <label className="hw-search">
        <Search size={19} />
        <input
          type="search"
          aria-label="Search host workspace"
          placeholder="Events, venues or tools"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
        />
      </label>
      {matches.length > 0 && (
        <>
          <h2>Workspace tools</h2>
          <div className="hw-actions">
            {matches.slice(0, query ? matches.length : 4).map(([label, area]) => (
              <button key={area} onClick={() => onNavigate(href(area, event))}>
                {label}
                <ArrowRight size={15} />
              </button>
            ))}
          </div>
        </>
      )}
      {results.length > 0 ? (
        <>
          <h2>Events</h2>
          <EventRows events={results.slice((page - 1) * 10, page * 10)} onNavigate={onNavigate} />
          <Pager page={page} total={results.length} change={setPage} />
        </>
      ) : !matches.length ? (
        <p className="hw-empty">No matches. Try another title, venue or tool.</p>
      ) : null}
    </section>
  );
}

type Notice = {
  key: string;
  slug: string;
  title: string;
  kind: "requests" | "confirmed" | "orders";
  latest: string;
  count: number;
  seen: number;
};
export function useHostInbox() {
  const inbox = useData<{ notices: Notice[] }>(tools + "?view=notifications", undefined, true);
  const notices = inbox.data?.notices ?? [];
  return { ...inbox, notices, unread: notices.filter((n) => !n.seen).length };
}

export function HostNotifications({
  inbox,
  onNavigate,
}: {
  inbox: ReturnType<typeof useHostInbox>;
  onNavigate: Navigate;
}) {
  const [unread, setUnread] = useState(false),
    [page, setPage] = useState(1);
  const notices = inbox.notices.filter((n) => !unread || !n.seen);
  const current = Math.min(page, Math.ceil(notices.length / 10) || 1);
  const { busy, save, feedback } = useMutation(tools);
  return (
    <section className="hw-tool">
      <div className="hw-head">
        <h1>Notifications</h1>
        <RefreshButton onClick={inbox.refresh} label="Refresh notifications" />
      </div>
      <p>Pending requests and the last seven days of RSVPs and ticket sales.</p>
      <div className="hw-head">
        <div role="group" aria-label="Show notifications" className="hw-tabs">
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
            Unread ({inbox.unread})
          </button>
        </div>
        <button className="hw-settings" onClick={() => onNavigate(href("account"))}>
          Alert settings
        </button>
      </div>
      {inbox.status}
      {feedback}
      {inbox.data &&
        (!notices.length ? (
          <p className="hw-empty">
            <Bell size={20} />
            No {unread ? "unread " : ""}notifications.
          </p>
        ) : (
          <div className="hw-list">
            {notices.slice((current - 1) * 10, current * 10).map((n) => {
              const orders = n.kind === "orders",
                pending = n.kind === "requests";
              const path = pending
                ? requests(n.slug)
                : orders
                  ? href("events", n.slug, { view: "guests" })
                  : href("events", n.slug, { view: "rsvp", tab: "roster", status: "confirmed" });
              const action = orders ? "paid order" : pending ? "RSVP request" : "confirmed RSVP";
              const Icon = orders ? Ticket : pending ? Users : CheckCheck;
              return (
                <article className="hw-alert" key={n.key}>
                  <button className="hw-record" onClick={() => onNavigate(path)}>
                    <span className="hw-calendar">
                      <Icon size={20} />
                    </span>
                    <span>
                      <strong>
                        {n.count} {action}
                        {n.count === 1 ? "" : "s"}
                      </strong>
                      <small>
                        {n.title} · {date(n.latest)}
                      </small>
                    </span>
                    <ArrowRight size={17} />
                  </button>
                  {!n.seen ? (
                    <button
                      className="hw-review"
                      disabled={busy}
                      onClick={async () => {
                        if (await save({ action: "read", key: n.key, latest: n.latest }, "Marked as read."))
                          inbox.refresh();
                      }}
                    >
                      <Check size={16} />
                      Mark as read
                    </button>
                  ) : null}
                </article>
              );
            })}
          </div>
        ))}
      <Pager page={current} total={notices.length} change={setPage} />
    </section>
  );
}

export function HostTasks({
  events,
  role,
  accountId,
  event,
  id,
  onNavigate,
}: {
  events: EventItem[];
  role: StaffRole;
  accountId: string;
  event: string;
  id: string;
  onNavigate: Navigate;
}) {
  return (
    <section className="hw-tool td-main">
      <div className="hw-head">
        <h1>Tasks &amp; notes</h1>
        {id ? (
          <button className="hw-settings" onClick={() => onNavigate(href("tasks", event || "all"))}>
            All tasks
          </button>
        ) : null}
      </div>
      {!id ? (
        <label className="hw-scope">
          Event
          <select value={event} onChange={(e) => onNavigate(href("tasks", e.target.value || "all"))}>
            <option value="">All events</option>
            {events.map((e) => (
              <option key={e.slug} value={e.slug}>
                {e.title}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <Tasks role={role} host event={event} id={id} accountId={accountId} refresh={() => {}} />
    </section>
  );
}
