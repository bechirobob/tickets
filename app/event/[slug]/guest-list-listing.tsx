import Image from "next/image";
import Link from "next/link";
import { ArrowLeft, ArrowUpRight, CalendarDays, MapPin, Ticket } from "lucide-react";
import type { CustomerEvent, CustomerHost } from "../../../lib/customer-screen";
import { formatGhanaCedis } from "../../../lib/ticket-tiers";
import BrandLogo from "../../brand-logo";
import HostPortrait from "../../host-portrait";
import { eventImageUrl } from "../../event-images";
import EventActions from "./event-actions";
import { eventStory } from "../../../lib/event-story";
import EventStory from "./event-story";
import MemberActions from "../../member-actions";
import WaitlistControl from "./waitlist-control";

export default function GuestListListing({ event, host, checkoutHref, entryStatus, stale }: {
  event: CustomerEvent;
  host: CustomerHost | null;
  checkoutHref: string | null;
  entryStatus: string;
  stale?: boolean;
}) {
  const titleStart = /^On The\s+/iu.exec(event.title)?.[0];
  const story = eventStory(event.note, event.lineup, event.quip);
  const tickets = checkoutHref ? <Link href={checkoutHref} className="guest-list-action"><Ticket size={19} aria-hidden="true" /> Tickets &amp; tables</Link> : null;
  const price = <div className="guest-list-price"><small>Tickets from</small><strong>{formatGhanaCedis(event.priceFromMinor)}</strong></div>;

  return <main className="guest-list guest-list-landing">
    <header className="guest-list-masthead">
      <div className="guest-list-shell guest-list-masthead__inner">
        <Link href="/events" className="guest-list-text-link"><ArrowLeft size={17} aria-hidden="true" /> The Drop</Link>
        <Link href="/" className="brand-mark" aria-label="BeCore Tickets home"><BrandLogo /></Link>
        <EventActions title={event.title} eventSlug={event.slug} />
      </div>
    </header>
    <div className="guest-list-shell guest-list-landing__body">
      <section className="guest-list-hero" aria-labelledby="guest-list-title">
        <div>
          <h1 id="guest-list-title">{titleStart ? <>{titleStart.trim()} <span>{event.title.slice(titleStart.length)}</span></> : event.title}</h1>
          <div className="guest-list-facts">
            <div><CalendarDays size={18} aria-hidden="true" /><div>
              <strong>{event.startsAt ? <time dateTime={event.startsAt}>{event.fullDate}</time> : event.fullDate}</strong>
              {event.startsAt ? <small>{event.time} · Accra time</small> : null}
            </div></div>
            <div><MapPin size={18} aria-hidden="true" /><div>
              <strong>{event.venueMapUrl ? <a href={event.venueMapUrl} target="_blank" rel="noreferrer">{event.venue} <ArrowUpRight size={13} aria-hidden="true" /><span className="sr-only"> (opens map in a new tab)</span></a> : event.venue}</strong>
              <small>{event.area}</small>
            </div></div>
            {event.dressCode ? <div className="event-dress-code"><div><b>Dress code</b><p>{event.dressCode}</p></div></div> : null}
          </div>
          {host ? <div className="guest-list-host"><HostPortrait host={{ ...host, brandName: null, brandLogoUrl: null }} variant="event" /><div><small>Hosted by</small><Link href={`/hosts/${host.slug}`}>{host.name}</Link></div></div> : null}
          {tickets ? <div className="guest-list-hero__rail" inert={stale || undefined}>{tickets}{price}</div> : <p role="status">{entryStatus}</p>}
        </div>
        <figure className="guest-list-flyer"><Image src={eventImageUrl(event.image, 1200, 82)} width={1080} height={1920} sizes="(max-width: 650px) calc(100vw - 74px), 385px" alt={`Original ${event.title} event flyer`} priority unoptimized /></figure>
      </section>
      <section className="guest-list-about" aria-labelledby="guest-list-about">
        <div>
          <h2 id="guest-list-about">About the event</h2>
          {story.contacts.length || story.credits.length ? <EventStory note={event.note} lineup={event.lineup} quip={event.quip} ageRestriction={event.ageRestriction} showEntry={false} /> : <>
            {event.quip ? <p>{event.quip}</p> : null}
            {story.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
          </>}
          <p className="guest-list-about__meta">{[event.vibe, event.ageRestriction, !story.credits.length && event.lineup].filter(Boolean).join(" · ")}</p>
          {event.guestPerk ? <p>{event.guestPerk}</p> : null}
          {event.awarenessNote ? <p>{event.awarenessNote}</p> : null}
        </div>
        {event.startsAt ? <a href={`/api/calendar/${event.slug}`} className="guest-list-text-link"><CalendarDays size={18} aria-hidden="true" /> Add to calendar</a> : null}
      </section>
      <div className="guest-list-listing-tools" inert={stale || undefined}>
        <MemberActions eventSlug={event.slug} hostSlug={host?.slug} />
        <WaitlistControl eventSlug={event.slug} tiers={event.ticketTiers} />
      </div>
    </div>
    {tickets ? <div className="guest-list-dock" inert={stale || undefined}>{price}{tickets}</div> : null}
  </main>;
}
