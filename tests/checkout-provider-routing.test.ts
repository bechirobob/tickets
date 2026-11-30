import { expect, it } from "vitest";
import { paystackAvailable, paystackMobileMoneyAllowed } from "../lib/paystack-environment";

it("limits production Paystack to cards without disabling the paid card option", () => {
  const config = { ENVIRONMENT: "production", PAYSTACK_SECRET_KEY: "sk_live_fixture" } as const;
  expect(paystackAvailable(config, false)).toBe(true);
  expect(paystackMobileMoneyAllowed(config, false)).toBe(false);
  expect(paystackAvailable({ ...config, PAYSTACK_SECRET_KEY: "sk_test_fixture" }, false)).toBe(false);
});

it("preserves Paystack mobile-money rehearsals", () => {
  const config = { ENVIRONMENT: "production", PAYSTACK_SECRET_KEY: "sk_test_fixture" } as const;
  expect(paystackMobileMoneyAllowed(config, true)).toBe(true);
  expect(paystackAvailable(config, true)).toBe(true);
  expect(paystackMobileMoneyAllowed({ ENVIRONMENT: "test" }, false)).toBe(true);
});
