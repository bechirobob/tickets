"use client";

import { eventImageUrl } from "../../event-images";
import BookingProgress from "../../booking-progress";
import BrandLogo from "../../brand-logo";
import Link from "next/link";
import Image from "next/image";
import "./checkout-panels.css";
import GuestListIdentity from "../../guest-list-identity";
import { guestListFeeLabel, guestListSlug } from "../../../lib/guest-list";
import { ArrowLeft, ArrowRight, Check, ChevronDown, ChevronRight, CreditCard, Gem, LockKeyhole, Minus, Plus, ShieldCheck, Smartphone, Table2, Wallet } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { ActionButton } from "../../action";
import type { CuratedEvent } from "../../events";
import { eventPresentationStyle } from "../../../lib/event-presentation";
import { formatGhanaCedis, type TicketTier } from "../../../lib/ticket-tiers";
import { trackProductMetric } from "../../../lib/client-analytics";

const subscribeToReadiness = () => () => {};
const clientIsReady = () => true;
const serverIsReady = () => false;

const paymentNetworks = [
  { id: "mtn", label: "MTN MoMo", icon: "/payment-providers/mtn-momo.svg" },
  { id: "telecel", label: "Telecel Cash", icon: "/payment-providers/telecel-cash.svg" },
  { id: "at", label: "AT Money", icon: "/payment-providers/at-money.svg" },
] as const;

function maxUnits(tier: TicketTier) {
  return Math.max(1, Math.min(tier.maxUnitsPerOrder, Math.floor(tier.remainingAdmissions / tier.admissionsPerUnit)));
}

export default function CheckoutForm({ installmentStepMinor, slug, event, feeBasisPoints, seevEnabled = false, seevCryptoEnabled = false, paystackEnabled = true }: { installmentStepMinor?: number; paystackEnabled?: boolean; seevEnabled?: boolean; seevCryptoEnabled?: boolean; slug: string; event: CuratedEvent; feeBasisPoints: number }) {
  const params = useSearchParams();
  const isShuko = slug === "shuko-clubhouse";
  const isGuestList = slug === guestListSlug;
  const twoStep = isShuko || isGuestList;
  const [initialSelection] = useState(() => {
    const requested = params.get("tier");
    const matched = event.ticketTiers.find(tier => tier.id === requested && tier.status === "available");
    const tier = matched ?? event.ticketTiers.find(tier => tier.status === "available") ?? event.ticketTiers[0];
    const requestedQuantity = Number(params.get("quantity"));
    const quantity = twoStep && matched && params.get("step") === "payment" && Number.isSafeInteger(requestedQuantity) && requestedQuantity > 0 && requestedQuantity <= maxUnits(tier) ? requestedQuantity : twoStep && !matched ? 0 : 1;
    return { id: tier.id, quantity };
  });
  const [paymentChoice,setPaymentChoice]=useState<"installment"|"balance">("balance");
  const ready = useSyncExternalStore(subscribeToReadiness, clientIsReady, serverIsReady);
  const [couponCode,setCouponCode]=useState('');
  const [couponMessage,setCouponMessage]=useState('');
  const [quoting,setQuoting]=useState(false);
  const [coupon,setCoupon]=useState<{code:string;tierId:string;quantity:number;discountMinor:number}|null>(null);
  const [quantity, setQuantity] = useState(initialSelection.quantity);
  const [selectedTierId, setSelectedTierId] = useState(initialSelection.id);
  const [momoProvider, setMomoProvider] = useState<"paystack" | "seevplus">(seevEnabled ? "seevplus" : "paystack");
  const [network, setNetwork] = useState("mtn");
  const [paymentMethod, setPaymentMethod] = useState<"mobile_money" | "card" | "crypto" | null>(isGuestList && paystackEnabled ? "card" : null);
  const [message, setMessage] = useState("");
  const [invalidField, setInvalidField] = useState<"name" | "email" | "phone" | "payment" | "policies" | null>(null);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [feePercent, setFeePercent] = useState(feeBasisPoints / 100);
  const [isPaying, setIsPaying] = useState(false);
  const [platformAnnouncementsOptIn, setPlatformAnnouncementsOptIn] = useState(false);
  const [acceptedPolicies, setAcceptedPolicies] = useState(false);
  const paying = useRef(false);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const previousStep = useRef(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  const phoneInput = useRef<HTMLInputElement>(null);
  const paymentMethodChoice = useRef<HTMLInputElement>(null);
  const policyChoice = useRef<HTMLInputElement>(null);
  const paymentAttempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const paymentProvider = paymentMethod === "card" ? "paystack" : paymentMethod === "crypto" ? "seevplus" : momoProvider;
  const selectedTier = event.ticketTiers.find((tier) => tier.id === selectedTierId) ?? event.ticketTiers[0];
  const ticketTotalMinor = quantity * selectedTier.priceMinor;
  const activeCoupon=coupon?.tierId===selectedTierId&&coupon.quantity===quantity?coupon:null;
  const discountMinor=activeCoupon?.discountMinor??0;
  const feeMinor = useMemo(() => Math.round((ticketTotalMinor-discountMinor) * feePercent / 100), [ticketTotalMinor,discountMinor,feePercent]);
  const totalMinor = ticketTotalMinor-discountMinor+feeMinor;
  const dueMinor=installmentStepMinor && paymentChoice === "installment" ? Math.min(totalMinor,installmentStepMinor) : totalMinor;
  async function applyCoupon(){
    if(quoting||isPaying)return;setQuoting(true);setCouponMessage('');setCoupon(null);
    try{const r=await fetch('/api/payments/quote',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({eventSlug:slug,tierId:selectedTierId,quantity,code:couponCode}),signal:AbortSignal.timeout(15000)});const d=await r.json() as {discountMinor:number;error?:string};if(!r.ok)throw new Error(d.error??'The code could not be applied.');setCoupon({code:couponCode.trim().toUpperCase(),tierId:selectedTierId,quantity,discountMinor:d.discountMinor});setCouponMessage('Discount applied.');}catch(e){setCouponMessage(e instanceof Error?e.message:'Try again.');}finally{setQuoting(false);}
  }
  const admissionCount = quantity * selectedTier.admissionsPerUnit;
  const paymentStep = twoStep && params.get("step") === "payment" && params.get("tier") === selectedTierId && Number(params.get("quantity")) === quantity && quantity > 0 && selectedTier.status === "available" && quantity <= maxUnits(selectedTier);
  const choosingTickets = twoStep && !paymentStep;
  const visibleTiers = event.ticketTiers.filter(tier => tier.status !== "hidden");

  const guestListTable = (tier: TicketTier) => tableTier(tier) || tier.roomBadge === "VIP" && tier.admissionsPerUnit > 1;

  useEffect(() => {
    if (previousStep.current === paymentStep) return;
    previousStep.current = paymentStep;
    stepHeading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [paymentStep]);

  function changeStep(toPayment: boolean) {
    if (paying.current || quoting || (toPayment && (!quantity || selectedTier.status !== "available"))) return;
    const url = new URL(window.location.href);
    if (toPayment) {
      url.searchParams.set("step", "payment");
      url.searchParams.set("tier", selectedTierId);
      url.searchParams.set("quantity", String(quantity));
      window.history.pushState(null, "", url);
    } else {
      url.searchParams.delete("step");
      url.searchParams.delete("quantity");
      window.history.replaceState(null, "", url);
    }
  }

  useEffect(() => {
    fetch(`/api/config/booking-fee?event=${encodeURIComponent(slug)}`)
      .then(async (response): Promise<{ percentage?: number } | null> =>
        response.ok ? response.json() as Promise<{ percentage?: number }> : null,
      )
      .then((data) => {
        if (typeof data?.percentage === "number") setFeePercent(data.percentage);
      })
      .catch(() => undefined);
  }, [slug]);

  async function continueToPay() {
    if (choosingTickets || !ready || quoting || paying.current || (!paystackEnabled && !seevEnabled)) return;
    if (!paymentMethod) {
      setMessage("Choose a payment method before continuing.");
      setInvalidField("payment");
      paymentMethodChoice.current?.focus();
      return;
    }
    if (!fullName.trim()) {
      setMessage("Add your full name so we know who the ticket belongs to.");
      setInvalidField("name");
      nameInput.current?.focus();
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email.trim())) {
      setMessage("Add a valid email for your ticket and receipt.");
      setInvalidField("email");
      emailInput.current?.focus();
      return;
    }
    const normalizedPhone = phone.replace(/[^\d+]/gu, "");
    if (normalizedPhone.length < 7 || normalizedPhone.length > 40) {
      setMessage("Add a reachable phone number before continuing.");
      setInvalidField("phone");
      phoneInput.current?.focus();
      return;
    }
    if (!acceptedPolicies) {
      setMessage("Tick the ticket terms, refund rules and privacy checkbox to continue.");
      setInvalidField("policies");
      policyChoice.current?.focus();
      return;
    }
    setIsPaying(true);
    paying.current = true;
    trackProductMetric("checkout_started", slug);
    setMessage(isGuestList && paymentMethod === "card" ? "Continue in Paystack to authorise your payment." : paymentMethod === "crypto" ? "Opening SeevCash’s secure USDC checkout…" : paymentProvider === "seevplus" ? "Opening SeevCash’s secure MoMo checkout…" : paymentMethod === "mobile_money" ? "Sending the MoMo prompt to your phone…" : "Opening Paystack's secure card checkout…");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const payload = JSON.stringify({ eventSlug: slug, ticketTierId: selectedTier.id, quantity, paymentMethod, paymentProvider, network: paymentProvider === "paystack" && paymentMethod === "mobile_money" ? network : undefined, email, phone, fullName, acceptedPolicies, platformAnnouncementsOptIn, offer: params.get("offer"), promoterCode: params.get("ref"), couponCode:activeCoupon?.code??"", expectedTotalMinor: totalMinor, paymentChoice: installmentStepMinor ? paymentChoice : undefined });
      const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload))), (byte) => byte.toString(16).padStart(2, "0")).join("");
      const storageKey = `bct:payment-attempt:${slug}`;
      if (!paymentAttempt.current) {
        try { paymentAttempt.current = JSON.parse(sessionStorage.getItem(storageKey) ?? "null"); } catch { /* In-memory retry protection still applies. */ }
      }
      if (paymentAttempt.current?.fingerprint !== fingerprint) paymentAttempt.current = { fingerprint, key: crypto.randomUUID() };
      try { sessionStorage.setItem(storageKey, JSON.stringify(paymentAttempt.current)); } catch { /* Storage is optional. */ }
      const response = await fetch("/api/payments/initialize", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": paymentAttempt.current!.key },
        body: payload,
        signal: controller.signal,
      });
      const data = await response.json() as { authorizationUrl?: string; nextUrl?: string; error?: string; retryable?: boolean; feeBasisPoints?: number };
      if (typeof data.feeBasisPoints === "number") setFeePercent(data.feeBasisPoints / 100);
      if (data.retryable) {
        paymentAttempt.current = null;
        try { sessionStorage.removeItem(storageKey); } catch { /* Storage is optional. */ }
      }
      const paymentUrl = data.authorizationUrl ?? data.nextUrl;
      if (!response.ok || !paymentUrl) throw new Error(data.error || "Payment refused to leave the house. Try again.");
      window.location.href = paymentUrl;
    } catch (error) {
      setMessage(error instanceof DOMException && error.name === "AbortError"
        ? "Confirmation timed out. Your payment may still be processing. Check My Nights or your payment provider before starting another payment."
        : error instanceof Error ? error.message : "Payment refused to leave the house. Try again.");
      setIsPaying(false);
      paying.current = false;
    } finally {
      clearTimeout(timeout);
    }
  }

  function chooseTier(tierId: typeof selectedTierId, units = 1) {
    setSelectedTierId(tierId);
    setQuantity(units);
    setMessage(""); setInvalidField(null);
  }

  const tableTier = (tier: TicketTier) => /^table\b/iu.test(tier.name);

  function renderGuestListTier(tier: TicketTier) {
    const units = tier.id === selectedTierId ? quantity : 0;
    const isTable = guestListTable(tier);
    const limit = maxUnits(tier);
    const available = tier.status === "available";
    const price = available ? formatGhanaCedis(tier.priceMinor)
      : tier.status === "sold_out" ? "Sold out" : tier.status === "upcoming" ? "Sales soon" : "Sales closed";
    const details = <><strong>{tier.name}</strong><small>{isTable ? `${tier.admissionsPerUnit} admissions${tier.roomBadge === "VIP" ? " · VIP access" : ""}` : tier.admissionsPerUnit === 1 ? "One admission per ticket" : `${tier.admissionsPerUnit} admissions per ticket`}</small></>;
    const quantityPicker = available && (!isTable || units > 0 && limit > 1) ? <div className="guest-list-quantity" role="group" aria-label={`${tier.name} quantity`}>
      <button type="button" aria-label={`Remove one ${tier.name}`} disabled={!ready || units === 0} onClick={() => chooseTier(tier.id, units - 1)}><Minus size={16} aria-hidden="true" /></button>
      <output aria-label={`${tier.name} quantity`}>{units}</output>
      <button type="button" aria-label={`Add one ${tier.name}`} disabled={!ready || units >= limit} onClick={() => chooseTier(tier.id, units + 1)}><Plus size={16} aria-hidden="true" /></button>
    </div> : null;

    return isTable ? <div className="guest-list-table" key={tier.id}>
      <button type="button" className="guest-list-tier" aria-pressed={units > 0} disabled={!ready || !available} onClick={() => chooseTier(tier.id, units ? 0 : 1)}>
        <span className="guest-list-table-icon"><Table2 size={18} aria-hidden="true" /></span>
        <span>{details}</span><b>{price}</b><span className="guest-list-chosen"><Check size={15} aria-hidden="true" /></span>
      </button>
      {quantityPicker}
    </div> : <div className="guest-list-tier guest-list-admission" key={tier.id}><div>{details}</div><b>{price}</b>{quantityPicker}</div>;
  }

  function renderTier(tier: TicketTier) {
    const selected = tier.id === selectedTier.id && (!isShuko || quantity > 0);
    const soldOut = tier.status !== "available";
    const isTable = isShuko && tableTier(tier);
    const units = selected ? quantity : 0;
    const price = tier.status === "sold_out" ? "Sold out" : tier.status === "upcoming" ? "Sales soon" : tier.status === "closed" ? "Sales closed" : formatGhanaCedis(tier.priceMinor);
    function changeUnits(next: number) {
      if (!ready || soldOut || next < 0 || next > maxUnits(tier)) return;
      chooseTier(tier.id, next);
    }
    if (isShuko) return (
      <div className={`shuko-pick-row${selected ? " is-picked" : ""}${soldOut ? " sold-out" : ""}${isTable ? " is-table" : ""}`} key={tier.id}>
        {isTable ? <button type="button" className="shuko-table-choice" aria-pressed={selected} disabled={!ready || soldOut} onClick={() => { if (!selected) changeUnits(1); }}>
          <span><strong>{tier.name}</strong><small>{tier.admissionsPerUnit} tickets included</small></span>
          <span className="shuko-pick-price"><b>{price}</b>{!soldOut && <small>Table price</small>}</span>
          <ChevronRight size={17} aria-hidden="true" />
        </button> : <>
          <span><strong>{tier.name}</strong><small>{tier.admissionsPerUnit === 1 ? "1 ticket · per person" : `${tier.admissionsPerUnit} tickets · whole group`}</small></span>
          <b className="shuko-pick-price">{price}</b>
        </>}
        {!soldOut && (!isTable || selected) && <div className="shuko-quantity" role="group" aria-label={`${tier.name} quantity`}>
          <button type="button" aria-label={`Remove one ${tier.name}`} disabled={!ready || units === 0} onClick={() => changeUnits(units - 1)}><Minus size={16} aria-hidden="true" /></button>
          <output aria-live="polite">{units}</output>
          <button type="button" aria-label={`Add one ${tier.name}`} disabled={!ready || units >= maxUnits(tier)} onClick={() => changeUnits(units + 1)}><Plus size={16} aria-hidden="true" /></button>
        </div>}
      </div>
    );
    return (
      <div className={`checkout-tier${selected ? " selected" : ""}${soldOut ? " sold-out" : ""}`} key={tier.id}>
        <button
          type="button"
          className="checkout-tier__choice"
          role="radio"
          aria-checked={selected}
          disabled={!ready || soldOut}
          onClick={() => chooseTier(tier.id)}
        >
          <i aria-hidden="true" />
          <span><strong>{tier.name}</strong><small>{tier.description}{tier.admissionsPerUnit > 1 ? ` · Admits ${tier.admissionsPerUnit}` : ""}</small>{tier.roomBadge === "VIP" ? <em className="checkout-tier__vip"><Gem size={11} /> VIP badge + a private line to the host when concierge is open</em> : null}</span>
          <b>{price}</b>
        </button>
        {selected && !soldOut && (
          <div className="quantity-control"><span className="quantity-label">Quantity</span>
            <span className="checkout-quantity-picker">
              <select
                aria-label={`${tier.name} quantity`}
                value={quantity}
                disabled={!ready || isPaying}
                onChange={(event) => { const units = Math.max(1, Math.min(maxUnits(tier), Number(event.target.value))); setQuantity(units); }}
              >
                {Array.from({ length: maxUnits(tier) }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}
              </select>
              <ChevronDown size={16} aria-hidden="true" />
            </span>
          </div>
        )}
        {selected && !soldOut ? <small className="tier-availability">{tier.remainingAdmissions} admissions currently available</small> : null}
      </div>
    );
  }

  const nameField = <label><span id="checkout-name-label">Full name</span><input disabled={!ready} ref={nameInput} aria-labelledby="checkout-name-label" aria-invalid={invalidField === "name" || undefined} aria-describedby={invalidField === "name" ? "checkout-name-error" : undefined} type="text" placeholder="Your full name" autoComplete="name" value={fullName} onChange={(event) => { setFullName(event.target.value); setMessage(""); setInvalidField(null); }} />{invalidField === "name" ? <span className="checkout-field-error" id="checkout-name-error">{message}</span> : null}</label>;
  const phoneField = <label><span id="checkout-phone-label">Phone number</span><input disabled={!ready} ref={phoneInput} aria-labelledby="checkout-phone-label" aria-invalid={invalidField === "phone" || undefined} aria-describedby={invalidField === "phone" ? "checkout-phone-error" : undefined} type="tel" placeholder="024 000 0000" autoComplete="tel" value={phone} onChange={(event) => { setPhone(event.target.value); setMessage(""); setInvalidField(null); }} />{invalidField === "phone" ? <span className="checkout-field-error" id="checkout-phone-error">{message}</span> : null}</label>;
  const emailField = <label className="full-field"><span id="checkout-email-label">Email address</span><input disabled={!ready} ref={emailInput} aria-labelledby="checkout-email-label" aria-invalid={invalidField === "email" || undefined} aria-describedby={invalidField === "email" ? "checkout-email-error" : undefined} type="email" inputMode="email" autoCapitalize="none" spellCheck={false} placeholder="you@example.com" autoComplete="email" value={email} onChange={(event) => { setEmail(event.target.value); setMessage(""); setInvalidField(null); }} />{invalidField === "email" ? <span className="checkout-field-error" id="checkout-email-error">{message}</span> : null}</label>;

  const admissions = isGuestList ? visibleTiers.filter(tier => !guestListTable(tier)) : [];
  const tables = isGuestList ? visibleTiers.filter(guestListTable) : [];
  const availableAdmission = admissions.length === 1 && admissions[0].status === "available" ? admissions[0] : null;
  const guestListIdentity = isGuestList ? <GuestListIdentity title={event.title} image={event.image} date={event.shortDate} venue={event.venue} /> : null;

  const cardPaymentOption = paystackEnabled ? <section className={`payment-option${paymentMethod === "card" ? " selected" : ""}`}>
    <label className="payment-method-choice">
      <input type="radio" name="paymentMethod" value="card" checked={paymentMethod === "card"} onChange={() => { setPaymentMethod("card"); setMessage(""); setInvalidField(null); }} />
      <CreditCard size={20} aria-hidden="true" /><span>{isGuestList ? "Card" : "Cards"}<small>Visa or Mastercard through Paystack</small></span>
      <span className="checkout-method-marks" role="img" aria-label="Accepted cards: Visa and Mastercard"><Image src="/payment-providers/visa.svg" alt="" width={32} height={20} /><Image src="/payment-providers/mastercard.svg" alt="" width={28} height={20} /></span>
    </label>
    {paymentMethod === "card" ? <div className="payment-method-detail"><div className="card-payment-detail">
      <div><strong>Secure card checkout</strong><p>Continue to Paystack to enter your card details securely. BeCore never receives or stores your card number.</p></div>
    </div></div> : null}
  </section> : null;

  return (
    <main className={`checkout-page checkout-box-office${isShuko ? " shuko-checkout" : ""}${isShuko && choosingTickets ? " shuko-pick" : ""}${isGuestList ? " guest-list guest-list-booking" : ""}`} style={isGuestList ? undefined : eventPresentationStyle(event)} aria-busy={isGuestList && isPaying || undefined}>
      <header className="checkout-header">
        {paymentStep ? <button type="button" className="checkout-back shuko-edit-pick" disabled={isPaying || quoting} onClick={() => changeStep(false)}><ArrowLeft size={17} aria-hidden="true" /> Back to tickets</button> :
        <Link href={`/event/${slug}`} className="checkout-back" aria-label="Back to event"><ArrowLeft size={17} aria-hidden="true" /><span>Back<span className="checkout-back__detail"> to event</span></span></Link>}
        <Link href="/" className="brand-mark"><BrandLogo /></Link>
        <span><LockKeyhole size={15} aria-hidden="true" /> Secure checkout</span>
      </header>
      {isGuestList ? <div className="guest-list-work-head">
        <ol className="guest-list-progress" aria-label="Booking progress">
          <li aria-current={choosingTickets ? "step" : undefined}>Tickets &amp; tables</li>
          <li aria-current={paymentStep ? "step" : undefined}>Checkout</li>
        </ol>
        <h1 id="guest-list-work-title" ref={stepHeading} tabIndex={-1}>{choosingTickets ? "Tickets & tables" : "Checkout"}</h1>
        <p>{choosingTickets ? "Choose your tickets or a VIP table." : "Review your order and choose how to pay."}</p>
      </div> : null}
      <div className={`checkout-layout${isGuestList && paymentStep ? " guest-list-payment-grid" : ""}`}>
        <section className="checkout-main">
          {event.isTestEvent ? <div className="preview-checkout-note"><strong>Test checkout</strong><span>No real event is taking place and no real money should be used. For Paystack, test mode accepts MTN number <b>055 123 498 7</b> without a PIN or OTP. {seevEnabled ? "SeevCash offers success and decline actions in its sandbox checkout." : ""}</span></div> : null}
          {!isGuestList ? <div className="checkout-step">
            <div className="checkout-event-name">
              <span className="checkout-event-mark" aria-hidden="true">
                {event.title.split(/\s+/u).slice(0,2).map(word => word[0]).join("")}
                {event.image ? <Image src={eventImageUrl(event.image, 120, 75)} alt="" width={40} height={48} unoptimized style={isShuko ? { objectFit: "contain", backgroundColor: "#171414" } : undefined} onError={e => { e.currentTarget.hidden = true; }} /> : null}
              </span>
              <span><strong>{event.title}</strong><small>{event.shortDate} · {event.venue}</small></span>
            </div>
            {isShuko ? <>
              <h1 id="ticket-selection" ref={stepHeading} tabIndex={-1}>{paymentStep ? "Checkout" : "Your night starts here."}</h1>
              {choosingTickets && <p className="shuko-pick-intro">Come solo, bring your people or take a table.</p>}
              <ol className="booking-progress" aria-label="Checkout progress">
                <li aria-current={choosingTickets ? "step" : undefined}>1. Tickets</li>
                <li aria-current={paymentStep ? "step" : undefined}>2. Checkout</li>
              </ol>
            </> : <><small>Box office</small><h1>Your tickets</h1>
              <p>Choose your tickets and see the full total before continuing.</p>
              <BookingProgress active="Choose tickets" /></>}
          </div> : null}
          {isGuestList && choosingTickets ? <div className="guest-list-tiers" aria-labelledby="guest-list-work-title">
            {admissions.length ? <section aria-labelledby="guest-list-admissions">
              <div className="guest-list-group-head"><h2 id="guest-list-admissions">Admission</h2>{availableAdmission ? <span>{availableAdmission.remainingAdmissions} available · Up to {maxUnits(availableAdmission)} per order</span> : null}</div>
              {admissions.map(renderGuestListTier)}
            </section> : null}
            {tables.length ? <section aria-labelledby="guest-list-tables">
              <div className="guest-list-group-head"><h2 id="guest-list-tables">VIP tables</h2>{tables.every(tier => tier.maxUnitsPerOrder === 1) ? <span>One table per order</span> : null}</div>
              <div className="guest-list-table-list">{tables.map(renderGuestListTier)}</div>
              {tables.some(tier => tier.roomBadge === "VIP") ? <p className="guest-list-tier-note">VIP badge and a private line to the host when concierge is open.</p> : null}
            </section> : null}
          </div> : null}
          {!isGuestList && (!isShuko || choosingTickets) && <section className="checkout-box-panel" aria-labelledby="ticket-selection">
            {!isShuko && <h2 id="ticket-selection">Choose tickets</h2>}
            <div className="ticket-tier-list" role={isShuko ? undefined : "radiogroup"} aria-label={isShuko ? undefined : "Choose ticket tier"}>
              {isShuko ? <>
                <section className="shuko-tier-group" aria-labelledby="shuko-general-label">
                  <div className="shuko-section-head"><h2 id="shuko-general-label">General admission</h2><span>Price per unit</span></div>
                  {visibleTiers.filter(tier => !tableTier(tier)).map(renderTier)}
                </section>
                <section className="shuko-tier-group shuko-table-group" aria-labelledby="shuko-tables-label">
                  <div className="shuko-section-head"><h2 id="shuko-tables-label">Tables</h2><span>Tickets included</span></div>
                  {visibleTiers.filter(tableTier).map(renderTier)}
                </section>
              </> : visibleTiers.map(renderTier)}
            </div>
          </section>}

          {!choosingTickets && (!paystackEnabled && !seevEnabled ? <div className="checkout-unavailable" role="status"><h2>Tickets are taking a breather.</h2><p>Checkout will be back soon. Your next move? Keep this night on your radar.</p><Link href={`/event/${slug}`}>Back to the event</Link></div> : <>
          <section className="checkout-box-panel" aria-labelledby="delivery-title">
          <div className="checkout-step">
            <div>{isGuestList ? <h2 id="delivery-title">Contact details</h2> : <><h2 id="delivery-title">Where to send your tickets</h2><p>We’ll use these details for your booking and receipt.</p></>}</div>
          </div>
          <div className="form-grid">
            {nameField}
            {isGuestList ? <>{emailField}{phoneField}</> : <>{phoneField}{emailField}</>}
          </div>

          </section>
          <section className="checkout-box-panel" aria-labelledby="payment-title">
          <div className="checkout-step">
            <div>{isGuestList ? <h2 id="payment-title">Payment method</h2> : <h2 id="payment-title">How would you like to pay?</h2>}</div>
          </div>
          {isGuestList ? <p className="guest-list-provider"><ShieldCheck size={16} aria-hidden="true" /> Paystack</p> : null}
          <fieldset className="payment-methods" disabled={!ready || isPaying}>
            <legend className="sr-only">Choose payment method</legend>
            {isGuestList ? cardPaymentOption : null}
            <section className={`payment-option${paymentMethod === "mobile_money" ? " selected" : ""}`}>
              <label className="payment-method-choice">
                <input ref={paymentMethodChoice} aria-invalid={invalidField === "payment" || undefined} aria-describedby={invalidField === "payment" ? "checkout-payment-message" : undefined} type="radio" name="paymentMethod" value="mobile_money" checked={paymentMethod === "mobile_money"} onChange={() => { setPaymentMethod("mobile_money"); setMessage(""); setInvalidField(null); }} />
                <Smartphone size={20} aria-hidden="true" /><span>Mobile Money<small>MTN MoMo, Telecel Cash or AT Money</small></span>
                <span className="checkout-method-marks" aria-hidden="true">{paymentNetworks.map(item => <Image key={item.id} src={item.icon} alt="" width={28} height={20} />)}</span>
              </label>
              {paymentMethod === "mobile_money" ? <div className="payment-method-detail">
                {seevEnabled && paystackEnabled ? <fieldset className="checkout-provider-choice" disabled={isPaying}>
                  <legend>Pay through</legend>
                  <label><input type="radio" name="momoProvider" value="paystack" checked={momoProvider === "paystack"} onChange={() => { setMomoProvider("paystack"); setMessage(""); setInvalidField(null); }} />Paystack</label>
                  <label><input type="radio" name="momoProvider" value="seevplus" checked={momoProvider === "seevplus"} onChange={() => { setMomoProvider("seevplus"); setMessage(""); setInvalidField(null); }} />SeevCash</label>
                </fieldset> : null}
                {momoProvider === "seevplus" ? <>
                  <ul className="supported-momo-networks" aria-label="Available mobile money networks">
                    {paymentNetworks.map(item => <li key={item.id}><Image src={item.icon} alt="" width={30} height={30} /><span>{item.label}</span></li>)}
                  </ul>
                  <p className="secure-note">Choose your network and approve payment on SeevCash.</p>
                </> : <div className="network-list" role="radiogroup" aria-label="Choose mobile money service">
                {paymentNetworks.map((item) => (
                  <button type="button" role="radio" aria-checked={network === item.id} key={item.id} className={network === item.id ? "selected" : ""} onClick={() => setNetwork(item.id)}>
                    <span className="network-logo" aria-hidden="true"><Image src={item.icon} alt="" width={38} height={38} /></span>
                    <span className="network-copy">{item.label}<small>Your phone gets the final say</small></span>
                    {network === item.id && <Check size={18} aria-hidden="true" />}
                  </button>
                ))}
              </div>}</div> : null}
            </section>
            {!isGuestList ? cardPaymentOption : null}
            {seevEnabled && seevCryptoEnabled ? <section className={`payment-option${paymentMethod === "crypto" ? " selected" : ""}`}>
              <label className="payment-method-choice">
                <input type="radio" name="paymentMethod" value="crypto" checked={paymentMethod === "crypto"} onChange={() => { setPaymentMethod("crypto"); setMessage(""); setInvalidField(null); }} />
                <Wallet size={20} aria-hidden="true" /><span>Crypto<small>USDC through SeevPlus</small></span>
              </label>
              {paymentMethod === "crypto" ? <div className="payment-method-detail"><p className="secure-note">Continue to SeevCash and review the USDC amount. Use only the asset and network shown there, then follow the payment instructions. Your tickets appear once payment is confirmed.</p></div> : null}
            </section> : null}
          </fieldset>
          <div className="checkout-consents" role="group" aria-label="Email updates and terms">
          <label className="checkout-consent"><input disabled={!ready} type="checkbox" checked={platformAnnouncementsOptIn} onChange={(event) => setPlatformAnnouncementsOptIn(event.target.checked)} /><span>Keep me posted on new nights from BeCore Tickets.</span></label>
          <label className="checkout-consent"><input disabled={!ready} ref={policyChoice} aria-invalid={invalidField === "policies" || undefined} aria-describedby={invalidField === "policies" ? "checkout-payment-message" : undefined} type="checkbox" checked={acceptedPolicies} onChange={(event) => { setAcceptedPolicies(event.target.checked); setMessage(""); setInvalidField(null); }} /><span>I accept the <Link href="/terms#purchase" target="_blank">ticket terms</Link>, <Link href="/terms#refund" target="_blank">refund rules</Link> and <Link href="/privacy" target="_blank">privacy notice</Link>.</span></label>
          </div>
          </section>
          </>)}
        </section>

        {choosingTickets && isGuestList ? <aside className="order-summary guest-list-summary" aria-labelledby="guest-list-selection-title">
          {guestListIdentity}
          <div className="guest-list-summary__content">
            <h2 id="guest-list-selection-title">Your selection</h2>
            <p aria-live="polite">{quantity ? `${quantity} × ${selectedTier.name}` : "Choose your tickets or a VIP table."}</p>
            <div className="summary-lines"><span>Subtotal <b>{formatGhanaCedis(ticketTotalMinor)}</b></span></div>
          </div>
          <div className="guest-list-summary-action">
            <div className="guest-list-price"><small>Subtotal</small><strong>{formatGhanaCedis(ticketTotalMinor)}</strong></div>
            <ActionButton type="button" className="pay-button" icon={<ArrowRight size={17} aria-hidden="true" />} onClick={() => changeStep(true)} disabled={!ready || !quantity || selectedTier.status !== "available"}>Continue to checkout</ActionButton>
          </div>
        </aside> : choosingTickets ? <aside className="order-summary shuko-selection-summary" aria-labelledby="shuko-selection-title">
          <h2 id="shuko-selection-title">Ticket subtotal</h2>
          <div className="summary-lines">
            <span>{quantity > 0 ? `${quantity} × ${selectedTier.name}` : "Choose one ticket or table type"}<b>{formatGhanaCedis(ticketTotalMinor)}</b></span>
          </div>
          <ActionButton type="button" className="pay-button" icon={<ArrowRight size={17} aria-hidden="true" />} onClick={() => changeStep(true)} disabled={!ready || !quantity || selectedTier.status !== "available"}>Continue to checkout</ActionButton>
        </aside> : <aside className={`order-summary${isGuestList ? " guest-list-summary" : ""}`} aria-labelledby="order-summary-title">
          {isGuestList ? <>{guestListIdentity}<h2 id="order-summary-title">Order summary</h2></> : <>
            <p className="eyebrow">Order summary</p>
            <h2 id="order-summary-title">{event.title}</h2>
            <p>{event.shortDate} · {event.time.split(" — ")[0]}<br />{event.venue}, {event.area}</p>
          </>}
          <details className="checkout-discount"><summary>{activeCoupon ? `Discount applied · ${activeCoupon.code}` : coupon ? "Reapply your discount code" : "Have a discount code?"}</summary><div className="checkout-coupon"><label htmlFor="checkout-coupon">Discount code</label><div><input id="checkout-coupon" value={couponCode} maxLength={32} disabled={isPaying||quoting} onChange={e=>{setCouponCode(e.target.value);setCoupon(null);setCouponMessage('');}}/><button type="button" disabled={!ready||quoting||isPaying||!couponCode.trim()} onClick={()=>void applyCoupon()}>{quoting?'Checking…':'Apply'}</button>{activeCoupon?<button type="button" disabled={isPaying} onClick={()=>{setCoupon(null);setCouponCode('');setCouponMessage('');}}>Remove</button>:null}</div><p role="status">{coupon&&!activeCoupon?'Your ticket selection changed. Apply the code again.':couponMessage}</p></div></details>
          <div className="summary-lines">
            <span>{quantity} × {selectedTier.name} <b>{formatGhanaCedis(ticketTotalMinor)}</b></span>
            {discountMinor>0?<span>Discount · {activeCoupon?.code}<b>−{formatGhanaCedis(discountMinor)}</b></span>:null}
            {selectedTier.admissionsPerUnit > 1 && <span>Admissions included <b>{admissionCount}</b></span>}
            <span>{isGuestList ? guestListFeeLabel : isShuko ? "Booking fee" : `Booking fee (${feePercent}%)`} <b>{formatGhanaCedis(feeMinor)}</b></span>
            <strong className="checkout-final-total">Total <b>{formatGhanaCedis(totalMinor)}</b></strong>
            {installmentStepMinor ? <><label><input type="radio" name="paymentChoice" checked={paymentChoice === "balance"} disabled={isPaying} onChange={()=>setPaymentChoice("balance")}/> Pay in full</label><label><input type="radio" name="paymentChoice" checked={paymentChoice === "installment"} disabled={isPaying} onChange={()=>setPaymentChoice("installment")}/> Pay {formatGhanaCedis(Math.min(totalMinor,installmentStepMinor))} now</label><span>Due today <b>{formatGhanaCedis(dueMinor)}</b></span>{paymentChoice === "installment" ? <><span>Remaining <b>{formatGhanaCedis(totalMinor-dueMinor)}</b></span><p className="secure-note">Ticket and Room access after payment. Pay the balance before entry.</p></> : null}</> : null}
          </div>
          <div className={isGuestList ? "guest-list-summary-action" : undefined}>
          {isGuestList ? <div className="guest-list-price"><small>Total</small><strong>{formatGhanaCedis(dueMinor)}</strong></div> : null}
          <ActionButton type="button" className="pay-button" aria-busy={!ready || isPaying} aria-describedby={message ? "checkout-payment-message" : undefined} icon={<LockKeyhole size={17} />} onClick={continueToPay} disabled={!ready || quoting || isPaying || (!paystackEnabled && !seevEnabled)}>{!paystackEnabled && !seevEnabled ? "Checkout opens soon" : !ready ? "Preparing checkout…" : isGuestList ? isPaying ? "Opening Paystack…" : "Continue to Paystack" : isPaying ? "Making it official…" : paymentMethod === "card" ? `Continue to card payment · ${formatGhanaCedis(totalMinor)}` : paymentMethod === "mobile_money" ? `Pay with MoMo · ${formatGhanaCedis(dueMinor)}` : paymentMethod === "crypto" ? `Continue to USDC payment · ${formatGhanaCedis(totalMinor)}` : "Choose a payment method"}</ActionButton>
          </div>
          <p id="checkout-payment-message" className="payment-message" role="status" aria-atomic="true">{message}</p>
          {!isGuestList && (paystackEnabled || seevEnabled) ? <p className="secure-note"><ShieldCheck size={15} /> {paymentProvider === "seevplus" ? "SeevCash" : "Paystack"} handles the money. We handle the night.</p> : null}
        </aside>}
      </div>
      {isGuestList && isPaying ? <div className="guest-list-opening" role="status" aria-live="polite">
        <div className="guest-list-status-card">
          {guestListIdentity}
          <span className="guest-list-status-icon"><LockKeyhole size={24} aria-hidden="true" /></span>
          <h2>{paymentMethod === "mobile_money" ? "Sending the Mobile Money prompt" : "Opening Paystack…"}</h2>
          <p>{message}</p>
          <p className="guest-list-provider"><ShieldCheck size={16} aria-hidden="true" /> Paystack · {formatGhanaCedis(dueMinor)}</p>
        </div>
      </div> : null}
    </main>
  );
}
