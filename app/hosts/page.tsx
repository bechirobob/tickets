import "./hosts.css";
import HostPortrait from "../host-portrait";
import BoxOfficeHeader from "../box-office-header";
import BoxOfficeFooter from "../box-office-footer";
import Link from "next/link";
import { ActionLink } from "../action";
import VelvetRope from "./velvet-rope";

import { getPublicEvents } from "../events";
import { hostSchedule, publicCredits, publicProfiles } from "../../lib/site-host";

export const dynamic = "force-dynamic";

export default async function HostsPage() {
  const { env } = await import("cloudflare:workers");
  const [profiles, catalogue] = await Promise.all([publicProfiles(env.DB), getPublicEvents()]);
  const upcoming = hostSchedule(catalogue).upcoming;
  const credits = await publicCredits(env.DB,upcoming.map(event=>event.slug));
  return <main className="hosts-page hosts-box-office">
    <BoxOfficeHeader />
    <div className="hosts-box-office__content">
      <section className="hosts-box-office__intro" aria-labelledby="hosts-heading">
        <p className="hosts-box-office__label">Hosts / Accra</p>
        <h1 id="hosts-heading">Meet your {profiles.length > 1 ? "hosts" : "host"}.</h1>
      </section>
      <section className="hosts-box-office__list" aria-label="Host directory">
        {!profiles.length ? <div><p>Host details are unavailable.</p><ActionLink href="/events" variant="text">Explore nights</ActionLink></div> :
        profiles.map(host=>{
          const eventCount = upcoming.filter(event=>credits.get(event.slug)?.some(item=>item.slug===host.slug)).length;
          return <article key={host.slug} className="host-ticket host-ticket--directory">
          <div className="host-ticket__copy">
            <p className="hosts-box-office__label host-ticket__verification">
              {host.verificationStatus === "verified" ? "Verified host" : "Reviewed host"} · {host.city}
            </p>
            <h2>{host.name}</h2>
            {host.brandName?.trim() ? <p className="host-ticket__brand">{host.brandName}</p> : null}
            {eventCount > 0 ? <p className="host-ticket__night-count">{eventCount} {eventCount === 1 ? "night" : "nights"}</p> : null}
            <ActionLink href={`/hosts/${host.slug}`} className="host-ticket__cta" icon={<VelvetRope />} aria-label={`View host: ${host.name}`}>View host</ActionLink>
          </div>
          <div className="host-ticket__stub">
            <Link href={`/hosts/${host.slug}`} className="host-directory-portrait" aria-label={`Meet ${host.name}`} tabIndex={-1}>
              <HostPortrait host={host} variant="directory" />
            </Link>
          </div>
        </article>})}
      </section>
    </div>
    <BoxOfficeFooter />
  </main>;
}
