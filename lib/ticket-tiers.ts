export type TicketTierStatus = "available" | "sold_out" | "hidden" | "upcoming" | "closed";

export type TicketTier = {
  id: string;
  recordId: string;
  name: string;
  description: string;
  priceMinor: number;
  admissionsPerUnit: number;
  maxUnitsPerOrder: number;
  capacityAdmissions: number;
  remainingAdmissions: number;
  status: TicketTierStatus;
  isTable?: boolean;
  roomBadge: "VIP" | null;
};

export function isTablePackage(code: string, name: string, explicit?: boolean): boolean {
  if (explicit === true) return true;
  // Keep the legacy package patterns in sync with the persisted table badge migration.
  const normalizedCode = code.trim().toLowerCase();
  const normalizedName = name.trim().toLowerCase();
  return normalizedCode === "table" || /^table-for-[1-9][0-9]*$/u.test(normalizedCode)
    || normalizedName === "table" || /^table for [1-9][0-9]*$/u.test(normalizedName);
}

export function formatGhanaCedis(amountMinor: number) {
  return `GH₵${(amountMinor / 100).toLocaleString("en-GH", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}
