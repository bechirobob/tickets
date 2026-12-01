import { installmentSettings } from "../../../lib/installment-settings";
import { paystackAvailable } from "../../../lib/paystack-environment";
import { registrationSettings, registrationsOpen } from "../../../lib/registrations";
import { seevAvailable, seevCryptoAvailable } from "../../../lib/seevplus";
import { SHUKO_PAYSTACK_EVENT } from "../../../lib/shuko-launch";
import { getEventTablePaymentOptions } from "../../../lib/event-table-payment-settings";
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
  const options = await getEventTablePaymentOptions(env, event);
  const fixedMomoProvider = options?.momoProvider ?? (slug === SHUKO_PAYSTACK_EVENT ? "paystack" : undefined);
  const installment = fixedMomoProvider ? null : await installmentSettings(env.DB, slug);
  return <CheckoutForm
    installmentStepMinor={installment?.stepMinor}
    tablePaymentOptions={options}
    fixedMomoProvider={fixedMomoProvider}
    paystackEnabled={!installment && paystackAvailable(env, event.isTestEvent)}
    seevEnabled={fixedMomoProvider ? fixedMomoProvider === "seevplus" : seevAvailable(env, event.isTestEvent)}
    seevCryptoEnabled={!fixedMomoProvider && !installment && seevCryptoAvailable(env, event.isTestEvent)}
    slug={slug} event={event} feeBasisPoints={await resolveBookingFee(slug)}
  />;
}
