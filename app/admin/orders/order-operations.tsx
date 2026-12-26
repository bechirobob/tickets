"use client";

import { paymentProviderLabel } from "../../../lib/payment-provider-label";
import { Button } from '@/components/boardui/components/base/buttons/button';
import { useSearchParams } from "next/navigation";
import { Input } from '@/components/boardui/components/base/input/input';
import { Pagination } from '@/components/boardui/components/base/pagination/pagination';
import { Table, TableHeader, TableColumn, TableBody, TableRow, TableCell } from '@/components/boardui/components/base/table/table';
import { RecordDialog } from '@/components/workspace/record-dialog';

import { operationsFetch } from "../../../lib/operations-client";

import { CircleDollarSign, Loader2, Mail, RefreshCcw, RotateCcw } from "lucide-react";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import OperationsNav from "../operations-nav";
import ProviderCaseForm, { type ChargeRefundTarget } from "./provider-case-form";
import type { ProviderCase, ReviewCapture } from "../../../lib/provider-operation-tracking";
import type { StaffRole } from "../../../lib/admin-session";

type InstallmentCharge = { id: string; amountMinor: number; state: string; providerReference: string | null; reviewCapture?: ReviewCapture };
type Order = { installment?: {collectedMinor:number;balanceMinor:number;charges:InstallmentCharge[]}|null; id: string; reference: string; eventSlug: string; eventTitle: string; ticketType: string; unitQuantity: number; quantity: number; totalAmountMinor: number; refundedAmountMinor: number; currency: string; customerEmail: string; customerPhone: string; customerName: string | null; status: string; paymentProvider: string; providerStatus: string | null; providerReference: string | null; paymentEnvironment: string | null; failureReason: string | null; refundStatus: string | null; disputeStatus: string | null; createdAt: string; paidAt: string | null; checkedInCount: number; paymentVerifiedAt: string | null; issuedTicketCount: number; deliveryStatus: string | null; providerCases: ProviderCase[] };
type Run = { id: string; period_start: string; period_end: string; status: string; matched_count: number; mismatch_count: number; missing_count: number };
type Settlement = { id: string; event_slug: string; gross_minor: number; booking_fees_minor: number; refunds_minor: number; net_ticket_sales_minor: number; currency: string; status: string; period_end: string };
type Dispute = { id: string; reference: string; status: string; category: string | null; amount_minor: number | null; due_at: string | null };

const money = (minor: number, currency: string) => new Intl.NumberFormat("en-GH", { style: "currency", currency }).format(minor / 100);

function hasGateway(order: Order) {
  return order.paymentProvider === "paystack" || order.paymentProvider === "seevplus";
}

function providerName(order: Order) {
  const test = order.paymentEnvironment === "sandbox" || order.paymentEnvironment === "test";
  return paymentProviderLabel(order.paymentProvider) + (test && hasGateway(order) ? " · Test" : "");
}

function orderStatus(order: Order) {
  const free = order.paymentProvider === "rsvp" || order.paymentProvider === "complimentary";
  return free && order.status === "paid" ? "confirmed" : order.status.replaceAll("_", " ");
}

function ChargeHistory({ charge, currency, onRecord }: { charge: InstallmentCharge; currency: string; onRecord: (target: ChargeRefundTarget) => void }) {
  const capture = charge.reviewCapture;
  if (!capture) return <p>{money(charge.amountMinor,currency)} · {charge.state.replaceAll("_"," ")}<br/><small>{charge.providerReference ?? "Awaiting provider reference"}</small></p>;
  const { remainingMinor } = capture;
  return <div>
    <p>{money(charge.amountMinor,currency)} · Captured, not credited (in review)<br/><small>{charge.providerReference}</small></p>
    {capture.refunds.map(refund => <small key={refund.id}>Completed refund recorded: {money(refund.amountMinor,currency)} · {refund.caseReference}</small>)}
    {remainingMinor > 0 && (capture.canRecord
      ? <Button variant="secondary" onClick={() => onRecord({ id: charge.id, providerReference: charge.providerReference, transactionId: capture.transactionId, remainingMinor })}>Record charge refund</Button>
      : <small>Check the order status and resolve any pending refund before recording this charge refund.</small>)}
  </div>;
}

export default function OrderOperations({ actor, role, initialEvent = "", initialStatus = "", initialProvider = "", initialRemoved = false }: { actor: string; role: StaffRole; initialEvent?: string; initialStatus?: string; initialProvider?: string; initialRemoved?: boolean }) {
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const request = useRef<AbortController | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [view, setView] = useState("orders");
  const [provider, setProvider] = useState(initialProvider);
  const [eventSlug, setEventSlug] = useState(initialEvent);
  const [caseTarget, setCaseTarget] = useState<{ order: Order; charge?: ChargeRefundTarget } | null>(null);
  const [events, setEvents] = useState<Array<{ slug: string; title: string }>>([]);
  const [includeRemoved, setIncludeRemoved] = useState(initialRemoved);
  const [orders, setOrders] = useState<Order[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [settlements, setSettlements] = useState<Settlement[]>([]);
  const [disputes, setDisputes] = useState<Dispute[]>([]);
  const params = useSearchParams();
  const initialReference = useRef(params.get("reference")?.slice(0, 120) ?? "");
  const [query, setQuery] = useState(params.get("reference")?.slice(0, 120) ?? "");
  const [status, setStatus] = useState(initialStatus);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [total, setTotal] = useState(0);
  const [message, setMessage] = useState("");
  const [working, setWorking] = useState("");

  const load = useCallback(async (requestedPage = page) => {
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    setLoading(true); setLoadError("");
    const params = new URLSearchParams(); if (query) params.set("q", query); if (status) params.set("status", status); params.set("page", String(requestedPage)); if (provider) params.set("provider", provider); if (eventSlug) params.set("event", eventSlug); if (includeRemoved) params.set("removed", "1");
    const response = await operationsFetch(`/api/admin/orders?${params}`, { cache: "no-store", signal: controller.signal });
    if (controller.signal.aborted) return;
    const data = await response.json() as { orders?: Order[]; events?: Array<{ slug: string; title: string }>; total?: number; page?: number; pageSize?: number; reconciliationRuns?: Run[]; settlements?: Settlement[]; disputes?: Dispute[]; error?: string };
    if (controller.signal.aborted) return;
    setLoading(false);
    if (!response.ok) { setLoadError(data.error ?? "Orders could not be loaded."); return; }
    setEvents(data.events ?? []); setOrders(data.orders ?? []); setSelectedOrder(current=>current?(data.orders??[]).find(order=>order.id===current.id)??null:null); setRuns(data.reconciliationRuns ?? []); setSettlements(data.settlements ?? []); setDisputes(data.disputes ?? []);
    if (initialReference.current) {
      const reference = initialReference.current;
      initialReference.current = "";
      if (query === reference) setSelectedOrder(data.orders?.find(item => item.reference === reference) ?? null);
    }
    setTotal(data.total ?? 0); setPage(data.page ?? requestedPage); setPageSize(data.pageSize ?? 10);
  }, [page, query, status, provider, eventSlug, includeRemoved]);

  const initialLoad = useRef(load);
  useEffect(() => { void initialLoad.current(1); return () => request.current?.abort(); }, []);

  async function operate(action: string, order?: Order, extra: Record<string, unknown> = {}) {
    if (working) return;
    const key = `${action}:${order?.id ?? "all"}`; setWorking(key); setMessage("");
    let reason = "";
    let amountMinor: number | undefined;
    if (action === "refund") { reason = window.prompt("Why is this refund being issued?")?.trim() ?? ""; if (!reason) { setWorking(""); return; } }
    if (action === "refund" && order) { const amount = window.prompt(`Refund amount in ${order.currency}. Leave blank for the remaining full amount.`)?.trim(); if (amount) { amountMinor = Math.round(Number(amount) * 100); if (!Number.isInteger(amountMinor) || amountMinor < 1) { setMessage("Enter a valid refund amount."); setWorking(""); return; } } }
    try {
    const response = await operationsFetch("/api/admin/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, orderId: order?.id, reason, amountMinor, ...extra }) });
    const data = await response.json() as { error?: string; result?: string; evidence?: unknown };
    if (response.ok && data.evidence) { const blob = new Blob([JSON.stringify(data.evidence, null, 2)], { type: "application/json" }); const url = URL.createObjectURL(blob); const link = document.createElement("a"); link.href = url; link.download = `dispute-evidence-${String(extra.disputeId ?? "case")}.json`; link.click(); URL.revokeObjectURL(url); }
    setMessage(response.ok ? data.result ? `Operation completed: ${data.result.replaceAll("_", " ")}.` : "Operation completed." : data.error ?? "Operation failed.");
    await load(page);
    } catch { setMessage("The result could not be confirmed. Refresh orders before repeating a payment action."); }
    finally { setWorking(""); }
  }

  function search(event: FormEvent) { event.preventDefault(); void load(1); }

  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const firstVisible = total ? (page - 1) * pageSize + 1 : 0;
  const lastVisible = Math.min(total, page * pageSize);

  return <main className="ops-page workspace-boardui"><OperationsNav actor={actor} role={role} active="/admin/orders" />
    <section className="ops-main workspace-orders"><header><div><p>Finance and customer operations</p><h1>Orders & payments</h1></div><button onClick={() => operate("reconcile")} disabled={working !== ""}>{working === "reconcile:all" ? <Loader2 className="spin" size={15} /> : <RefreshCcw size={15} />} Reconcile Paystack (24h)</button></header>
      <nav className="ops-tabs" aria-label="Payment views">{Object.entries({ orders: "Orders", reconciliation: "Reconciliation", disputes: "Disputes", settlements: "Settlements" }).map(([key, label]) => <button key={key} aria-pressed={view === key} onClick={() => setView(key)}>{label}</button>)}</nav>
      {message ? <p className="ops-message" role="status">{message}</p> : null}
      {caseTarget ? <ProviderCaseForm key={caseTarget.charge?.id ?? caseTarget.order.id} order={caseTarget.order} charge={caseTarget.charge} onClose={() => setCaseTarget(null)} onSaved={async () => { await load(page); setCaseTarget(null); setMessage(caseTarget.charge ? "Refund evidence saved. The charge remains in review." : "Provider record saved. No payment or ticket status was changed."); }} /> : null}
      <section hidden={view !== "orders"}>
      <details className="ops-order-filters"><summary>Filter by event or payment method</summary><label>Event<select aria-label="Event" value={eventSlug} onChange={e => setEventSlug(e.target.value)}><option value="">All events</option>{events.map(event => <option key={event.slug} value={event.slug}>{event.title}</option>)}</select></label><label>Payment method<select aria-label="Payment method" value={provider} onChange={e => setProvider(e.target.value)}><option value="">All methods</option><option value="paystack">{paymentProviderLabel("paystack")}</option><option value="seevplus">{paymentProviderLabel("seevplus")}</option><option value="rsvp">{paymentProviderLabel("rsvp")}</option></select></label><label><input type="checkbox" checked={includeRemoved} onChange={e => setIncludeRemoved(e.target.checked)} /> Include removed events</label><button onClick={() => void load(1)}>Apply filters</button></details>
      <form className="workspace-order-search" onSubmit={search}><Input label="Search orders" value={query} onChange={setQuery} placeholder="Reference, customer, email or phone" fieldClassName="workspace-input" /><select aria-label="Order status" value={status} onChange={(event) => setStatus(event.target.value)}><option value="">All statuses</option><option value="payment_pending">Payment pending</option><option value="paid">Paid</option><option value="part_paid">Part paid</option><option value="expired">Expired</option><option value="failed">Failed</option><option value="refund_pending">Refund pending</option><option value="refunded">Refunded</option><option value="requires_refund">Needs refund</option><option value="disputed">Disputed</option></select><button>Search</button></form>
      {loading ? <p role="status">Loading orders…</p> : loadError ? <div role="alert"><p>{loadError}</p><Button onClick={()=>void load(page)}>Try again</Button></div> : <>
      <Table aria-label="Order results" size="sm"><TableHeader><TableColumn isRowHeader>Order</TableColumn><TableColumn>Payment</TableColumn><TableColumn><span className="sr-only">Actions</span></TableColumn></TableHeader><TableBody renderEmptyState={()=><p className="workspace-empty">No orders match this view.</p>}>{orders.map(order=><TableRow key={order.id} id={order.id}><TableCell><span className="workspace-record-name">{order.eventTitle}</span><span className="workspace-record-meta">{order.reference} · {order.customerName??'Guest'}</span></TableCell><TableCell><span className="workspace-record-name">{money(order.installment?.collectedMinor ?? order.totalAmountMinor,order.currency)}{order.installment ? " received" : ""}</span>{order.installment ? <span className="workspace-record-meta">{money(order.installment.balanceMinor,order.currency)} remaining</span> : null}<span className="workspace-record-meta">{providerName(order)} · {orderStatus(order)}</span></TableCell><TableCell><Button variant="ghost" aria-label={`Open order ${order.reference}`} onClick={()=>setSelectedOrder(order)}>Open</Button></TableCell></TableRow>)}</TableBody></Table>
      <div className="suite-pagination"><p>Showing {firstVisible}–{lastVisible} of {total}</p><Pagination page={page} totalPages={pageCount} onChange={value=>void load(value)} aria-label="Orders pages"/></div>
      </>}
      {selectedOrder ? <RecordDialog label="Order record" onClose={()=>setSelectedOrder(null)}><header><h2>{selectedOrder.reference}</h2><Button variant="secondary" onClick={()=>setSelectedOrder(null)}>Close order</Button></header><div className="workspace-order-record">{[selectedOrder].map(order=><article key={order.id}><section><h3>Order</h3><b>{order.eventTitle}</b><small>{order.reference}<br />{new Date(order.createdAt).toLocaleString("en-GH")}</small></section><section><h3>Customer</h3>{order.customerName ?? "Guest"}<small>{order.customerEmail}<br />{order.customerPhone}</small></section><section><h3>Tickets</h3>{order.unitQuantity} × {order.ticketType.replaceAll("-", " ")}<small>{order.quantity} admissions · {order.issuedTicketCount} active tickets · {order.checkedInCount} checked in</small><small>Confirmation email: {order.deliveryStatus ?? "not recorded"}</small></section><section><h3>Payment</h3><span className={`order-status ${order.status}`}>{orderStatus(order)}</span><small>{providerName(order)}{hasGateway(order) ? ` · ${order.providerStatus ?? "not confirmed"}` : ""}{order.refundStatus ? ` · Refund: ${order.refundStatus}` : ""}</small>{hasGateway(order) ? <><small>{order.paymentVerifiedAt ? "Payment verified" : "Payment not verified"} · Settlement: {(order.providerCases ?? []).find(item => item.kind === "settlement")?.status === "completed" ? "evidence recorded by staff" : (order.providerCases ?? []).some(item => item.kind === "settlement") ? "pending at provider (staff record)" : "not confirmed"}</small>{(order.providerCases ?? []).filter(item => item.kind === "refund").map(item => <small key={item.id}>External refund case: {item.status === "closed_unpaid" ? "closed without refund" : item.status} (staff record) · {money(item.amountMinor ?? 0, item.currency)} · {item.caseReference}</small>)}<small>{order.installment ? "See payment history for each charge" : order.providerReference ? `${paymentProviderLabel(order.paymentProvider)} reference · ${order.providerReference}` : "Awaiting provider reference"}{order.paymentProvider === "seevplus" ? " · Refunds through SeevCash support" : ""}</small></> : null}{order.failureReason ? <small>{order.failureReason}</small> : null}</section><section><h3>{order.installment ? "Booking total" : "Total"}</h3><b>{money(order.totalAmountMinor, order.currency)}</b>{order.installment ? <><p>Received {money(order.installment.collectedMinor,order.currency)} · Remaining {money(order.installment.balanceMinor,order.currency)}</p><small>Received is before any refunds, not proof of provider settlement.</small><details><summary>Payment history</summary>{order.installment.charges.map(charge=><ChargeHistory key={charge.id} charge={charge} currency={order.currency} onRecord={target=>{setSelectedOrder(null);setCaseTarget({order,charge:target});}} />)}</details></> : null}</section><section><h3>Actions</h3><div className="order-actions">{hasGateway(order) ? <button title="Verify payment" onClick={() => operate("verify", order)} disabled={working !== ""}><RefreshCcw size={14} /></button> : order.paymentProvider === "rsvp" ? <a href={`/admin/registrations?event=${order.eventSlug}`}>Manage RSVP</a> : null}{(order.status === "paid" || order.status === "requires_refund") && order.paymentProvider === "paystack" && !(order.providerCases ?? []).some(item => item.kind === "refund" && item.status !== "closed_unpaid") ? <button title="Start Paystack refund" onClick={() => operate("refund", order)} disabled={working !== ""}><RotateCcw size={14} /></button> : null}{hasGateway(order) && order.paymentVerifiedAt ? <button type="button" onClick={() => { setSelectedOrder(null); setCaseTarget({order}); }} disabled={working !== ""}>Provider record</button> : null}{order.status === "paid" ? <button title="Resend receipt and recovery" onClick={() => operate("resend", order)} disabled={working !== ""}><Mail size={14} /></button> : null}</div></section></article>)}</div></RecordDialog> : null}
      </section><div className="finance-panels" hidden={view === "orders"}><section hidden={view !== "reconciliation"}><h2><CircleDollarSign size={18} /> Paystack reconciliation</h2>{runs.length ? runs.slice(0, 5).map((run) => <article key={run.id}><b>{run.status}</b><span>{new Date(run.period_start).toLocaleDateString("en-GH")} · {run.matched_count} matched · {run.mismatch_count} mismatches · {run.missing_count} missing</span></article>) : <p>No reconciliation run yet.</p>}</section><section hidden={view !== "disputes"}><h2>Open disputes</h2>{disputes.length ? disputes.map((dispute) => <article key={dispute.id}><b>{dispute.reference}</b><span>{dispute.category ?? "Payment dispute"} · {dispute.status}{dispute.due_at ? ` · Due ${new Date(dispute.due_at).toLocaleString("en-GH")}` : ""}</span><div><button onClick={() => void operate("dispute_evidence", undefined, { disputeId: dispute.id })}>Evidence</button><button onClick={() => window.confirm("Accept this dispute with Paystack?") && void operate("dispute_resolve", undefined, { disputeId: dispute.id, resolution: "merchant-accepted" })}>Accept</button><a href="https://dashboard.paystack.com/#/disputes" target="_blank" rel="noopener noreferrer">Challenge in Paystack</a></div><p>To challenge this dispute, upload supporting documents and submit your response in Paystack. Downloaded ticket evidence has not been submitted to the provider.</p></article>) : <p>No open disputes recorded.</p>}</section><section hidden={view !== "settlements"}><h2>Reconciled ticket sales</h2><p>These sales calculations are not proof that Paystack or SeevCash settled funds. Record checked provider evidence on the relevant order.</p>{settlements.length ? settlements.slice(0, 8).map((settlement) => <article key={settlement.id}><b>{settlement.event_slug.replaceAll("-", " ")}</b><span>{money(settlement.net_ticket_sales_minor, settlement.currency)} net ticket sales · internal status: {settlement.status}</span></article>) : <p>Sales calculations appear after Paystack reconciliation.</p>}</section></div>
    </section></main>;
}
