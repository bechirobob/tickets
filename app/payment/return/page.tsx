import { guestListSlug } from "../../../lib/guest-list";
import { findCuratedEvent } from "../../events";
import PaymentReturn from "./payment-return";

export default async function PaymentReturnPage({ searchParams }: { searchParams: Promise<{ event?: string }> }) {
  const { event } = await searchParams;
  // This hint chooses public presentation only. PaymentReturn verifies the order separately.
  const listing = event === guestListSlug ? await findCuratedEvent(guestListSlug) : null;
  return <PaymentReturn identity={listing ? { title: listing.title, image: listing.image, date: listing.fullDate, venue: listing.venue } : null} />;
}
