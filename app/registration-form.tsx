'use client';
import { SHUKO_2000S } from '../lib/shuko-launch';
import ConfirmationNotifications from './confirmation-notifications';
import MyRegistrations from './my-registrations';
import { FormEvent, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { ActionButton } from './action';
import { useCustomerRuntime } from './customer-runtime';
import { rsvpGuestGuidance } from '../lib/registration-guidance';
import { registrationDrafts } from '../lib/registration-draft';
const subscribeToReadiness = () => () => {};
const clientIsReady = () => true;
const serverIsReady = () => false;

type RegistrationFormProps = { eventSlug: string; mode: 'rsvp' | 'interest'; maxPartySize: number; approvalRequired: boolean; initiallyOpen?: boolean; deadline?: string; schedulePending?: boolean; roomAccess?: boolean; freeThenPaidLimit?: number; priceMinor?: number };
export default function RegistrationForm(props: RegistrationFormProps) {
  return <RegistrationFormState key={`${props.eventSlug}:${props.mode}`} {...props} />;
}
function RegistrationFormState({ eventSlug, mode, maxPartySize, approvalRequired, initiallyOpen=false, deadline, schedulePending=false, roomAccess, freeThenPaidLimit, priceMinor=20000 }: RegistrationFormProps) {
  const runtime = useCustomerRuntime();
  const ready = useSyncExternalStore(subscribeToReadiness, clientIsReady, serverIsReady);
  const guidance = rsvpGuestGuidance({ approvalRequired, schedulePending, roomAccess });
  const openingLimit = freeThenPaidLimit || (eventSlug === SHUKO_2000S ? 50 : 0);
  const price = new Intl.NumberFormat('en-GH',{maximumFractionDigits:2}).format(priceMinor/100);
  if (openingLimit && mode === 'rsvp') {
    guidance.beforeRequest = guidance.form = `First ${openingLimit} guests get in free. One spot per RSVP. After that, tickets are GH₵${price} each plus the booking fee.`;
  }
  const [open, setOpen] = useState(initiallyOpen), [busy, setBusy] = useState(false), [message, setMessage] = useState(''), [sent, setSent] = useState(false);
  const inFlight = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const openingPointer = useRef<{ x: number; y: number; at: number } | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const draft = typeof window === 'undefined' ? undefined : registrationDrafts.read(eventSlug, mode);
  const [platformOptIn, setPlatformOptIn] = useState(false);
  const [paidOnly, setPaidOnly] = useState(false);
  const [canManage, setCanManage] = useState(false);
  const [registrationCount, setRegistrationCount] = useState(0);
  function rememberDraft(event: FormEvent<HTMLFormElement>) {
    const form = new FormData(event.currentTarget);
    registrationDrafts.save(eventSlug, mode, { guestName: String(form.get('guestName') ?? ''), email: String(form.get('email') ?? ''), phone: String(form.get('phone') ?? ''), partySize: String(form.get('partySize') ?? '1') });
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!ready || inFlight.current) return;
    inFlight.current = true; setBusy(true); setMessage('');
    const form = new FormData(event.currentTarget);
    const attribution = new URLSearchParams(window.location.search);
    try {
      const response = await fetch('/api/registrations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source: attribution.get('source'), ref: attribution.get('ref'), eventSlug, email: form.get('email'), guestName: form.get('guestName'), phone: form.get('phone') ?? '', partySize: Number(form.get('partySize') ?? 1), acceptedTerms: form.get('acceptedTerms') === 'on', announcementsOptIn: mode === 'interest' && form.get('announcementsOptIn') === 'on', platformAnnouncementsOptIn: mode === 'rsvp' && form.get('platformAnnouncementsOptIn') === 'on' }) });
      const data = await response.json() as { error?: string; message: string; canManage?: boolean };
      if (response.status === 409 && openingLimit > 0) {
        setPaidOnly(true);
        return;
      }
      if (!response.ok) throw new Error(data.error ?? 'Registration could not be saved.');
      if (mode === 'rsvp' && data.canManage === true) window.dispatchEvent(new Event('bct:attendee-session-changed'));
      setPlatformOptIn(mode === 'rsvp' && form.get('platformAnnouncementsOptIn') === 'on');
      registrationDrafts.clear(eventSlug, mode);
      setMessage(data.message); setCanManage(data.canManage === true); setSent(true);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Could not connect. Your details are still here. Try again.'); }
    finally { setBusy(false); inFlight.current = false; }
  }
  return <section className="registration-form">
    {paidOnly ? <div role="status">
      <h2>All {openingLimit} free spots are taken.</h2>
      <p>Tickets are now GH₵{price} each plus the booking fee. If you already booked, check <Link href="/my-nights">My Nights</Link>.</p>
      <Link className="ticket-action" href={`/checkout/${eventSlug}`}>Choose tickets</Link>
    </div> : <>
    {mode === 'rsvp' && !runtime.openSecurePage ? <MyRegistrations eventSlug={eventSlug} onCountChange={setRegistrationCount} refreshKey={sent ? 1 : 0} /> : null}
    {!registrationCount ? <>
    {mode === 'rsvp' && !sent && !open ? <div className="registration-expectations">
      <p>{guidance.beforeRequest}</p>
      {guidance.schedule ? <p>{guidance.schedule}</p> : null}
    </div> : null}
    {!open ? <ActionButton ref={trigger} disabled={!ready || runtime.stale} aria-busy={!ready} onClick={(event) => {
      if (runtime.openSecurePage) { void runtime.openSecurePage(`/rsvp/${eventSlug}${window.location.search}`); return; }
      openingPointer.current = event.detail ? { x: event.clientX, y: event.clientY, at: event.timeStamp } : null;
      setOpen(true);
      requestAnimationFrame(() => nameInput.current?.focus());
    }}>{mode === 'interest' ? 'Keep me posted' : approvalRequired ? 'Request an RSVP' : 'RSVP'}</ActionButton> : <form onSubmit={submit} onChange={rememberDraft} onClickCapture={(event) => {
      // Expansion can move Close or a consent control under the second tap.
      // Ignore only the immediate repeat at the opener's original screen position.
      const first = openingPointer.current;
      openingPointer.current = null;
      if (first && event.detail > 0 && event.timeStamp - first.at < 400 &&
          Math.hypot(event.clientX - first.x, event.clientY - first.y) <= 6) {
        event.preventDefault();
        event.stopPropagation();
      }
    }}>
      {!sent ? <>{mode==='interest'?<p>Date drops & updates</p>:null}<h2>{mode === 'interest' ? 'Be first to hear' : 'Your RSVP'}</h2>
      <p>{mode === 'interest' ? 'Get the next date drop in your inbox. You’ll still need to book your spot.' : `${guidance.form}${guidance.room ? ` ${guidance.room}` : ''}`}</p>
      {mode === 'rsvp' && !guidance.room ? <p><Link href="/help#room-private">About The Room</Link></p> : null}
      {deadline?<p>Register by {new Date(deadline).toLocaleString('en-GH',{timeZone:'Africa/Accra',dateStyle:'medium',timeStyle:'short'})} (Accra time).</p>:null}</> : null}
      {!sent ? <fieldset disabled={!ready || busy} aria-busy={!ready || busy}><label>Your name<input ref={nameInput} name="guestName" defaultValue={draft?.guestName} autoComplete="name" required minLength={2} maxLength={120} /></label><label>Email address<input name="email" defaultValue={draft?.email} type="email" inputMode="email" autoCapitalize="none" spellCheck={false} autoComplete="email" required maxLength={254} /></label>{mode === 'rsvp' ? <><label>Phone (optional)<input name="phone" defaultValue={draft?.phone} type="tel" autoComplete="tel" maxLength={40} /></label>{maxPartySize > 1 ? <label>Guests, including you<select name="partySize" defaultValue={Math.min(maxPartySize, Math.max(1, Number(draft?.partySize) || 1))}>{Array.from({ length: maxPartySize }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</select></label> : null}</> : null}<div className="registration-confirmation"><div className="registration-consents" role="group" aria-label="Email updates and terms"><label className="registration-consent"><input name={mode === 'rsvp' ? 'platformAnnouncementsOptIn' : 'announcementsOptIn'} type="checkbox" /><span>{mode === 'rsvp' ? 'Keep me posted on new nights from BeCore Tickets.' : 'Email me updates from this event and host.'}</span></label><label className="registration-consent"><input name="acceptedTerms" type="checkbox" required /><span>I accept the <Link href="/terms#purchase" target="_blank">event terms</Link> and <Link href="/privacy" target="_blank">privacy notice</Link>.</span></label></div><ActionButton type="submit" disabled={busy}>{busy ? 'Sending…' : mode === 'rsvp' ? 'Send RSVP' : 'Send my confirmation link'}</ActionButton></div>{!initiallyOpen ? <ActionButton variant="text" icon={null} onClick={() => { setOpen(false); requestAnimationFrame(() => trigger.current?.focus()); }}>Close form</ActionButton> : null}</fieldset> : null}
      {sent && mode === 'rsvp' ? <div className="registration-success" role="status"><span aria-hidden="true">✓</span><h2>RSVP received.</h2><p>Outfit planning starts now.</p>{approvalRequired ? <p className="registration-success__detail">Check My Nights for the host’s decision. Your request is not a confirmed spot.</p> : <p className="registration-success__detail">Check My Nights to see whether your spot is confirmed or waitlisted.</p>}</div> : sent ? <div className="registration-success" role="status"><h2>Check your inbox.</h2>{message ? <p>{message}</p> : null}<p className="registration-success__detail">Check spam if you don’t see the link. It lasts 20 minutes. This doesn’t reserve a spot.</p></div> : message ? <p role="alert">{message}</p> : null}

    </form>}
    </> : null}
    {sent && platformOptIn ? <p>Email updates: confirm the link in your inbox if needed. <Link href="/account/privacy">Manage updates</Link></p> : null}
    {sent && mode === 'rsvp' && !registrationCount ? <>{canManage ? <Link href="/my-nights?view=rsvps">View my RSVP in My Nights</Link> : <p>Already registered? <Link href="/my-nights">Use your registration email to recover your RSVP.</Link></p>}</> : null}
    {mode === 'rsvp' && (canManage || registrationCount > 0) ? <ConfirmationNotifications /> : null}
    </>}
  </section>;
}
