"use client";

import { paymentProviderLabel } from "../../../lib/payment-provider-label";
import type { BackgroundHealth } from "../../../lib/background-health";
import type { OperationException } from "../../../lib/operations-exceptions";
import { operationsFetch } from "../../../lib/operations-client";

import {useSearchParams} from "next/navigation";
import {
  AlertTriangle,
  BarChart3,
  Check,
  CircleDollarSign,
  ClipboardCheck,
  Download,
  Loader2,
  Radio,
  RefreshCw,
  Share2,
  ShieldAlert,
  TicketCheck,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { StaffRole } from "../../../lib/admin-session";
import {ActionLink} from "../../action";
import RefreshButton from "../refresh-button";
import OperationsNav from "../operations-nav";
import HostRsvpAlerts from "../../organizer/workspace/host-rsvp-alerts";
import OrganizerActivity from "./organizer-activity";

type Event = {
  slug: string;
  title: string;
  venue: string;
  startsAt: string;
  eventState: string;
};
type Metric = {
  slug: string;
  title: string;
  eventState: string;
  paidOrders?: number;
  grossMinor?: number;
  paystackMinor?: number;
  seevMinor?: number;
  activeTickets?: number;
  checkedIn?: number;
  openSupport?: number;
  roomReports?: number;
  openIncidents?: number;
  activeDevices?: number;
  pendingOffline?: number;
  lastEntryAt?: string | null;
};
type CheckItem = {
  eventSlug: string;
  checkKey: string;
  label: string;
  status: "pending" | "passed" | "blocked";
  note: string | null;
};
type Device = {
  id: string;
  eventSlug: string;
  gate: string;
  accountEmail: string;
  pendingOfflineScans: number;
  lastSeenAt: string;
  lastSyncAt: string | null;
};
type Incident = {
  id: string;
  event_slug: string;
  severity: string;
  title: string;
  detail: string;
  status: string;
  created_at: string;
};
type Alert = {
  id: string;
  source: string;
  severity: string;
  message: string;
  detail: string | null;
  status: string;
  created_at: string;
};
type Approval = {
  payload_json: string;
  id: string;
  kind: string;
  event_slug: string | null;
  status: string;
  requested_by_email: string;
  requested_at: string;
  failure_reason: string | null;
};
type Journey = {
  slug: string;
  eventViews: number;
  checkoutViews: number;
  checkoutStarts: number;
  paymentAttempts: number;
  paymentsConfirmed: number;
  shares: number;
};
type TicketReturn = {
  id: string;
  eventSlug: string;
  ticketId: string;
  status: string;
  faceValueMinor: number;
  currency: string;
  waitlistDemand: number;
  requestedAt: string;
  attendeeEmail: string;
};

const money = (minor: number) =>
  new Intl.NumberFormat("en-GH", {
    style: "currency",
    currency: "GHS",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(minor / 100);

function approvalDetail(item: Approval): { removeEvent?: boolean; reason?: string } {
  try { return JSON.parse(item.payload_json ?? "{}"); } catch { return {}; }
}

export default function EventOperationsHub({
  actor,
  role,
  accountId,
}: {
  actor: string;
  role: StaffRole;
  accountId?: string;
}) {
  const [data, setData] = useState<{
    background?: { exceptions: OperationException[]; jobs: BackgroundHealth[] };
    events: Event[];
    metrics: Metric[];
    analyticsBaseline?: string | null;
    checks: CheckItem[];
    devices: Device[];
    incidents: Incident[];
    alerts: Alert[];
    approvals: Approval[];
    journey: Journey[];
    acquisition: Record<string, number>;
    returns: TicketReturn[];
  }>({
    events: [],
    metrics: [],
    checks: [],
    devices: [],
    incidents: [],
    alerts: [],
    approvals: [],
    journey: [],
    acquisition: {},
    returns: [],
  });
  const params = useSearchParams();
  const initialView = params.get("view") ?? "";
  const [selected, setSelected] = useState(params.get("event") ?? "");
  const [view, setView] = useState(["issues","approvals",...(role !== "finance" ? ["readiness"] : [])].includes(initialView) ? initialView : "overview");
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const load = useCallback(async () => {
    const response = await operationsFetch("/api/admin/operations", {
      cache: "no-store",
    });
    const next = (await response.json()) as typeof data & { error?: string };
    if (!response.ok)
      setMessage(next.error ?? "Operations could not be loaded.");
    else {
      setData(next);
      setSelected((current) => next.events.some(event => event.slug === current) ? current : next.events[0]?.slug || "");
    }
    setLoading(false);
  }, []);
  useEffect(() => {
    const kick = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 30_000);
    return () => {
      window.clearTimeout(kick);
      window.clearInterval(timer);
    };
  }, [load]);
  const event = data.events.find((item) => item.slug === selected);
  const metric = data.metrics.find((item) => item.slug === selected);
  const checks = data.checks.filter((item) => item.eventSlug === selected);
  const devices = data.devices.filter((item) => item.eventSlug === selected);
  const incidents = data.incidents.filter(
    (item) => item.event_slug === selected,
  );
  const journey = data.journey.find((item) => item.slug === selected);
  const readiness = checks.length
    ? Math.round(
        (checks.filter((item) => item.status === "passed").length /
          checks.length) *
          100,
      )
    : 0;
  const canFinance = role === "owner" || role === "finance";
  const canEvents = role === "owner" || role === "curator";

  async function act(body: Record<string, unknown>) {
    if (working) return;
    setWorking(true);
    setMessage("");
    const response = await operationsFetch("/api/admin/operations", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = (await response.json()) as { error?: string };
    setMessage(
      response.ok
        ? "Operation saved."
        : (result.error ?? "That operation failed."),
    );
    await load();
    setWorking(false);
  }
  function incident() {
    const title = window.prompt("Short incident title")?.trim();
    if (!title) return;
    const detail = window
      .prompt("What happened, where, and what is being done?")
      ?.trim();
    if (!detail) return;
    void act({
      action: "incident_create",
      eventSlug: selected,
      severity: "warning",
      title,
      detail,
    });
  }
  function protectedAction(
    action: "request_cancellation" | "request_mass_refund",
  ) {
    const reason = window
      .prompt(
        action === "request_cancellation"
          ? "Why is this event being cancelled? A second authorised person must approve it."
          : "Why are all eligible orders being refunded? A second authorised person must approve it.",
      )
      ?.trim();
    if (reason) void act({ action, eventSlug: selected, reason });
  }

  return (
    <main className="ops-page">
      <OperationsNav actor={actor} role={role} active="/admin/operations" />
      <section className="ops-main operations-hub">
        <header>
          <div>
            <p>
              {role === "finance"
                ? "Finance"
                : "Operations overview"}
            </p>
            <h1>
              {role === "finance" ? "Finance overview" : "Event operations"}
            </h1>
          </div>
          <RefreshButton onClick={() => void load()} />
        </header>
        {role === "owner" && accountId ? <HostRsvpAlerts accountId={accountId} owner mode="prompt" /> : null}
        {role === "owner" ? <OrganizerActivity /> : null}
        {loading ? (
          <div className="curation-empty">
            <Loader2 className="spin" /> Loading operations…
          </div>
        ) : (
          <>
            <div className="workspace-event-picker">
              <label htmlFor="operations-event">Event</label>
              <select
                id="operations-event"
                value={selected}
                onChange={(input) => setSelected(input.target.value)}
              >
                {data.events.map((item) => (
                  <option key={item.slug} value={item.slug}>
                    {item.title}
                  </option>
                ))}
              </select>
              <span>
                {event
                  ? `${new Date(event.startsAt).toLocaleDateString("en-GH", { dateStyle: "medium" })} · ${event.eventState.replaceAll("_", " ")}`
                  : "Choose an event."}
              </span>
            </div>
            {event && metric ? (
              <>
                <section className="operations-title">
                  <div>
                    <p>{event.venue}</p>
                    <h2>{event.title}</h2>
                  </div>
                  {canEvents ? (
                    <strong className={readiness === 100 ? "ready" : ""}>
                      {readiness}% ready
                    </strong>
                  ) : null}
                </section>
                <div className="operations-metrics">
                  {canFinance ? (
                    <article>
                      <CircleDollarSign />
                      <b>{money(Number(metric.grossMinor ?? 0))}</b>
                      <span>
                        {metric.paidOrders ?? 0} paid {metric.paidOrders === 1 ? "order" : "orders"}{data.analyticsBaseline ? " since reset" : ""}
                        {([["paystack", metric.paystackMinor], ["seevplus", metric.seevMinor]] as const).map(([provider, amount]) =>
                          amount ? (
                            <a key={provider} className="ops-provider-total"
                              href={`/admin/orders?event=${encodeURIComponent(event.slug)}&provider=${provider}`}>
                              {paymentProviderLabel(provider)} · {money(amount)}
                            </a>
                          ) : null
                        )}
                      </span>
                    </article>
                  ) : null}
                  {canEvents ? (
                    <article>
                      <TicketCheck />
                      <b>
                        {metric.checkedIn ?? 0}/{metric.activeTickets ?? 0}
                      </b>
                      <span>checked in</span>
                    </article>
                  ) : null}
                  {canEvents ? (
                    <article>
                      <Radio />
                      <b>{metric.activeDevices ?? 0}</b>
                      <span>
                        live gate devices · {metric.pendingOffline ?? 0} offline
                        queued
                      </span>
                    </article>
                  ) : null}
                  <article>
                    <ShieldAlert />
                    <b>
                      {role === "owner"
                        ? (metric.openSupport ?? 0) +
                          (metric.roomReports ?? 0) +
                          (metric.openIncidents ?? 0)
                        : canFinance
                          ? (metric.openSupport ?? 0)
                          : (metric.roomReports ?? 0) +
                            (metric.openIncidents ?? 0)}
                    </b>
                    <span>
                      {role === "owner"
                        ? "items need attention"
                        : canFinance
                          ? "open support cases"
                          : "open Room reports & incidents"}
                    </span>
                  </article>
                </div>
                <nav className="ops-tabs operations-views" aria-label="Operations views">{[['overview','Overview'],...(canEvents?[['readiness','Event readiness']]:[]),['issues','Issues'],['approvals','Approvals']].map(([key,label])=><button key={key} aria-pressed={view===key} onClick={()=>setView(key)}>{label}</button>)}</nav>
                {view==='overview'?<section className="operations-next"><header><h3>Next actions</h3><span>Updates automatically</span></header><div>{canEvents?<><ActionLink href={`/admin/registrations?event=${selected}`} icon={<Users size={17}/>}>RSVP & guests</ActionLink><ActionLink href={`/admin/events?event=${selected}`} variant="secondary">Edit event</ActionLink></>:null}{canFinance?<ActionLink href={`/admin/orders?event=${encodeURIComponent(selected)}`} variant="secondary">Orders & payments</ActionLink>:null}</div><div className="operations-attention">{canEvents&&readiness<100?<button onClick={()=>setView('readiness')}><ClipboardCheck size={18}/><span><b>Finish event checks</b><small>{checks.filter(c=>c.status!=='passed').length} checks remaining</small></span><span aria-hidden="true">→</span></button>:null}{incidents.length||data.alerts.length?<button onClick={()=>setView('issues')}><ShieldAlert size={18}/><span><b>Review open issues</b><small>{incidents.length} incidents · {data.alerts.length} system alerts</small></span><span aria-hidden="true">→</span></button>:null}{data.approvals.filter(a=>(!a.event_slug||a.event_slug===selected)&&a.status==='pending').length?<button onClick={()=>setView('approvals')}><Users size={18}/><span><b>Approvals waiting</b><small>Review requests from your team</small></span><span aria-hidden="true">→</span></button>:null}</div></section>:null}
                {role === "owner" && data.background && view === "overview" ? <section className="operations-background" aria-labelledby="background-heading">
                  <header><h3 id="background-heading">Delivery & background work</h3><span>Last completed work, separate from website availability</span></header>
                  <ul>{data.background.jobs.map(job => <li key={job.key}><div><b>{job.label}</b><small>{job.lastSuccessAt ? `Last successful run ${new Date(job.lastSuccessAt).toLocaleString("en-GH")}` : "No successful run recorded yet"}</small></div><span data-state={job.status}>{({ healthy: "Up to date", running: "Running", stale: "Needs attention", needs_review: "Needs review", not_observed: "Awaiting first run" })[job.status]}</span></li>)}</ul>
                  {data.background.exceptions.length ? <div className="operations-exception-list">{data.background.exceptions.map(item => <a key={item.key} href={item.href}><div><b>{item.count} {item.label}</b><small>Oldest waiting {new Date(item.oldestAt).toLocaleString("en-GH")}</small></div><span>{item.state === "retry_scheduled" ? "Retry scheduled" : "Review"} →</span></a>)}</div> : <p>No waiting payment checks or delivery exceptions found.</p>}
                  <p className="operations-background-note">A successful run means the job finished. Provider delivery and settlement are checked separately.</p>
                </section> : null}
                {journey && view==='overview' ? (
                  <section className="operations-journey">{data.analyticsBaseline ? <p>Analytics start {new Date(data.analyticsBaseline).toLocaleString("en-GB", {timeZone:"Africa/Accra"})} (Accra). Admission and support totals remain current.</p> : null}
                    <header>
                      <div>
                        <BarChart3 size={18} />
                        <span>
                          <b>{data.analyticsBaseline ? "Ticket journey since reset" : "30-day ticket journey"}</b>
                          <small>
                            Event views through to completed payments.
                          </small>
                        </span>
                      </div>
                      <p>
                        <Download size={13} />{" "}
                        {data.acquisition.pwa_installed ?? 0} app installs ·{" "}
                        <Share2 size={13} /> {journey.shares} shares
                      </p>
                    </header>
                    <div>
                      <span>
                        <b>{journey.eventViews}</b> event views
                      </span>
                      <i>→</i>
                      <span>
                        <b>{journey.checkoutViews}</b> checkout views
                      </span>
                      <i>→</i>
                      <span>
                        <b>{journey.checkoutStarts}</b> checkout starts
                      </span>
                      <i>→</i>
                      <span>
                        <b>{journey.paymentAttempts}</b> payment attempts
                      </span>
                      <i>→</i>
                      <span>
                        <b>{journey.paymentsConfirmed}</b> paid
                      </span>
                    </div>
                  </section>
                ) : null}
                <div className="operations-grid">
                  {canFinance ? (
                    <section hidden={view!=='overview'}>
                      <header>
                        <RefreshCw />
                        <div>
                          <b>Official ticket returns</b>
                          <span>Original passes remain live until finance confirms the replacement and refund.</span>
                        </div>
                      </header>
                      {data.returns.filter((item) => item.eventSlug === selected).length ? data.returns.filter((item) => item.eventSlug === selected).map((item) => (
                        <article key={item.id}>
                          <span><b>{item.attendeeEmail}</b><small>{money(item.faceValueMinor)} · {item.waitlistDemand} waiting · {item.status}</small></span>
                          <i>{item.ticketId.slice(-8).toUpperCase()}</i>
                        </article>
                      )) : <p>No return requests for this Night.</p>}
                    </section>
                  ) : null}
                  {canEvents ? (
                    <section hidden={view!=='readiness'}>
                      <header>
                        <ClipboardCheck />
                        <div>
                          <b>Readiness</b>
                          <span>
                            Tap a check to move pending → passed → blocked.
                          </span>
                        </div>
                        <button
                          onClick={() =>
                            void act({
                              action: "run_rehearsal",
                              eventSlug: selected,
                            })
                          }
                        >
                          Check setup
                        </button>
                      </header>
                      {checks.map((item) => (
                        <button
                          key={item.checkKey}
                          className={item.status}
                          title={item.note ?? undefined}
                          onClick={() =>
                            void act({
                              action: "readiness",
                              eventSlug: selected,
                              checkKey: item.checkKey,
                              status:
                                item.status === "pending"
                                  ? "passed"
                                  : item.status === "passed"
                                    ? "blocked"
                                    : "pending",
                            })
                          }
                        >
                          <i>
                            {item.status === "passed" ? (
                              <Check size={13} />
                            ) : item.status === "blocked" ? (
                              <AlertTriangle size={13} />
                            ) : null}
                          </i>
                          <span>{item.label}</span>
                          <small>{item.status}</small>
                        </button>
                      ))}
                    </section>
                  ) : null}
                  {canEvents ? (
                    <section hidden={view!=='readiness'}>
                      <header>
                        <Radio />
                        <div>
                          <b>Doors & devices</b>
                          <span>
                            Only devices seen in the last two minutes count
                            live.
                          </span>
                        </div>
                      </header>
                      {devices.length ? (
                        devices.map((item) => (
                          <article key={item.id}>
                            <span>
                              <b>{item.gate}</b>
                              <small>
                                {item.accountEmail} · seen{" "}
                                {new Date(item.lastSeenAt).toLocaleTimeString(
                                  [],
                                  { hour: "2-digit", minute: "2-digit" },
                                )}
                              </small>
                            </span>
                            <i>
                              {item.pendingOfflineScans
                                ? `${item.pendingOfflineScans} queued`
                                : "Synced"}
                            </i>
                          </article>
                        ))
                      ) : (
                        <p>No gate device has checked in yet.</p>
                      )}
                    </section>
                  ) : null}
                  {canEvents ? (
                    <section hidden={view!=='issues'}>
                      <header>
                        <AlertTriangle />
                        <div>
                          <b>Incidents</b>
                          <span>
                            What happened, who owns it, and whether it is over.
                          </span>
                        </div>
                        <button onClick={incident}>Log</button>
                      </header>
                      {incidents.length ? (
                        incidents.map((item) => (
                          <article key={item.id}>
                            <span>
                              <b>{item.title}</b>
                              <small>{item.detail}</small>
                            </span>
                            <button
                              onClick={() =>
                                void act({
                                  action: "incident_status",
                                  id: item.id,
                                  status: "resolved",
                                })
                              }
                            >
                              Resolve
                            </button>
                          </article>
                        ))
                      ) : (
                        <p>No open incidents.</p>
                      )}
                    </section>
                  ) : null}
                  <section hidden={view!=='approvals'}>
                    <header>
                      <Users />
                      <div>
                        <b>High-risk approvals</b>
                        <span>
                          Only your role&apos;s approvals appear. Requester and
                          approver must be different people.
                        </span>
                      </div>
                    </header>
                    {data.approvals
                      .filter(
                        (item) =>
                          !item.event_slug || item.event_slug === selected,
                      )
                      .map((item) => (
                        <article key={item.id}>
                          <span>
                            <b>{approvalDetail(item).removeEvent ? "Cancellation & removal" : item.kind.replaceAll("_", " ")}</b><small>{approvalDetail(item).reason}</small>
                            <small>
                              {item.requested_by_email} · {item.status}
                              {item.failure_reason
                                ? ` · ${item.failure_reason}`
                                : ""}
                            </small>
                          </span>
                          {item.status === "pending" ? (
                            <div>
                              <button
                                onClick={() =>
                                  void act({
                                    action: "approval",
                                    approvalId: item.id,
                                    decision: "approve",
                                  })
                                }
                              >
                                Approve
                              </button>
                              <button
                                onClick={() =>
                                  void act({
                                    action: "approval",
                                    approvalId: item.id,
                                    decision: "reject",
                                  })
                                }
                              >
                                Reject
                              </button>
                            </div>
                          ) : null}
                        </article>
                      ))}
                    {canEvents ? (
                      <button
                        className="operations-danger"
                        onClick={() => protectedAction("request_cancellation")}
                      >
                        Request cancellation
                      </button>
                    ) : null}
                    {canFinance ? (
                      <button
                        className="operations-danger"
                        onClick={() => protectedAction("request_mass_refund")}
                      >
                        Request mass refund
                      </button>
                    ) : null}
                  </section>
                </div>
                {data.alerts.length ? (
                  <section className="operations-alerts" hidden={view!=='issues'}>
                    <header>
                      <ShieldAlert />
                      <b>System alerts</b>
                    </header>
                    {data.alerts.map((item) => (
                      <article key={item.id}>
                        <span>
                          <b>{item.message}</b>
                          <small>
                            {item.source} · {item.detail ?? item.severity}
                          </small>
                        </span>
                        <button
                          onClick={() =>
                            void act({
                              action: "alert_status",
                              id: item.id,
                              status: "resolved",
                            })
                          }
                        >
                          Resolve
                        </button>
                      </article>
                    ))}
                  </section>
                ) : null}
              </>
            ) : (
              <div className="curation-empty">
                No approved event is ready for operations.
              </div>
            )}
          </>
        )}
        {message ? (
          <p className="ops-message" role="status">
            {message}
          </p>
        ) : null}
      </section>
    </main>
  );
}
