import { Gem } from "lucide-react";
import type { CustomerEvent } from "../../../lib/customer-screen";
import { formatGhanaCedis, isTableTier, type TicketTierStatus } from "../../../lib/ticket-tiers";
import { isVipTableTier, sharedVipTableDescription, vipTableAdmissions, vipTableDescription, vipTableName, vipTablePriceLabel } from "../../../lib/vip-table-presentation";
import VipTablePerks from "../../vip-table-perks";

const tierStatus: Partial<Record<TicketTierStatus, string>> = { sold_out: "Sold out", upcoming: "Sales soon", closed: "Sales closed" };

export default function EventTicketOptions({ event, salesPending }: { event: CustomerEvent; salesPending: boolean }) {
  const visibleTiers = event.ticketTiers.filter((tier) => tier.status !== "hidden");
  const admissions = visibleTiers.filter((tier) => !isTableTier(tier));
  const tables = visibleTiers.filter(isTableTier);
  const vipTables = tables.filter(isVipTableTier);
  const genericTables = tables.filter(tier => !isVipTableTier(tier));
  const sharedVipDescription = sharedVipTableDescription(vipTables);
  const groups = [
    { label: "Admission", tiers: admissions, vip: false },
    { label: "Tables", tiers: genericTables, vip: false },
    { label: "VIP tables", tiers: vipTables, vip: true },
  ].filter(({ tiers }) => tiers.length);

  return <div className="event-editorial-options">
    <h2 className="event-editorial-section-title">{tables.length ? "Tickets & tables" : "Tickets"}</h2>
    {salesPending ? <section className="event-editorial-option">
      <div><b>{event.startsAt ? "Admission" : "Tickets coming soon"}</b>
        <span>{event.startsAt ? "The price is set. Ticket sales open soon." : "Keep the outfit ready. We’ll sort the date."}</span>
      </div>
      {event.startsAt ? <strong>{formatGhanaCedis(event.priceFromMinor)}</strong> : null}
    </section> : groups.map(({ label, tiers, vip }) => <div className="event-editorial-option-group" key={label}>
      {groups.length > 1 ? <h3>{label}</h3> : null}
      {tiers.map((tier) => {
        const status = tierStatus[tier.status];
        if (vip) {
          const description = vipTableDescription(tier.description);
          return <section className="event-editorial-option event-editorial-option--vip" key={tier.id}>
            <div>
              <b>{vipTableName}</b>
              <span>{vipTableAdmissions(tier.admissionsPerUnit ?? 1)}</span>
              {status || tier.scarcityLabel ? <span>{status ?? tier.scarcityLabel}</span> : null}
              {description && description !== sharedVipDescription ? <span>{description}</span> : null}
            </div>
            <div className="event-editorial-vip-price"><strong>{formatGhanaCedis(tier.priceMinor)}</strong><span>{vipTablePriceLabel}</span></div>
          </section>;
        }
        return <section className="event-editorial-option" key={tier.id}>
          <div>
            <b>{tier.name}</b>
            <span>{tier.description}{tier.scarcityLabel ? ` · ${tier.scarcityLabel}` : ""}</span>
            {tier.roomBadge === "VIP" ? <small className="tier-vip-note"><Gem size={11} aria-hidden="true" /> Your VIP badge, plus a private line to the host when concierge is open</small> : null}
          </div>
          <strong>{status ?? formatGhanaCedis(tier.priceMinor)}</strong>
        </section>;
      })}
      {vip ? <VipTablePerks sharedDescription={sharedVipDescription} /> : null}
    </div>)}
  </div>;
}
