import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight, CalendarDays, DiscAlbum, MapPin, Mic } from "lucide-react";
import type { CustomerEventScreen } from "../../../lib/customer-screen";
import DiscoveryBackLink from "../../discovery-back-link";
import EventActions from "./event-actions";
import "./shuko-listing.css";

const accra = "Africa/Accra";

type ShukoListingProps = Pick<CustomerEventScreen, "event"> & {
  start: Date;
  startsAt: string;
  hostName?: string;
  checkoutHref: string | null;
  entryStatus: string;
  stale?: boolean;
};

export default function ShukoListing({ event, start, startsAt, hostName, checkoutHref, entryStatus, stale }: ShukoListingProps) {
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: accra, day: "2-digit" }).format(start);
  const month = new Intl.DateTimeFormat("en-GB", { timeZone: accra, month: "short" }).format(start);
  const weekday = new Intl.DateTimeFormat("en-GB", { timeZone: accra, weekday: "long" }).format(start);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: accra, hour: "numeric", minute: "2-digit", hour12: true }).format(start)
    .replace(/:00(?=\s)/u, "")
    .replace(/\b([ap])m$/iu, (_, letter: string) => `${letter.toLowerCase()}.m.`);
  const djs = event.lineup.split(",").map((name) => name.trim()).filter(Boolean);

  return <div className="shuko-listing">
    <header className="shuko-listing__shell shuko-listing__mast">
      <Link className="shuko-listing__brand" href="/">BeCore<span> Tickets</span></Link>
      <nav aria-label="Event navigation"><Link href="/events">The Drop</Link><span>Accra, GH</span></nav>
    </header>
    <main className="shuko-listing__shell shuko-listing__main">
      <DiscoveryBackLink />
      <div className="shuko-listing__grid">
        <section className="shuko-listing__copy" aria-labelledby="event-title">
          <div className="shuko-listing__organisers" aria-label="Presented by Clubhouse Inc and The Yorke Way">
            <Image src="/announcements/clubhouse-flyer-mark.webp" alt="Clubhouse Inc" width={111} height={82} unoptimized />
            <span aria-hidden="true" />
            <Image src="/announcements/yorke-way-flyer-mark.webp" alt="The Yorke Way" width={105} height={93} unoptimized />
          </div>
          <h1 id="event-title">Shuko <span>Clubhouse</span></h1>
          <div className="shuko-listing__doors">
            <time dateTime={startsAt}>
              <span className="sr-only">{event.fullDate}</span>
              <b aria-hidden="true">{day}</b><span aria-hidden="true"><strong>{month}</strong><small>{weekday}</small></span>
            </time>
            <div className="shuko-listing__hour"><strong>{time}</strong><small>Doors open · Accra time</small></div>
          </div>
          <div className="shuko-listing__venue">
            <span className="shuko-listing__icon-label"><MapPin aria-hidden="true" />Venue</span>
            <div><strong>{event.venue}</strong><p>{event.area}</p>
              {event.venueMapUrl ? <Link href={event.venueMapUrl} target="_blank" rel="noreferrer">Directions<span className="sr-only"> (opens map in a new tab)</span></Link> : null}
            </div>
          </div>
          <section className="shuko-listing__lineup" aria-labelledby="shuko-lineup-title">
            <p className="shuko-listing__eyebrow shuko-listing__icon-label"><DiscAlbum aria-hidden="true" />DJ lineup</p>
            <h2 id="shuko-lineup-title">The booth is booked.</h2>
            <ul aria-label="DJs">{djs.map((name) => <li key={name}>{name}</li>)}</ul>
          </section>
          <p className="shuko-listing__host shuko-listing__icon-label">
            <Mic aria-hidden="true" /><span className="sr-only">Event host: </span><strong>{hostName ?? "Kofi Billz"}</strong>
          </p>
        </section>
        <figure className="shuko-listing__flyer">
          <Image src={event.image} width={864} height={1536} alt="Shuko Clubhouse event flyer with the lineup and venue" priority unoptimized />
          <figcaption inert={stale || undefined}>
            {checkoutHref ? <Link className="shuko-listing__tickets" href={checkoutHref} prefetch={false}>
              Tickets &amp; Tables <ArrowUpRight size={15} aria-hidden="true" />
            </Link> : <p className="shuko-listing__availability">{entryStatus}</p>}
          </figcaption>
        </figure>
      </div>
    </main>
    <footer className="shuko-listing__shell shuko-listing__footer">
      <Link href="/">BeCore Tickets</Link>
      <div className="shuko-listing__footer-actions">
        <a href={`/api/calendar/${event.slug}`}><CalendarDays size={15} aria-hidden="true" /> Add to calendar</a>
        <EventActions title={event.title} eventSlug={event.slug} />
      </div>
    </footer>
  </div>;
}
