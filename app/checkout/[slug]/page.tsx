import { installmentSettings } from "../../../lib/installment-settings";
import { paystackAvailable } from "../../../lib/paystack-environment";
import { registrationSettings, registrationsOpen } from "../../../lib/registrations";
import { seevAvailable, seevCredentialsAvailable, seevCryptoAvailable } from "../../../lib/seevplus";
import { SHUKO_EVENT, shukoPaymentOptions } from "../../../lib/shuko-launch";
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
  const shuko = slug === SHUKO_EVENT ? shukoPaymentOptions(env, seevCredentialsAvailable(env, event.isTestEvent)) : null;
  const installment = shuko ? null : await installmentSettings(env.DB, slug);
  return <CheckoutForm
    installmentStepMinor={installment?.stepMinor}
    shukoDepositDeadline={shuko?.depositDeadline}
    paystackEnabled={!installment && paystackAvailable(env, event.isTestEvent)}
    seevEnabled={shuko ? shuko.momoProvider === "seevplus" : seevAvailable(env, event.isTestEvent)}
    seevCryptoEnabled={!shuko && !installment && seevCryptoAvailable(env, event.isTestEvent)}
    slug={slug} event={event} feeBasisPoints={await resolveBookingFee(slug)}
  />;
}
