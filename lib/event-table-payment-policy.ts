/** Per-event payment policy. An absent policy keeps the event's existing routing. */
export type EventTablePaymentSettings = {
  momoProvider: "paystack" | "seevplus";
  tableDepositTierIds: readonly string[];
  balanceDueAt: string | null;
};

export const TABLE_DEPOSIT_PERCENT = 40;

/** Integer pesewas, rounded to the nearest pesewa without floating-point percentage arithmetic. */
export function tableDepositMinor(totalMinor: number) {
  if (!Number.isSafeInteger(totalMinor) || totalMinor < 2) return null;
  const deposit = Math.floor(totalMinor / 5) * 2 + Math.round((totalMinor % 5) * 2 / 5);
  return deposit > 0 && deposit < totalMinor ? deposit : null;
}

export function eventTablePaymentOptions(
  settings: EventTablePaymentSettings | null,
  seevVerified: boolean,
  eventStartsAt: string,
  now: number,
) {
  if (!settings) return null;
  const useSeev = settings.momoProvider === "seevplus" && seevVerified;
  const deadline = settings.balanceDueAt ? Date.parse(settings.balanceDueAt) : NaN;
  const startsAt = Date.parse(eventStartsAt);
  const depositsOpen = useSeev && deadline > now && deadline < startsAt;
  return {
    momoProvider: useSeev ? "seevplus" as const : "paystack" as const,
    balanceDueAt: depositsOpen ? settings.balanceDueAt : null,
    tableDepositTierIds: depositsOpen ? settings.tableDepositTierIds : [],
  };
}

export function tableDepositQuote(
  options: ReturnType<typeof eventTablePaymentOptions>,
  tierId: string,
  totalMinor: number,
) {
  if (!options?.balanceDueAt || !options.tableDepositTierIds.includes(tierId)) return null;
  const dueMinor = tableDepositMinor(totalMinor);
  return dueMinor === null ? null : {
    dueMinor, remainingMinor: totalMinor - dueMinor, balanceDueAt: options.balanceDueAt,
  };
}

export function tableBalancePath(slug: string) {
  return `/my-nights/${encodeURIComponent(slug)}/balance`;
}

export function formatTableDeadline(deadline: string) {
  return new Intl.DateTimeFormat("en-GH", {
    day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Africa/Accra",
  }).format(new Date(deadline)) + " Accra time";
}
