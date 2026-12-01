"use client";
import { useEffect, useState } from "react";
import { operationsFetch } from "../../../lib/operations-client";
import type { EventTablePaymentSettings } from "../../../lib/event-table-payment-policy";

type Settings = EventTablePaymentSettings & { revision: string };
type Data = { settings: Settings | null; tiers: { id: string; name: string }[]; seevReady: boolean };

export default function EventTablePayments({ slug }: { slug: string }) {
  const url = `/api/admin/events/table-payments?event=${encodeURIComponent(slug)}`;
  const [data, setData] = useState<Data | null>(null);
  const [momo, setMomo] = useState<Settings["momoProvider"]>("paystack");
  const [enabled, setEnabled] = useState<string[]>([]);
  const [deadline, setDeadline] = useState("");
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    operationsFetch(url, { signal: controller.signal, cache: "no-store" }).then(async response => {
      if (!response.ok) throw new Error("Payment settings could not be loaded.");
      const current = await response.json() as Data;
      if (controller.signal.aborted) return;
      setData(current);
      setMomo(current.settings?.momoProvider ?? "paystack");
      setEnabled([...(current.settings?.tableDepositTierIds ?? [])]);
      setDeadline(current.settings?.balanceDueAt?.slice(0, 16) ?? "");
    }).catch(() => { if (!controller.signal.aborted) setMessage("Payment settings could not be loaded."); });
    return () => controller.abort();
  }, [url]);

  async function publish() {
    if (!data || !preview || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await operationsFetch(url, { method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ momoProvider: momo, tableDepositTierIds: momo === "seevplus" ? enabled : [],
          balanceDueAt: deadline ? `${deadline}:00.000Z` : null, revision: data.settings?.revision ?? null }) });
      const result = await response.json() as { settings?: Settings; error?: string };
      if (!response.ok || !result.settings) throw new Error(result.error ?? "Payment settings could not be published.");
      setData({ ...data, settings: result.settings });
      setPreview(false);
      setMessage("Payment settings published for this event.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Payment settings could not be published.");
    } finally { setBusy(false); }
  }

  return <details className="ops-section">
    <summary>MoMo &amp; table deposits</summary>
    {message && <p role="status">{message}</p>}
    {data ? <fieldset disabled={busy}>
      <p>Cards stay on Paystack. Changes apply to new checkouts only.</p>
      {!data.settings && <p>This event still uses its existing payment options until you publish.</p>}
      {!data.seevReady && <p>SeevCash is not verified on this server yet.</p>}
      <label>Mobile money <select value={momo} onChange={event => {
        const choice = event.target.value === "seevplus" ? "seevplus" : "paystack";
        setMomo(choice); if (choice === "paystack") setEnabled([]); setPreview(false);
      }}><option value="paystack">Paystack</option><option value="seevplus" disabled={!data.seevReady}>SeevCash</option></select></label>
      {momo === "seevplus" && <>
        <p>Offer an optional 40% deposit on these VIP tables. Tickets are issued after the balance clears.</p>
        {data.tiers.length === 0 && <p>Save at least one VIP table tier first.</p>}
        {data.tiers.map(tier => <label key={tier.id}><input type="checkbox" checked={enabled.includes(tier.id)}
          onChange={event => { setEnabled(event.target.checked ? [...enabled, tier.id] : enabled.filter(id => id !== tier.id)); setPreview(false); }} /> {tier.name}</label>)}
        {enabled.length > 0 && <label>Balance deadline (Ghana time) <input type="datetime-local" value={deadline}
          onChange={event => { setDeadline(event.target.value); setPreview(false); }} /></label>}
      </>}
      {preview ? <div aria-live="polite"><p><b>Preview:</b> {momo === "seevplus" ? "SeevCash" : "Paystack"} for MoMo, Paystack for cards.
        {momo === "seevplus" && enabled.length ? ` Optional 40% deposit: ${data.tiers.filter(tier => enabled.includes(tier.id)).map(tier => tier.name).join(", ")}. Balance due ${deadline.replace("T", " ")} Ghana time.` : " No new table deposits."}</p>
        <button type="button" onClick={publish}>Publish payment settings</button></div>
        : <button type="button" disabled={enabled.length > 0 && !deadline} onClick={() => setPreview(true)}>Preview payment settings</button>}
    </fieldset> : !message && <p>Loading payment settings…</p>}
  </details>;
}
