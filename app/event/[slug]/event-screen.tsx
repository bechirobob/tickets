"use client";

import DiscoveryBackLink from "../../discovery-back-link";
import EventStory from "./event-story";
import { eventArtworkPath } from "../../../lib/event-guest";
import RegistrationForm from "../../registration-form";
import { registrationOpeningMessage } from "../../../lib/registration-guidance";
import HostPortrait from "../../host-portrait";
import BoxOfficeHeader from "../../box-office-header";
import Link from "next/link";
import Image from "next/image";
import { ArrowUpRight, BadgeCheck, CalendarDays, Gem, MapPin, MessageCircle, Ribbon, ShieldCheck, Ticket } from "lucide-react";
import { eventImageUrl } from "../../event-images";
import { formatGhanaCedis } from "../../../lib/ticket-tiers";
import { ActionLink } from "../../action";
import EventActions from "./event-actions";
import MemberActions from "../../member-actions";
import WaitlistControl from "./waitlist-control";
import EventCountdown from "./event-countdown";
import EventPerkIcon from "./event-perk-icon";
import ShukoListing from "./shuko-listing";
import GuestListListing from "./guest-list-listing";
import { guestListSlug } from "../../../lib/guest-list";
import { eventColourScheme, eventPresentationStyle } from "../../../lib/event-presentation";
import "./event-details.css";
import "../../host-brand.css";

import { useCustomerRuntime } from "../../customer-runtime";
import type { CustomerEventScreen } from "../../../lib/customer-screen";

export default function EventScreen({ event, host, hosts, registration, promoterCode = "" }: CustomerEventScreen & { promoterCode?: string }) {
  const runtime = useCustomerRuntime();
  const slug = event.slug;
  const registrationMode = registration?.mode ?? "paid";
  const start = event.startsAt ? new Date(event.startsAt) : null;
  const calendarMonth = start ? new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "Africa/Accra" }).format(start) : "";
  const calendarDay = start ? new Intl.DateTimeFormat("en-GB", { day: "2-digit", timeZone: "Africa/Accra" }).format(start) : "";
  const eventTime = new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Africa/Accra" });
  const formatTime = (date: Date) => eventTime.format(date).replace(":00", "").toUpperCase();
  const colourScheme = eventColourScheme(event);
  const poster = Boolean(eventArtworkPath(event.image));
  const shukoPaidListing = slug === "shuko-clubhouse" && registration?.mode === "paid";
  const salesPending = event.scheduleStatus === "coming_soon" || (event.scheduleStatus === "end_pending" && !shukoPaidListing);
  const available = event.ticketTiers.some((tier) => tier.status === "available");
  const eventUnavailable = event.eventState === "cancelled" || event.eventState === "postponed";
  const bookingOpen = available && !eventUnavailable && !salesPending && (!registration || registration.open);
  const checkoutHref = `/checkout/${slug}${promoterCode ? `?ref=${encodeURIComponent(promoterCode)}` : ""}`;
  const entryStatus = event.eventState === "cancelled" ? "Cancelled"
    : event.eventState === "postponed" ? "Postponed"
    : salesPending ? "Bookings not open"
    : registration && !registration.open ? (registrationMode === "rsvp" ? "RSVP not open" : "Bookings not open")
    : registrationMode === "rsvp" ? (registration?.approvalRequired ? "Free RSVP · Host approval" : "Free RSVP")
    : registrationMode === "interest" ? "Event updates"
    : available ? "Tickets available" : "Tickets unavailable";
  if (slug === guestListSlug && registrationMode === "paid") {
    return <GuestListListing event={event} host={host} checkoutHref={bookingOpen ? checkoutHref : null} entryStatus={entryStatus} stale={runtime.stale} />;
  }
  if (shukoPaidListing && start && event.startsAt) {
    return <ShukoListing event={event} start={start} startsAt={event.startsAt} hostName={host?.name}
      checkoutHref={bookingOpen ? checkoutHref : null} entryStatus={entryStatus} stale={runtime.stale} />;
  }
  return <main className="event-page compact-event-page poster-event-page" data-colour-scheme={colourScheme} style={eventPresentationStyle(event)}>
    <BoxOfficeHeader />
    <div className="event-detail-toolbar"><DiscoveryBackLink /><EventActions title={event.title} eventSlug={event.slug} /></div>

    <div className="event-detail-layout">
      <figure className={`event-detail-poster${poster ? " event-detail-poster--portrait" : ""}`}>
        <Image src={eventImageUrl(event.image, 1200, 82)} width={poster ? 960 : 1200} height={poster ? 1423 : 900} sizes="(max-width: 760px) calc(100vw - 36px), (max-width: 1100px) 48vw, 540px" alt={`Event poster for ${event.title}`} priority unoptimized />
        {shukoPaidListing && bookingOpen ? <figcaption inert={runtime.stale || undefined}><ActionLink href={checkoutHref} icon={<Ticket size={18} />}>Tickets &amp; tables</ActionLink></figcaption> : null}
      </figure>
      <section className="event-detail-overview" aria-labelledby="event-title">
        <p className="event-entry-status"><Ticket size={15} aria-hidden="true" />{entryStatus}</p>
        <p className="eyebrow">{event.vibe}{event.isVerified ? <span className="event-detail-verified"><BadgeCheck size={15} aria-hidden="true" /> Verified event</span> : null}</p><h1 id="event-title">{event.title}</h1>
        <div className="event-detail-facts">
          {start && event.startsAt ? <div className="event-date-line">
            <time className="event-date-display" dateTime={event.startsAt} aria-label={event.fullDate}><b>{calendarDay}</b><span><strong>{calendarMonth}</strong><small>{event.day} · {start.getUTCFullYear()}</small></span></time>
            <div className="event-hours" aria-label={`${formatTime(start)}${event.endsAt ? ` to ${formatTime(new Date(event.endsAt))}` : " onwards"}, Accra time`}><span><b>{formatTime(start)}</b><small>Doors open</small></span>{event.endsAt ? <><i aria-hidden="true">—</i><span><b>{formatTime(new Date(event.endsAt))}</b><small>Last dance</small></span></> : null}</div>
          </div> : <div className="event-coming-soon"><h2>{event.fullDate}</h2><p>The exact date is still under wraps.</p></div>}
          <div className="event-arrival" id="getting-there">
            <dl className="event-practical-details">
              <div><dt><MapPin size={14} aria-hidden="true" /> Getting there</dt><dd>{event.venueMapUrl ? <Link href={event.venueMapUrl} target="_blank" rel="noreferrer" className="event-detail-venue">{event.venue}<ArrowUpRight size={15} aria-hidden="true" /><span className="sr-only"> (opens map in a new tab)</span></Link> : <strong>{event.venue}</strong>}<span>{event.area}</span></dd></div>
              {event.dressCode ? <div className="event-dress-code"><dt>Dress code</dt><dd><strong>{event.dressCode}</strong>{/^light pink\s*(?:&|and)\s*white$/iu.test(event.dressCode) ? <span className="event-dress-swatches" aria-hidden="true"><i /><i /></span> : null}</dd></div> : null}
            </dl>
          </div>
          {event.guestPerk ? <p className="event-guest-perk"><EventPerkIcon perk={event.guestPerk} /><span>{event.guestPerk}</span></p> : null}
          {event.awarenessNote ? <p className="event-awareness-note"><Ribbon size={19} strokeWidth={1.7} aria-hidden="true" />{event.awarenessNote}</p> : null}
        </div>
        <div className="event-primary-entry">
          {!eventUnavailable && !shukoPaidListing ? <div className="event-entry-action" inert={runtime.stale || undefined}>
            {registrationMode === "paid" && bookingOpen ? <ActionLink href={checkoutHref} icon={<Ticket size={18} />}>Get tickets</ActionLink> : <a className="event-booking-jump" href="#register" onClick={() => requestAnimationFrame(() => document.getElementById("register")?.focus({ preventScroll: true }))}>
              {registrationMode === "rsvp" ? (registration?.open ? "Request RSVP" : "RSVP details") : registrationMode === "interest" ? "Event updates" : "Tickets & entry"}
            </a>}
          </div> : null}
          {event.startsAt ? <a className="event-detail-calendar" href={`/api/calendar/${event.slug}`}><CalendarDays size={14} aria-hidden="true" /> Add to calendar</a> : null}
        </div>
        {registrationMode === "paid" && bookingOpen ? <p className="event-fee-notice">See your full total at checkout.</p> : null}
        <EventCountdown startsAt={event.startsAt} endsAt={event.endsAt} eventState={event.eventState} isPreview={event.isTestEvent} />
        {event.isTestEvent ? <p className="event-detail-preview"><strong>Preview event</strong> · Sample date and tickets for trying BeCore. This is not a live event booking.</p> : null}
      </section>
      {!shukoPaidListing ? <aside className="compact-ticket-panel" id="register" tabIndex={-1} aria-label={registrationMode === "rsvp" ? "RSVP details" : registrationMode === "interest" ? "Event updates" : "Tickets and entry"} inert={runtime.stale || undefined} onClickCapture={e => { if (runtime.stale) { e.preventDefault(); e.stopPropagation(); } }}>
        {registration && registrationMode !== "paid" ? <><p className="eyebrow">{registrationMode === "interest" ? "Stay in the loop" : "RSVP"}</p>{registration.open ? <RegistrationForm eventSlug={slug} mode={registrationMode as "rsvp" | "interest"} maxPartySize={registration.maxPartySize} approvalRequired={registration.approvalRequired} schedulePending={!event.startsAt} roomAccess={registration.roomAccess} deadline={registration.deadline ?? undefined} /> : <p>{registrationOpeningMessage(event.salesOpenAt) ?? 'The guest list is closed for this one.'}</p>}</> : <>
        <div><p className="eyebrow">{salesPending ? "The plan" : "Choose your access"}</p>{salesPending ? <section><div><b>{event.startsAt ? "Admission" : "Tickets coming soon"}</b><span>{event.startsAt ? "The price is set. Ticket sales open soon." : "Keep the outfit ready. We’ll sort the date."}</span></div>{event.startsAt ? <strong>{formatGhanaCedis(event.priceFromMinor)}</strong> : null}</section> : event.ticketTiers.filter((tier) => tier.status !== "hidden").map((tier) => <section key={tier.id}><div><b>{tier.name}</b><span>{tier.description}{tier.scarcityLabel ? ` · ${tier.scarcityLabel}` : ""}</span>{tier.roomBadge === "VIP" ? <small className="tier-vip-note"><Gem size={11} /> Your VIP badge, plus a private line to the host when concierge is open</small> : null}</div><strong>{tier.status === "sold_out" ? "Sold out" : tier.status === "upcoming" ? "Sales soon" : tier.status === "closed" ? "Sales closed" : formatGhanaCedis(tier.priceMinor)}</strong></section>)}</div>
        {salesPending ? <p className="event-state-notice">Ticket sales open soon.</p> : event.eventState === "cancelled" ? <p className="event-state-notice">This one’s been called off. Already paid? Check My Nights for refund help.</p> : event.eventState === "postponed" ? <p className="event-state-notice">New date loading. Hold onto your ticket and check back for the host’s update.</p> : registration && !registration.open ? <p className="event-state-notice">The guest list is closed for this one.</p> : !available ? <span className="checkout-link checkout-link--disabled">Tickets are taking a breather</span> : null}
        {!salesPending ? <p className="secure-note"><ShieldCheck size={14} /> Secure checkout</p> : null}
        <div className="ticket-unlocks"><MessageCircle size={17} /><span><b>Your ticket unlocks the night</b>My Nights, Before the Night, updates, The Room and Flashes.</span></div>
        <MemberActions eventSlug={event.slug} hostSlug={host?.slug} />
        <WaitlistControl eventSlug={event.slug} tiers={event.ticketTiers} />
        </>}
      </aside> : null}
      <article className="compact-event-main event-detail-story" id="event-story" tabIndex={-1}>
        <EventStory note={event.note} lineup={event.lineup} quip={event.quip} ageRestriction={event.ageRestriction} showEntry={!salesPending}/>
        {(hosts ?? (host ? [host] : [])).map(host => <section className={`event-host${host.brandName?.trim() ? " event-host--branded" : ""}`} key={host.slug}>
          <HostPortrait host={host} variant="event" className="event-host__portrait" />
          <div>
            {host.brandName?.trim() ? <>
              <p className="host-brand-eyebrow">{host.brandName}</p>
              <h2>{host.name}</h2>
              <div className="event-host__meta">
                {host.role !== "Host" ? <span>{host.role}</span> : null}
                <span><BadgeCheck size={13} aria-hidden="true" /> {host.verificationStatus === "verified" ? "Verified host" : "Reviewed Host"}</span>
              </div>
            </> : <><p><BadgeCheck size={13} /> {host.verificationStatus === "verified" ? "Verified host" : "Reviewed Host"}</p><h2>{host.name}</h2><span>{host.role} · {host.city}</span></>}
            <Link href={`/hosts/${host.slug}`}>View Host <ArrowUpRight size={14} /></Link>
          </div>
        </section>)}
      </article>

    </div>
  </main>;
}
