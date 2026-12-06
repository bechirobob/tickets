import { Gem } from "lucide-react";
import type { CustomerEvent } from "../../../lib/customer-screen";
import { formatGhanaCedis, isTableTier, type TicketTierStatus } from "../../../lib/ticket-tiers";

const tierStatus: Partial<Record<TicketTierStatus, string>> = { sold_out: "Sold out", upcoming: "Sales soon", closed: "Sales closed" };

export default function EventTicketOptions({ event, salesPending }: { event: CustomerEvent; salesPending: boolean }) {
  const visibleTiers = event.ticketTiers.filter((tier) => tier.status !== "hidden");
  const admissions = visibleTiers.filter((tier) => !isTableTier(tier));
  const tables = visibleTiers.filter(isTableTier);

  return <div className="event-editorial-options">
    <h2 className="event-editorial-section-title">{tables.length ? "Tickets & tables" : "Tickets"}</h2>
    {salesPending ? <section className="event-editorial-option">
      <div><b>{event.startsAt ? "Admission" : "Tickets coming soon"}</b>
        <span>{event.startsAt ? "The price is set. Ticket sales open soon." : "Keep the outfit ready. We’ll sort the date."}</span>
      </div>
      {event.startsAt ? <strong>{formatGhanaCedis(event.priceFromMinor)}</strong> : null}
    </section> : [
      { label: "Admission", tiers: admissions },
      { label: "Tables", tiers: tables },
    ].filter(({ tiers }) => tiers.length).map(({ label, tiers }) => <div className="event-editorial-option-group" key={label}>
      {tables.length && admissions.length ? <h3>{label}</h3> : null}
      {tiers.map((tier) => <section className="event-editorial-option" key={tier.id}>
        <div>
          <b>{tier.name}</b>
          <span>{tier.description}{tier.scarcityLabel ? ` · ${tier.scarcityLabel}` : ""}</span>
          {tier.roomBadge === "VIP" ? <small className="tier-vip-note"><Gem size={11} aria-hidden="true" /> Your VIP badge, plus a private line to the host when concierge is open</small> : null}
        </div>
        <strong>{tierStatus[tier.status] ?? formatGhanaCedis(tier.priceMinor)}</strong>
      </section>)}
    </div>)}
  </div>;
}
