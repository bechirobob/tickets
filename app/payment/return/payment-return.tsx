"use client";

import BookingProgress from "../../booking-progress";
import BrandLogo from "../../brand-logo";
import Link from "next/link";
import EventPassIdentity from "../../event-pass-identity";
import { tableBalancePath } from "../../../lib/event-table-payment-policy";
import { guestListSlug } from "../../../lib/guest-list";
import { AlertCircle, CheckCircle2, Clock3, ShieldCheck, Smartphone, Ticket } from "lucide-react";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";

export default function PaymentReturn({ identity }: { identity: ComponentProps<typeof EventPassIdentity> | null }) {
  const params = useSearchParams();
  const reference = params.get("reference") ?? "";
  const claim = params.get("claim") ?? "";
  const resumeCheckout = params.get("pending") === "1";
  const [state, setState] = useState<"checking" | "ready" | "failed" | "declined" | "cancelled">("checking");
  const verifiedGuestList = useRef(false);
  const prompt = params.get("prompt") === "1";
  const [eventSlug, setEventSlug] = useState("");
  const [message, setMessage] = useState(() => params.get("pending") === "1"
    ? "Your payment hasn’t given us an answer yet. We’re checking it. Don’t pay again."
    : params.get("prompt") === "1"
    ? "Keep your phone close. Approve the MoMo prompt and we’ll handle the rest."
    : "Checking your payment. Nearly time to tell the group chat.");

  useEffect(() => {
    if (verifiedGuestList.current) return;
    // Keep the one-time claim in the URL until verification completes. Clearing
    // it updates useSearchParams, aborts this effect and loses the return context.
    // The final location.replace removes it from history; Referrer-Policy is
    // no-referrer. A refresh while checking can therefore safely resume.
    let cancelled = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    const check = async () => {
      attempt += 1;
      try {
        const response = await fetch(!reference || !claim ? "/api/customer/session?paymentReturn=1" : "/api/customer/session", !reference || !claim ? {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
          cache: "no-store",
        } : {
          method: "POST",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ reference, claim, resumeCheckout }),
        });
        const result = await response.json() as { pending?: boolean; authorizationUrl?: string; signedIn?: boolean; eventSlug?: string; balanceUrl?: string; error?: string; paymentOutcome?: "declined" | "cancelled" };
        if (cancelled) return;
        if (response.status === 202 && result.authorizationUrl) {
          const url = new URL(result.authorizationUrl);
          if (url.origin === "https://pay.seevplus.com" && !url.username && !url.password) {
            window.location.replace(url.href);
            return;
          }
        }
        if (response.ok && result.signedIn) {
          const purchasedEvent = result.eventSlug ?? "";
          try { sessionStorage.removeItem(`bct:payment-attempt:${purchasedEvent}`); } catch { /* Storage is optional. */ }
          if (purchasedEvent && result.balanceUrl === tableBalancePath(purchasedEvent)) {
            window.location.replace(tableBalancePath(purchasedEvent));
            return;
          }
          setEventSlug(purchasedEvent);
          setState("ready");
          setMessage("You’re in. Your ticket is ready in My Nights.");
          if (identity && purchasedEvent === guestListSlug) {
            verifiedGuestList.current = true;
            window.history.replaceState(null, "", `/payment/return?event=${guestListSlug}`);
            return;
          }
          timer = setTimeout(() => window.location.replace(purchasedEvent ? `/my-nights/${encodeURIComponent(purchasedEvent)}?welcome=1` : "/my-nights?welcome=1"), 700);
          return;
        }
        if (response.status === 202 && attempt < 72) {
          timer = setTimeout(check, 2500);
          return;
        }
        if (identity && response.status === 409 && result.paymentOutcome) {
          try { sessionStorage.removeItem(`bct:payment-attempt:${guestListSlug}`); } catch { /* Storage is optional. */ }
          setState(result.paymentOutcome);
          setMessage(result.paymentOutcome === "cancelled"
            ? "Your ticket hasn’t been issued. You can return to checkout when you’re ready."
            : "Your ticket hasn’t been issued. Return to checkout to try again.");
          return;
        }
        setState("failed");
        setMessage(result.error ?? "We’re still checking your payment. Your ticket lands once it clears.");
      } catch {
        if (cancelled) return;
        if (attempt < 72) timer = setTimeout(check, 2500);
        else {
          setState("failed");
          setMessage("This payment’s taking its time. Your order is saved. Don’t pay again.");
        }
      }
    };
    void check();
    return () => { cancelled = true; controller.abort(); clearTimeout(timer); };
  }, [reference, claim, resumeCheckout, identity]);

  const ready = state === "ready" && (!identity || eventSlug === guestListSlug);
  const retry = state === "cancelled" || state === "declined";
  const title = ready ? (identity ? "Payment confirmed" : "All sorted.")
    : state === "cancelled" ? "Payment cancelled"
    : state === "declined" ? "Payment didn’t go through"
    : state === "failed" ? (identity ? "Payment not confirmed" : "A small hold-up.")
    : prompt ? "Approve your payment" : "Confirming your payment";
  const detail = identity && ready ? "Your ticket is ready." : message;
  const ticketHref = eventSlug ? `/my-nights/${encodeURIComponent(eventSlug)}?welcome=1` : "/my-nights";

  return (
    <main className="payment-return payment-return--box-office ticket-outcome" data-payment-state={state}>
      <header className="payment-outcome-header"><Link href="/" aria-label="BeCore Tickets home" className="night-brand-link"><BrandLogo /></Link></header>
      <div className="ticket-outcome__body" aria-labelledby="payment-outcome-title">
        {identity && !ready ? <EventPassIdentity {...identity} /> : null}
        <span className="ticket-outcome__icon" aria-hidden="true">
          {ready ? <CheckCircle2 /> : retry || state === "failed" ? <AlertCircle /> : prompt ? <Smartphone /> : <Clock3 />}
        </span>
        {ready && !identity ? <p className="eyebrow">Payment confirmed</p> : null}
        <h1 id="payment-outcome-title">{title}</h1>
        <p role="status" aria-atomic="true">{detail}</p>
        {identity ? null : <BookingProgress active={ready ? "Confirmation" : "Processing"} />}
        {ready ? (
          <div className="payment-confirmation-stub">
            {identity ? <EventPassIdentity {...identity} /> : <strong>BeCore Tickets</strong>}
            <Link href={ticketHref}>{identity ? <><Ticket size={18} aria-hidden="true" /> Open digital ticket</> : "Open My Night"}</Link>
          </div>
        ) : null}
        {ready && identity ? <Link className="ticket-outcome__secondary" href={`/my-nights/${guestListSlug}?view=purchase`}>View receipt</Link> : null}
        {!ready && identity ? <span className="ticket-outcome__provider"><ShieldCheck size={16} aria-hidden="true" /> Paystack</span> : null}
        {retry && identity
          ? <Link className="ticket-outcome__primary" href={`/checkout/${guestListSlug}`}>Return to checkout</Link>
          : !ready && (!identity || state === "failed") ? <Link className="ticket-outcome__secondary" href="/my-nights">Open My Nights</Link> : null}
        {!ready && !identity ? <span><ShieldCheck size={15} aria-hidden="true" /> Once payment clears, your ticket is right here.</span> : null}
      </div>
    </main>
  );
}
