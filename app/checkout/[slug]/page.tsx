import { installmentSettings } from "../../../lib/installment-settings";
import { openTableBalanceDeadline } from "../../../lib/event-table-payment-policy";
import { paystackAvailable, paystackForFullMobileMoney } from "../../../lib/paystack-environment";
import { registrationSettings, registrationsOpen } from "../../../lib/registrations";
import { seevAvailable, seevCryptoAvailable } from "../../../lib/seevplus";
import { checkoutEvent } from "../../../lib/customer-screen";
import CheckoutForm from "./checkout-form";
import { notFound, redirect } from "next/navigation";
import { findCuratedEvent } from "../../events";
import { resolveBookingFee } from "../../../lib/booking-fees";

export default async function CheckoutPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const event = await findCuratedEvent(slug);
  if (!event) notFound();
  const { env: registrationEnv } = await import("cloudflare:workers");
  const registration=await registrationSettings(registrationEnv.DB,slug);
  if (!registration || registration.mode !== "paid" || !registrationsOpen(registration)) redirect(`/event/${slug}`);
  if (!event.ticketTiers.some((tier) => tier.status === "available")) redirect(`/event/${slug}`);
  const { env } = await import("cloudflare:workers");
  const paystackOnly = slug === "shuko-clubhouse";
  const installment = paystackOnly ? null : await installmentSettings(env.DB,slug);
  const seevOn = !paystackOnly && seevAvailable(env, event.isTestEvent);
  const paystackOn = paystackAvailable(env, event.isTestEvent);
  const tableDepositsEnabled = seevOn && Boolean(openTableBalanceDeadline(event.startsAt));
  const testCryptoOn = env.ENVIRONMENT === 'test' && !paystackOnly && seevCryptoAvailable(env, event.isTestEvent);
  // Deposits and existing installment plans still use their separate Seev contracts.
  const seevFullMoMo = seevOn && !paystackForFullMobileMoney(env, event.isTestEvent);
  const paystackMoMoOn = paystackOn && !seevFullMoMo;
  return <CheckoutForm installmentStepMinor={seevOn ? installment?.stepMinor : undefined} tableDepositsEnabled={tableDepositsEnabled} paystackEnabled={paystackOn} paystackMobileMoneyEnabled={paystackMoMoOn} seevEnabled={seevFullMoMo} seevCryptoEnabled={testCryptoOn} slug={slug} event={checkoutEvent(event)} feeBasisPoints={await resolveBookingFee(slug)} />;
}
