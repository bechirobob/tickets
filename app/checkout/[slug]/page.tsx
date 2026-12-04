import { installmentSettings } from "../../../lib/installment-settings";
import { paystackAvailable } from "../../../lib/paystack-environment";
import { registrationSettings, registrationsOpen } from "../../../lib/registrations";
import { seevAvailable, seevCryptoAvailable } from "../../../lib/seevplus";
import CheckoutForm from "./checkout-form";
import { notFound, redirect } from "next/navigation";
import { findCuratedEvent } from "../../events";
import { resolveBookingFee } from "../../../lib/booking-fees";
import { guestListSlug } from "../../../lib/guest-list";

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
  const installment=paystackOnly ? null : await installmentSettings(env.DB,slug);
  const showSeev = !paystackOnly && slug !== guestListSlug;
  return <CheckoutForm installmentStepMinor={installment?.stepMinor} paystackEnabled={!installment && paystackAvailable(env,event.isTestEvent)} seevEnabled={showSeev && seevAvailable(env, event.isTestEvent)} seevCryptoEnabled={showSeev && !installment && seevCryptoAvailable(env, event.isTestEvent)} slug={slug} event={event} feeBasisPoints={await resolveBookingFee(slug)} />;
}
