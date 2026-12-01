import { describe, expect, it } from "vitest";
import { eventTablePaymentOptions, tableDepositMinor, tableDepositQuote } from "../lib/event-table-payment-policy";

const now = Date.parse("2026-12-01T21:00:00Z");
const start = "2026-12-05T21:00:00Z";
const deadline = "2026-12-04T21:00:00Z";
const settings = { momoProvider: "seevplus" as const, tableDepositTierIds: ["vip-three"], balanceDueAt: deadline };

describe("event table payment policy", () => {
  it("leaves events with no configuration on existing routing", () => {
    expect(eventTablePaymentOptions(null, true, start, now)).toBeNull();
  });

  it("does not open new deposits or route MoMo to an unverified provider", () => {
    const options = eventTablePaymentOptions(settings, false, start, now);
    expect(options?.momoProvider).toBe("paystack");
    expect(tableDepositQuote(options, "vip-three", 424_000)).toBeNull();
  });

  it("keeps full MoMo available independently of deposit cutoffs", () => {
    const options = eventTablePaymentOptions(settings, true, start, Date.parse(deadline));
    expect(options?.momoProvider).toBe("seevplus");
    expect(options?.balanceDueAt).toBeNull();
    for (const balanceDueAt of [start, "not a date", null]) {
      expect(eventTablePaymentOptions({ ...settings, balanceDueAt }, true, start, now)?.balanceDueAt).toBeNull();
    }
  });

  it("only quotes eligible tier IDs and always reconciles the remaining amount", () => {
    const options = eventTablePaymentOptions(settings, true, start, now);
    expect(tableDepositQuote(options, "vip-three", 424_000)).toEqual({
      dueMinor: 169_600, remainingMinor: 254_400, balanceDueAt: deadline,
    });
    expect(tableDepositQuote(options, "group-of-three", 53_000)).toBeNull();
  });

  it("rounds integer pesewas without yielding a zero deposit or zero balance", () => {
    expect([NaN, 0, 1, -100, 4.5].map(tableDepositMinor)).toEqual(Array(5).fill(null));
    expect([2, 3, 4, 5, 6, 7, 8].map(tableDepositMinor)).toEqual([1, 1, 2, 2, 2, 3, 3]);
    expect(tableDepositMinor(Number.MAX_SAFE_INTEGER)).toBe(3_602_879_701_896_396);
  });
});
