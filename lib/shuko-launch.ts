export const SHUKO_EVENT = "shuko-clubhouse";
export const SHUKO_BALANCE_DEADLINE = "2026-12-04T21:00:00.000Z";
export const SHUKO_BALANCE_PATH = `/my-nights/${SHUKO_EVENT}/balance`;

export function formatShukoDeadline(deadline: string) {
  return new Intl.DateTimeFormat("en-GH", {
    day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Africa/Accra",
  }).format(new Date(deadline)) + " Accra time";
}

/** A confirmed start is sufficient for this listing; the public end is unset. */
export function shukoSalesWithOpenEnd(slug: string, status: string | undefined) {
  return slug === SHUKO_EVENT && status === "end_pending";
}

export function shukoTableTier(tier: string) {
  return /^table-for-[1-9]\d*$/u.test(tier);
}

export function shukoDepositMinor(totalMinor: number) {
  return Math.round(totalMinor * 0.4);
}

export function shukoPaymentOptions(
  config: Pick<Cloudflare.Env, "SHUKO_SEEV_MOMO" | "SHUKO_TABLE_DEPOSITS">,
  seevReady: boolean,
  now = Date.now(),
) {
  const seevMomo = seevReady && config.SHUKO_SEEV_MOMO === "true";
  return {
    momoProvider: seevMomo ? "seevplus" as const : "paystack" as const,
    depositDeadline: seevMomo && config.SHUKO_TABLE_DEPOSITS === "true" && now < Date.parse(SHUKO_BALANCE_DEADLINE)
      ? SHUKO_BALANCE_DEADLINE : null,
  };
}
