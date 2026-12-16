"use client";

import Link from "next/link";
import { ArrowUpRight, Bell, DoorOpen, Ticket } from "lucide-react";
import BoxOfficeFooter from "./box-office-footer";
import ActiveNightExperience from "./active-night-experience";
import type { CustomerEvent } from "../lib/customer-screen";
import ScrollReveal from "./scroll-reveal";
import BoxOfficeHeader from "./box-office-header";

const shortcuts = [
  { href: "/my-nights", Icon: Ticket, title: "Your tickets", detail: "Keep your bookings and entry passes in My Nights." },
  { href: "/help#room-private", Icon: DoorOpen, title: "The Room", detail: "See which passes get you in." },
  { href: "/help#room-notifications", Icon: Bell, title: "Host updates", detail: "Choose which alerts you get." },
];

export default function HomeScreen({ events }: { events: CustomerEvent[] }) {
  return <main className="night-home compact-home discovery-home" id="main-content" tabIndex={-1}>
    <a className="discovery-skip" href="#drop">Skip to events</a>
    <ScrollReveal />
    <BoxOfficeHeader />

    <ActiveNightExperience events={events} />

    <section className="box-office-guest-kit" aria-labelledby="guest-kit-title">
      <h2 id="guest-kit-title">Good to go.</h2>
      {shortcuts.map(({ href, Icon, title, detail }) =>
        <Link key={href} href={href}>
          <Icon aria-hidden="true" size={21} />
          <span>{title}</span>
          <ArrowUpRight aria-hidden="true" size={16} />
          <span className="sr-only">{detail}</span>
        </Link>
      )}
    </section>

    <BoxOfficeFooter home />
  </main>;
}
