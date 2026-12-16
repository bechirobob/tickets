"use client";

import { eventImageUrl } from "../../event-images";
import BrandLogo from "../../brand-logo";
import Link from "next/link";
import Image from "next/image";
import "./checkout-panels.css";
import { guestListFeeLabel, guestListSlug } from "../../../lib/guest-list";
import { ArrowLeft, ArrowRight, Check, CreditCard, LockKeyhole, Minus, Plus, ShieldCheck, Smartphone, Table2, Wallet } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { ActionButton } from "../../action";
import type { CuratedEvent } from "../../events";
import { eventPresentationStyle } from "../../../lib/event-presentation";
import { formatGhanaCedis, isTableTier, type TicketTier } from "../../../lib/ticket-tiers";
import { isVipTableTier, sharedVipTableDescription, vipTableAdmissions, vipTableDescription, vipTableName, vipTablePriceLabel } from "../../../lib/vip-table-presentation";
import { tableDepositMinor } from "../../../lib/installment-policy";
import { trackProductMetric } from "../../../lib/client-analytics";
import VipTablePerks from "../../vip-table-perks";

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

export default function CheckoutForm({ installmentStepMinor, tableDepositsEnabled = false, slug, event, feeBasisPoints, seevEnabled = false, seevCryptoEnabled = false, paystackEnabled = true, paystackMobileMoneyEnabled = false }: { installmentStepMinor?: number; tableDepositsEnabled?: boolean; paystackEnabled?: boolean; paystackMobileMoneyEnabled?: boolean; seevEnabled?: boolean; seevCryptoEnabled?: boolean; slug: string; event: CuratedEvent; feeBasisPoints: number }) {
  const params = useSearchParams();
  const isShuko = slug === "shuko-clubhouse";
  const isGuestList = slug === guestListSlug;
  const requestedTier = event.ticketTiers.find(tier => tier.id === params.get("tier") && tier.status === "available");
  const requestedQuantity = Number(params.get("quantity"));
  const paymentTier = params.get("step") === "payment" && requestedTier &&
    Number.isSafeInteger(requestedQuantity) && requestedQuantity > 0 && requestedQuantity <= maxUnits(requestedTier)
    ? requestedTier : null;
  const paymentStep = paymentTier !== null;
  const choosingTickets = !paymentStep;
  const [selection, setSelection] = useState(() => ({
    id: (requestedTier ?? event.ticketTiers.find(tier => tier.status === "available") ?? event.ticketTiers[0]).id,
    quantity: paymentTier ? requestedQuantity : requestedTier ? 1 : 0,
  }));
  const [paymentChoice,setPaymentChoice]=useState<"installment"|"balance">("balance");
  const ready = useSyncExternalStore(subscribeToReadiness, clientIsReady, serverIsReady);
  const [couponCode,setCouponCode]=useState('');
  const [couponMessage,setCouponMessage]=useState('');
  const [quoting,setQuoting]=useState(false);
  const [coupon,setCoupon]=useState<{code:string;tierId:string;quantity:number;discountMinor:number}|null>(null);
  const [momoProvider, setMomoProvider] = useState<"paystack" | "seevplus">(seevEnabled ? "seevplus" : "paystack");
  const [network, setNetwork] = useState("mtn");
  const [selectedMethod, setPaymentMethod] = useState<"mobile_money" | "card" | "crypto" | null>(isGuestList && paystackEnabled ? "card" : null);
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
  const momoThroughSeev = seevEnabled && !paystackMobileMoneyEnabled;

  const selectedTier = paymentTier ?? event.ticketTiers.find(tier => tier.id === selection.id) ?? event.ticketTiers[0];
  const selectedTierId = selectedTier.id;
  const selectedTierName = isVipTableTier(selectedTier) ? vipTableName : selectedTier.name;
  const quantity = paymentStep ? requestedQuantity : selection.quantity;
  const ticketTotalMinor = quantity * selectedTier.priceMinor;
  const activeCoupon=coupon?.tierId===selectedTierId&&coupon.quantity===quantity?coupon:null;
  const discountMinor=activeCoupon?.discountMinor??0;
  const feeMinor = useMemo(() => Math.round((ticketTotalMinor-discountMinor) * feePercent / 100), [ticketTotalMinor,discountMinor,feePercent]);
  const totalMinor = ticketTotalMinor-discountMinor+feeMinor;
  const selectedIsTable = isTableTier(selectedTier);
  const legacyPlan = !selectedIsTable && seevEnabled && Boolean(installmentStepMinor);
  const depositMinor = selectedIsTable ? (tableDepositsEnabled ? tableDepositMinor(totalMinor) : 0)
    : legacyPlan ? Math.min(totalMinor, installmentStepMinor!) : 0;
  const payingDeposit = paymentChoice === "installment" && depositMinor > 0;
  const dueMinor = payingDeposit ? depositMinor : totalMinor;
  const paymentMethod = payingDeposit || legacyPlan ? "mobile_money" : selectedMethod;
  const paymentProvider = paymentMethod === "card" ? "paystack" : paymentMethod === "crypto" || momoThroughSeev || payingDeposit || legacyPlan ? "seevplus" : momoProvider;
  async function applyCoupon(){
    if(quoting||isPaying)return;setQuoting(true);setCouponMessage('');setCoupon(null);
    try{const r=await fetch('/api/payments/quote',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({eventSlug:slug,tierId:selectedTierId,quantity,code:couponCode}),signal:AbortSignal.timeout(15000)});const d=await r.json() as {discountMinor:number;error?:string};if(!r.ok)throw new Error(d.error??'The code could not be applied.');setCoupon({code:couponCode.trim().toUpperCase(),tierId:selectedTierId,quantity,discountMinor:d.discountMinor});setCouponMessage('Discount applied.');}catch(e){setCouponMessage(e instanceof Error?e.message:'Try again.');}finally{setQuoting(false);}
  }
  const admissionCount = quantity * selectedTier.admissionsPerUnit;
  const visibleTiers = event.ticketTiers.filter(tier => tier.status !== "hidden");

  const admissions = visibleTiers.filter(tier => !isTableTier(tier));
  const tables = visibleTiers.filter(isTableTier);
  const vipTables = tables.filter(isVipTableTier);
  const genericTables = tables.filter(tier => !isVipTableTier(tier));
  const sharedVipDescription = sharedVipTableDescription(vipTables);
  const showVipDepositNote = tableDepositsEnabled && vipTables.some(tier => tier.status === "available" &&
    tableDepositMinor(tier.priceMinor + Math.round(tier.priceMinor * feePercent / 100)) > 0);
  const selectionHeading = isShuko ? "Your night starts here." : tables.length ? "Tickets & tables" : "Tickets";
  const selectionPrompt = tables.length ? "Choose one ticket or table type." : "Choose a ticket.";
  const providerName = paymentProvider === "seevplus" ? "SeevCash" : "Paystack";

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
      setSelection({ id: selectedTierId, quantity });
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
      const payload = JSON.stringify({ eventSlug: slug, ticketTierId: selectedTier.id, quantity, paymentMethod, paymentProvider, network: paymentProvider === "paystack" && paymentMethod === "mobile_money" ? network : undefined, email, phone, fullName, acceptedPolicies, platformAnnouncementsOptIn, offer: params.get("offer"), promoterCode: params.get("ref"), couponCode:activeCoupon?.code??"", expectedTotalMinor: totalMinor, paymentChoice: depositMinor ? paymentChoice : undefined });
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

  function chooseTier(tier: TicketTier, units: number) {
    if (!ready || tier.status !== "available" || units < 0 || units > maxUnits(tier)) return;
    setSelection({ id: tier.id, quantity: units });
    setMessage("");
    setInvalidField(null);
  }

  function renderTier(tier: TicketTier) {
    const units = tier.id === selectedTierId ? quantity : 0;
    const table = isTableTier(tier);
    const vip = isVipTableTier(tier);
    const available = tier.status === "available";
    const price = available ? formatGhanaCedis(tier.priceMinor)
      : tier.status === "sold_out" ? "Sold out" : tier.status === "upcoming" ? "Sales soon" : "Sales closed";
    const admissionLabel = vip || tier.admissionsPerUnit !== 1 ? vipTableAdmissions(tier.admissionsPerUnit) : "One admission";
    const description = vip ? vipTableDescription(tier.description) : tier.description;
    const detail = <span className="checkout-tier-detail">
      <strong>{vip ? vipTableName : tier.name}</strong>
      <small>{admissionLabel}</small>
      {vip && !available ? <small>{price}</small> : null}
      {description && (!vip || description !== sharedVipDescription) ? <small>{description}</small> : null}
      {!vip && tier.roomBadge === "VIP" ? <small>VIP badge and a private line to the host when concierge is open.</small> : null}
    </span>;
    const tierPrice = vip ? <span className="checkout-vip-table-price"><b>{formatGhanaCedis(tier.priceMinor)}</b><small>{vipTablePriceLabel}</small></span> : <b>{price}</b>;
    const quantityPicker = available && (!table || units > 0 && maxUnits(tier) > 1)
      ? <div className="checkout-tier-quantity" role="group" aria-label={`${tier.name} quantity`}>
        <button type="button" aria-label={`Remove one ${tier.name}`} disabled={!ready || units === 0} onClick={() => chooseTier(tier, units - 1)}><Minus size={16} aria-hidden="true" /></button>
        <output aria-label={`${tier.name} quantity`}>{units}</output>
        <button type="button" aria-label={`Add one ${tier.name}`} disabled={!ready || units >= maxUnits(tier)} onClick={() => chooseTier(tier, units + 1)}><Plus size={16} aria-hidden="true" /></button>
      </div> : null;

    return <div className={`editorial-tier${table ? " editorial-tier--table" : ""}${isShuko ? " shuko-pick-row" : ""}${units > 0 ? " is-picked" : ""}${available ? "" : " sold-out"}`} key={tier.id}>
      {table ? <button type="button" className={`checkout-table-choice shuko-table-choice${vip ? " checkout-table-choice--vip" : ""}`} aria-pressed={units > 0} disabled={!ready || !available} onClick={() => chooseTier(tier, units ? 0 : 1)}>
        {vip ? null : <span className="checkout-table-icon"><Table2 size={17} aria-hidden="true" /></span>}
        {detail}{tierPrice}<span className="checkout-table-check" aria-hidden="true"><Check size={15} /></span>
      </button> : <>{detail}<b>{price}</b></>}
      {quantityPicker}
    </div>;
  }

  const nameField = <label><span id="checkout-name-label">Full name</span><input disabled={!ready} ref={nameInput} aria-labelledby="checkout-name-label" aria-invalid={invalidField === "name" || undefined} aria-describedby={invalidField === "name" ? "checkout-name-error" : undefined} type="text" placeholder="Your full name" autoComplete="name" value={fullName} onChange={(event) => { setFullName(event.target.value); setMessage(""); setInvalidField(null); }} />{invalidField === "name" ? <span className="checkout-field-error" id="checkout-name-error">{message}</span> : null}</label>;
  const phoneField = <label><span id="checkout-phone-label">Phone number</span><input disabled={!ready} ref={phoneInput} aria-labelledby="checkout-phone-label" aria-invalid={invalidField === "phone" || undefined} aria-describedby={invalidField === "phone" ? "checkout-phone-error" : undefined} type="tel" placeholder="024 000 0000" autoComplete="tel" value={phone} onChange={(event) => { setPhone(event.target.value); setMessage(""); setInvalidField(null); }} />{invalidField === "phone" ? <span className="checkout-field-error" id="checkout-phone-error">{message}</span> : null}</label>;
  const emailField = <label className="full-field"><span id="checkout-email-label">Email address</span><input disabled={!ready} ref={emailInput} aria-labelledby="checkout-email-label" aria-invalid={invalidField === "email" || undefined} aria-describedby={invalidField === "email" ? "checkout-email-error" : undefined} type="email" inputMode="email" autoCapitalize="none" spellCheck={false} placeholder="you@example.com" autoComplete="email" value={email} onChange={(event) => { setEmail(event.target.value); setMessage(""); setInvalidField(null); }} />{invalidField === "email" ? <span className="checkout-field-error" id="checkout-email-error">{message}</span> : null}</label>;

  const availableAdmission = admissions.length === 1 && admissions[0].status === "available" ? admissions[0] : null;
  const eventIdentity = <div className="checkout-event-name">
    <span className="checkout-event-mark" aria-hidden="true">
      {event.title.split(/\s+/u).slice(0, 2).map(word => word[0]).join("")}
      {event.image ? <Image src={eventImageUrl(event.image, 120, 75)} alt="" width={42} height={63} unoptimized onError={e => { e.currentTarget.hidden = true; }} /> : null}
    </span>
    <span><strong>{event.title}</strong><small>{event.shortDate} · {event.venue}</small></span>
  </div>;

  const cardPaymentOption = paystackEnabled && !payingDeposit && !legacyPlan ? <section className={`payment-option${paymentMethod === "card" ? " selected" : ""}`}>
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
    <main className={`checkout-page checkout-box-office editorial-checkout${isShuko ? " shuko-checkout" : ""}`} style={isGuestList || isShuko ? undefined : eventPresentationStyle(event)}>
      <header className="checkout-header">
        {paymentStep ? <button type="button" className="checkout-back" aria-label="Back to tickets" disabled={isPaying || quoting} onClick={() => changeStep(false)}><ArrowLeft size={17} aria-hidden="true" /><span>Back<span className="checkout-back__detail"> to tickets</span></span></button> :
        <Link href={`/event/${slug}`} className="checkout-back" aria-label="Back to event"><ArrowLeft size={17} aria-hidden="true" /><span>Back<span className="checkout-back__detail"> to event</span></span></Link>}
        <Link href="/" className="brand-mark"><BrandLogo /></Link>
        <span><LockKeyhole size={15} aria-hidden="true" /> Secure checkout</span>
      </header>
      <div className="checkout-work-head">
        <ol className="checkout-progress" aria-label="Checkout progress">
          <li aria-current={choosingTickets ? "step" : undefined}>{tables.length ? "Tickets & tables" : "Tickets"}</li>
          <li aria-current={paymentStep ? "step" : undefined}>Checkout</li>
        </ol>
        <h1 ref={stepHeading} tabIndex={-1}>{choosingTickets ? selectionHeading : "Checkout"}</h1>
      </div>
      <div className={`checkout-layout${paymentStep ? " checkout-payment-grid" : ""}`}>
        <section className="checkout-main">
          {event.isTestEvent ? <div className="preview-checkout-note"><strong>Test checkout</strong><span>No real event is taking place and no real money should be used. For Paystack, test mode accepts MTN number <b>055 123 498 7</b> without a PIN or OTP. {seevEnabled ? "SeevCash offers success and decline actions in its sandbox checkout." : ""}</span></div> : null}
          {choosingTickets ? <div className="checkout-tier-groups">
            {admissions.length ? <section aria-labelledby="checkout-admissions">
              <div className="checkout-group-head"><h2 id="checkout-admissions">Admission</h2>{availableAdmission ? <span>{availableAdmission.remainingAdmissions} available · Up to {maxUnits(availableAdmission)} per order</span> : null}</div>
              {admissions.map(renderTier)}
            </section> : null}
            {[
              { id: "checkout-tables", label: "Tables", tiers: genericTables, vip: false },
              { id: "checkout-vip-tables", label: "VIP tables", tiers: vipTables, vip: true },
            ].filter(group => group.tiers.length).map(({ id, label, tiers, vip }) => <section aria-labelledby={id} key={id}>
              <div className="checkout-group-head"><h2 id={id}>{label}</h2>{tiers.every(tier => tier.maxUnitsPerOrder === 1) ? <span>One table per order</span> : null}</div>
              {vip && showVipDepositNote ? <p className="checkout-vip-deposit-note">Pay 40% now or pay in full at checkout.</p> : null}
              {tiers.map(renderTier)}
              {vip ? <VipTablePerks sharedDescription={sharedVipDescription} /> : null}
            </section>)}
          </div> : null}

          {!choosingTickets && (!paystackEnabled && !seevEnabled ? <div className="checkout-unavailable" role="status"><h2>Tickets are taking a breather.</h2><p>Checkout will be back soon. Your next move? Keep this night on your radar.</p><Link href={`/event/${slug}`}>Back to the event</Link></div> : <>
          <section className="checkout-box-panel" aria-labelledby="delivery-title">
          <div className="checkout-step">
            <h2 id="delivery-title">Contact details</h2>
          </div>
          <div className="form-grid">
            {nameField}
            {emailField}{phoneField}
          </div>

          </section>
          <section className="checkout-box-panel" aria-labelledby="payment-title">
          <div className="checkout-step">
            <h2 id="payment-title">Payment method</h2>
          </div>
          <fieldset className="payment-methods" disabled={!ready || isPaying}>
            <legend className="sr-only">Choose payment method</legend>
            {isGuestList ? cardPaymentOption : null}
            {seevEnabled || paystackMobileMoneyEnabled ? <section className={`payment-option${paymentMethod === "mobile_money" ? " selected" : ""}`}>
              <label className="payment-method-choice">
                <input ref={paymentMethodChoice} aria-invalid={invalidField === "payment" || undefined} aria-describedby={invalidField === "payment" ? "checkout-payment-message" : undefined} type="radio" name="paymentMethod" value="mobile_money" checked={paymentMethod === "mobile_money"} onChange={() => { setPaymentMethod("mobile_money"); setMessage(""); setInvalidField(null); }} />
                <Smartphone size={20} aria-hidden="true" /><span>Mobile Money<small>MTN MoMo, Telecel Cash or AT Money</small></span>
                <span className="checkout-method-marks" aria-hidden="true">{paymentNetworks.map(item => <Image key={item.id} src={item.icon} alt="" width={28} height={20} />)}</span>
              </label>
              {paymentMethod === "mobile_money" ? <div className="payment-method-detail">
                {seevEnabled && paystackMobileMoneyEnabled ? <fieldset className="checkout-provider-choice" disabled={isPaying}>
                  <legend>Pay through</legend>
                  <label><input type="radio" name="momoProvider" value="paystack" checked={momoProvider === "paystack"} onChange={() => { setMomoProvider("paystack"); setMessage(""); setInvalidField(null); }} />Paystack</label>
                  <label><input type="radio" name="momoProvider" value="seevplus" checked={momoProvider === "seevplus"} onChange={() => { setMomoProvider("seevplus"); setMessage(""); setInvalidField(null); }} />SeevCash</label>
                </fieldset> : null}
                {paymentProvider === "seevplus" ? <>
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
            </section> : null}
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

        <aside className="order-summary checkout-summary" aria-labelledby="order-summary-title">
          {eventIdentity}
          <h2 id="order-summary-title">{choosingTickets ? "Your selection" : "Order summary"}</h2>
          {choosingTickets ? <>
            <div className="summary-lines" aria-live="polite">
              <span>{quantity ? `${quantity} × ${selectedTierName}` : selectionPrompt}<b>{formatGhanaCedis(ticketTotalMinor)}</b></span>
            </div>
            <div className="checkout-summary-action">
              <div className="checkout-dock-price"><small>Subtotal</small><strong>{formatGhanaCedis(ticketTotalMinor)}</strong></div>
              <ActionButton type="button" className="pay-button" icon={<ArrowRight size={17} aria-hidden="true" />} onClick={() => changeStep(true)} disabled={!ready || !quantity || selectedTier.status !== "available"}>Continue to checkout</ActionButton>
            </div>
          </> : <>
          <details className="checkout-discount"><summary>{activeCoupon ? `Discount applied · ${activeCoupon.code}` : coupon ? "Reapply your discount code" : "Have a discount code?"}</summary><div className="checkout-coupon"><label htmlFor="checkout-coupon">Discount code</label><div><input id="checkout-coupon" value={couponCode} maxLength={32} disabled={isPaying||quoting} onChange={e=>{setCouponCode(e.target.value);setCoupon(null);setCouponMessage('');}}/><button type="button" disabled={!ready||quoting||isPaying||!couponCode.trim()} onClick={()=>void applyCoupon()}>{quoting?'Checking…':'Apply'}</button>{activeCoupon?<button type="button" disabled={isPaying} onClick={()=>{setCoupon(null);setCouponCode('');setCouponMessage('');}}>Remove</button>:null}</div><p role="status">{coupon&&!activeCoupon?'Your ticket selection changed. Apply the code again.':couponMessage}</p></div></details>
          <div className="summary-lines">
            <span>{quantity} × {selectedTierName} <b>{formatGhanaCedis(ticketTotalMinor)}</b></span>
            {discountMinor>0?<span>Discount · {activeCoupon?.code}<b>−{formatGhanaCedis(discountMinor)}</b></span>:null}
            {selectedTier.admissionsPerUnit > 1 && <span>Admissions included <b>{admissionCount}</b></span>}
            <span>{isGuestList ? guestListFeeLabel : isShuko ? "Booking fee" : `Booking fee (${feePercent}%)`} <b>{formatGhanaCedis(feeMinor)}</b></span>
            <strong className="checkout-final-total">Total <b>{formatGhanaCedis(totalMinor)}</b></strong>
            {depositMinor ? <><label><input type="radio" name="paymentChoice" checked={paymentChoice === "balance"} disabled={isPaying} onChange={()=>setPaymentChoice("balance")}/> Pay in full</label><label><input type="radio" name="paymentChoice" checked={paymentChoice === "installment"} disabled={isPaying} onChange={()=>setPaymentChoice("installment")}/> {selectedIsTable ? "Pay 40% now" : "Pay installment now"} · {formatGhanaCedis(depositMinor)}</label><span>Due today <b>{formatGhanaCedis(dueMinor)}</b></span>{payingDeposit ? <><span>Remaining <b>{formatGhanaCedis(totalMinor-dueMinor)}</b></span><p className="secure-note">{selectedIsTable ? "This deposit holds the table. Tickets are issued after the balance is paid, before the event starts. A late balance goes to staff review and does not release the table." : "You can pay the remaining balance from My Nights before entry."}</p></> : null}</> : null}
          </div>
          <div className="checkout-summary-action">
          <div className="checkout-dock-price"><small>{depositMinor ? "Due today" : "Total"}</small><strong>{formatGhanaCedis(dueMinor)}</strong></div>
          <ActionButton type="button" className="pay-button" aria-busy={!ready || isPaying} aria-describedby={message ? "checkout-payment-message" : undefined} icon={<LockKeyhole size={17} />} onClick={continueToPay} disabled={!ready || quoting || isPaying || (!paystackEnabled && !seevEnabled)}>{!paystackEnabled && !seevEnabled ? "Checkout opens soon" : !ready ? "Preparing checkout…" : isPaying ? "Preparing payment…" : paymentMethod === "card" ? "Continue to Paystack" : paymentMethod === "mobile_money" ? "Pay with MoMo" : paymentMethod === "crypto" ? "Continue to USDC payment" : "Choose a payment method"}</ActionButton>
          </div>
          <p id="checkout-payment-message" className="payment-message" role="status" aria-atomic="true">{message}</p>
          {paymentMethod ? <p className="secure-note"><ShieldCheck size={15} /> {providerName} handles your payment.</p> : null}
          </>}
        </aside>
      </div>
    </main>
  );
}
