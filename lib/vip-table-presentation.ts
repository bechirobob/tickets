import { isTableTier, type TicketTier } from "./ticket-tiers";

export const vipTableName = "VIP table";
export const vipTablePriceLabel = "Minimum spend";

// Presentation only: a generic table and a single VIP admission keep their own copy.
export function isVipTableTier(tier: Pick<TicketTier, "name" | "roomBadge"> & { admissionsPerUnit?: number }) {
  return tier.roomBadge === "VIP" && isTableTier(tier);
}

export function vipTableAdmissions(count: number) {
  return `${count} ${count === 1 ? "admission" : "admissions"}`;
}

export function vipTableDescription(description: string) {
  // Remove only standalone legacy phrases, not sentences that qualify either term.
  return description.replace(/(?:^|(?<=[.!?])\s+|(?<=\n))[ \t]*(?:minimum spend(?:,[ \t]*admits[ \t]+\d+)?|admits[ \t]+\d+)(?:[.!?](?=\s|$)|(?=[ \t]*(?:\r?\n|$)))/giu, "").trim();
}

export function sharedVipTableDescription(tiers: Pick<TicketTier, "description">[]) {
  // A description still belongs to its row unless it is common to every option.
  if (tiers.length < 2) return "";
  const first = vipTableDescription(tiers[0].description);
  return first && tiers.every(tier => vipTableDescription(tier.description) === first) ? first : "";
}