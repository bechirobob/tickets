"use client";

import { shukoSalesWithOpenEnd } from "../../../lib/shuko-launch";
import DiscoveryBackLink from "../../discovery-back-link";
import EventStory from "./event-story";
import { eventArtworkPath } from "../../../lib/event-guest";
import RegistrationForm from "../../registration-form";
import { registrationOpeningMessage } from "../../../lib/registration-guidance";
import HostPortrait from "../../host-portrait";
import BrandLogo from "../../brand-logo";
import PublicNavigation from "../../mobile-navigation";
import Link from "next/link";
import Image from "next/image";
import { ArrowUpRight, BadgeCheck, CalendarDays, MapPin, MessageCircle, Ribbon, ShieldCheck, Ticket } from "lucide-react";
import { eventImageUrl } from "../../event-images";
import { formatGhanaCedis, isTableTier } from "../../../lib/ticket-tiers";
import { ActionLink } from "../../action";
import EventActions from "./event-actions";
import EventTicketOptions from "./event-ticket-options";
import MemberActions from "../../member-actions";
import WaitlistControl from "./waitlist-control";
import EventCountdown from "./event-countdown";
import EventPerkIcon from "./event-perk-icon";
import { eventColourScheme, eventPresentationStyle } from "../../../lib/event-presentation";
import "./event-details.css";
import "./event-editorial.css";
import "../../host-brand.css";

import { useCustomerRuntime } from "../../customer-runtime";
import type { CustomerEventScreen } from "../../../lib/customer-screen";

export default function EventScreen({ event, host, hosts, registration, promoterCode = "" }: CustomerEventScreen & { promoterCode?: string }) {
  const runtime = useCustomerRuntime();
  const slug = event.slug;
  const registrationMode = registration?.mode ?? "paid";
  const eventHosts = hosts ?? (host ? [host] : []);
  const primaryHost = eventHosts[0];
  const start = event.startsAt ? new Date(event.startsAt) : null;
  const eventTime = new Intl.DateTimeFormat("en-GB", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Africa/Accra" });
  const formatTime = (date: Date) => eventTime.format(date).replace(":00", "").toUpperCase();
  const colourScheme = eventColourScheme(event);
  const poster = Boolean(eventArtworkPath(event.image));
  const shukoPaidListing = slug === "shuko-clubhouse" && registration?.mode === "paid";
  const shukoBrand = Boolean(shukoPaidListing && start);
  const salesPending = event.scheduleStatus === "coming_soon" || (event.scheduleStatus === "end_pending" && !shukoSalesWithOpenEnd(slug, event.scheduleStatus));
  const available = event.ticketTiers.some((tier) => tier.status === "available");
  const hasTables = event.ticketTiers.some((tier) => tier.status !== "hidden" && isTableTier(tier));
  const eventUnavailable = event.eventState === "cancelled" || event.eventState === "postponed";
  const bookingOpen = available && !eventUnavailable && !salesPending && (!registration || registration.open);
  const checkoutHref = `/checkout/${slug}${promoterCode ? `?ref=${encodeURIComponent(promoterCode)}` : ""}`;
  const entryStatus = event.eventState === "cancelled" ? "Cancelled"
    : event.eventState === "postponed" ? "Postponed"
    : salesPending ? "Bookings not open"
    : registration && !registration.open ? (registrationMode === "rsvp" ? "RSVP not open" : "Bookings not open")
    : registrationMode === "rsvp" ? (event.freeThenPaidLimit ? `Free RSVP · First ${event.freeThenPaidLimit}` : registration?.approvalRequired ? "Free RSVP · Host approval" : "Free RSVP")
    : registrationMode === "interest" ? "Event updates"
    : available ? "Tickets available" : "Tickets unavailable";
  const sellingTickets = registrationMode === "paid" && bookingOpen;
  const ticketPrice = <div className="event-entry-price"><small>Tickets from</small><strong>{formatGhanaCedis(event.priceFromMinor)}</strong></div>;
  return <main className={`event-page compact-event-page poster-event-page editorial-event${shukoBrand ? " shuko-listing" : ""}`} data-colour-scheme={colourScheme} style={eventPresentationStyle(event)}>
    <header className="event-editorial-mast">
      <div className="event-detail-toolbar">
        <DiscoveryBackLink />
        <Link href="/" className="event-editorial-brand" aria-label="BeCore Tickets home"><BrandLogo /></Link>
        <div className="event-editorial-actions"><EventActions title={event.title} eventSlug={event.slug} /><PublicNavigation /></div>
      </div>
    </header>

    <div className="event-detail-layout">
      <div className="event-editorial-stage">
        <section className="event-detail-overview" aria-labelledby="event-title">
          {shukoBrand ? <div className="shuko-listing__organisers" aria-label="Presented by Clubhouse Inc and The Yorke Way">
            <Image src="/announcements/clubhouse-flyer-mark.webp" alt="Clubhouse Inc" width={111} height={82} unoptimized />
            <Image src="/announcements/yorke-way-flyer-mark.webp" alt="The Yorke Way" width={105} height={93} unoptimized />
          </div> : null}
          <h1 id="event-title" data-long-title={event.title.length > 32 || undefined}>{event.title}</h1>
          <div className="event-detail-facts">
            {start && event.startsAt ? <div className="event-date-line">
              <CalendarDays size={17} aria-hidden="true" />
              <div>
                <time className="event-date-display" dateTime={event.startsAt}>{event.fullDate}</time>
                <div className="event-hours" aria-label={`${formatTime(start)}${event.endsAt ? ` to ${formatTime(new Date(event.endsAt))}` : " onwards"}, Accra time`}>{event.time} · Accra time</div>
              </div>
            </div> : <div className="event-coming-soon"><h2>{event.fullDate}</h2><p>The exact date is still under wraps.</p></div>}
            <div className="event-arrival" id="getting-there">
              <dl className="event-practical-details">
                <div><dt><MapPin size={17} aria-hidden="true" /><span className="sr-only">Getting there</span></dt><dd>{event.venueMapUrl ? <Link href={event.venueMapUrl} target="_blank" rel="noreferrer" className="event-detail-venue">{event.venue}<ArrowUpRight size={15} aria-hidden="true" /><span className="sr-only"> (opens map in a new tab)</span></Link> : <strong>{event.venue}</strong>}<span>{event.area}</span></dd></div>
                {event.dressCode ? <div className="event-dress-code"><dt>Dress code</dt><dd><strong>{event.dressCode}</strong>{/^light pink\s*(?:&|and)\s*white$/iu.test(event.dressCode) ? <span className="event-dress-swatches" aria-hidden="true"><i /><i /></span> : null}</dd></div> : null}
              </dl>
            </div>
            {event.guestPerk ? <p className="event-guest-perk"><EventPerkIcon perk={event.guestPerk} /><span>{event.guestPerk}</span></p> : null}
            {event.awarenessNote ? <p className="event-awareness-note"><Ribbon size={19} strokeWidth={1.7} aria-hidden="true" />{event.awarenessNote}</p> : null}
          </div>
          {primaryHost ? <div className="event-editorial-host">
            <HostPortrait host={{ ...primaryHost, brandName: null, brandLogoUrl: null }} variant="event" />
            <div><small>Hosted by</small><Link href={`/hosts/${primaryHost.slug}`}>{primaryHost.name}</Link></div>
          </div> : null}
          {sellingTickets && !shukoBrand ? <div className="event-entry-strip" inert={runtime.stale || undefined}>
            {ticketPrice}<ActionLink href={checkoutHref} icon={<Ticket size={18} />}>{hasTables ? "Tickets & tables" : "Get tickets"}</ActionLink>
          </div> : null}
          {!sellingTickets ? <div className="event-primary-entry">
            <p className="event-entry-status"><Ticket size={15} aria-hidden="true" />{entryStatus}</p>
            {!eventUnavailable && !shukoPaidListing ? <a className="event-booking-jump" href="#register" inert={runtime.stale || undefined} onClick={() => requestAnimationFrame(() => document.getElementById("register")?.focus({ preventScroll: true }))}>
              {registrationMode === "rsvp" ? (registration?.open ? "Request RSVP" : "RSVP details") : registrationMode === "interest" ? "Event updates" : "Tickets & entry"}
            </a> : null}
          </div> : null}
          {event.isTestEvent ? <p className="event-detail-preview"><strong>Preview event</strong> · Sample date and tickets for trying BeCore. This is not a live event booking.</p> : null}
        </section>
        <figure className={`event-detail-poster${poster ? " event-detail-poster--portrait" : ""}${shukoBrand ? " shuko-listing__flyer" : ""}`}>
          <Image src={shukoBrand ? event.image : eventImageUrl(event.image, 1200, 82)} width={shukoBrand ? 864 : poster ? 960 : 1200} height={shukoBrand ? 1536 : poster ? 1423 : 900} sizes="(max-width: 760px) calc(100vw - 64px), 400px" alt={shukoBrand ? "Shuko Clubhouse event flyer with the lineup and venue" : `Original ${event.title} event flyer`} priority unoptimized />
          {shukoBrand && sellingTickets ? <figcaption className="event-entry-strip" inert={runtime.stale || undefined}>
            {ticketPrice}<ActionLink href={checkoutHref} prefetch={false} icon={<Ticket size={18} />}>Tickets &amp; Tables</ActionLink>
          </figcaption> : null}
        </figure>
      </div>
      <div className="event-editorial-content">
        <article className="compact-event-main event-detail-story" id="event-story" tabIndex={-1}>
          <h2 className="event-editorial-section-title">About the event</h2>
          <EventStory note={event.note} lineup={shukoBrand ? "" : event.lineup} quip={event.quip} ageRestriction={event.ageRestriction} showEntry={!salesPending} />
          {shukoBrand ? <section className="shuko-listing__lineup" aria-labelledby="shuko-lineup-title">
            <h3 id="shuko-lineup-title">DJ lineup</h3>
            <ul aria-label="DJs">{event.lineup.split(",").map(name => name.trim()).filter(Boolean).map((name, index) => <li key={index}>{name}</li>)}</ul>
          </section> : null}
          <div className="event-editorial-meta">
            <span>{event.vibe}</span>{event.isVerified ? <span className="event-detail-verified"><BadgeCheck size={15} aria-hidden="true" /> Verified event</span> : null}
            {event.startsAt ? <a className="event-detail-calendar" href={`/api/calendar/${event.slug}`}><CalendarDays size={16} aria-hidden="true" /> Add to calendar</a> : null}
          </div>
          {!shukoBrand ? <EventCountdown startsAt={event.startsAt} endsAt={event.endsAt} eventState={event.eventState} isPreview={event.isTestEvent} /> : null}
          {eventHosts.map(host => <section className={`event-host${host.brandName?.trim() ? " event-host--branded" : ""}`} key={host.slug}>
            <HostPortrait host={host} variant="event" className="event-host__portrait" />
            <div>
              {host.brandName?.trim() ? <>
                <p className="host-brand-eyebrow">{host.brandName}</p>
                <h2>{host.name}</h2>
                <div className="event-host__meta">
                  {host.role !== "Host" ? <span>{host.role}</span> : null}
                  <span><BadgeCheck size={13} aria-hidden="true" /> {host.verificationStatus === "verified" ? "Verified host" : "Reviewed Host"}</span>
                </div>
              </> : <><p><BadgeCheck size={13} aria-hidden="true" /> {host.verificationStatus === "verified" ? "Verified host" : "Reviewed Host"}</p><h2>{host.name}</h2><span>{host.role} · {host.city}</span></>}
              <Link href={`/hosts/${host.slug}`}>View Host <ArrowUpRight size={14} aria-hidden="true" /></Link>
            </div>
          </section>)}
        </article>
        {!shukoPaidListing ? <aside className="compact-ticket-panel" id="register" tabIndex={-1} aria-label={registrationMode === "rsvp" ? "RSVP details" : registrationMode === "interest" ? "Event updates" : "Tickets and entry"} inert={runtime.stale || undefined} onClickCapture={e => { if (runtime.stale) { e.preventDefault(); e.stopPropagation(); } }}>
          {registration && registration.mode !== "paid" ? <>
            <h2 className="event-editorial-section-title">{registration.mode === "interest" ? "Event updates" : "RSVP"}</h2>
            {registration.open ? <RegistrationForm eventSlug={slug} mode={registration.mode} maxPartySize={registration.maxPartySize} approvalRequired={registration.approvalRequired} schedulePending={!event.startsAt} roomAccess={registration.roomAccess} deadline={registration.deadline ?? undefined} freeThenPaidLimit={event.freeThenPaidLimit} priceMinor={event.priceFromMinor || 20000} /> : <p>{registrationOpeningMessage(event.salesOpenAt) ?? "The guest list is closed for this one."}</p>}
          </> : <>
            <EventTicketOptions event={event} salesPending={salesPending} />
            {salesPending ? <p className="event-state-notice">Ticket sales open soon.</p> : event.eventState === "cancelled" ? <p className="event-state-notice">This one’s been called off. Already paid? Check My Nights for refund help.</p> : event.eventState === "postponed" ? <p className="event-state-notice">New date loading. Hold onto your ticket and check back for the host’s update.</p> : registration && !registration.open ? <p className="event-state-notice">The guest list is closed for this one.</p> : !available ? <span className="checkout-link checkout-link--disabled">Tickets are taking a breather</span> : null}
            {sellingTickets ? <p className="secure-note"><ShieldCheck size={14} aria-hidden="true" /> Secure checkout</p> : null}
            <div className="ticket-unlocks"><MessageCircle size={17} aria-hidden="true" /><span><b>Your ticket unlocks the night</b>My Nights, Before the Night, updates, The Room and Flashes.</span></div>
            <MemberActions eventSlug={event.slug} hostSlug={primaryHost?.slug} />
            <WaitlistControl eventSlug={event.slug} tiers={event.ticketTiers} />
          </>}
        </aside> : null}
      </div>
    </div>
  </main>;
}
