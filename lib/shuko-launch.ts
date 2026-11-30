export const SHUKO_PAYSTACK_EVENT = "shuko-clubhouse";

/** A confirmed start is sufficient for this listing; the public end is unset. */
export function shukoSalesWithOpenEnd(slug: string, status: string | undefined) {
  return slug === SHUKO_PAYSTACK_EVENT && status === "end_pending";
}
