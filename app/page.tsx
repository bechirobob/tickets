import { customerEvent } from "../lib/customer-screen";
import HomeScreen from "./home-screen";
import { getPublicEvents } from "./events";
import { isWebsiteListedEvent } from "../lib/website-event-listings";
export const dynamic = "force-dynamic";

// Match the actual artwork, so a replacement flyer never shows an old preview.
const homepagePreviews = new Map([
  ["/events/shuko-clubhouse-2000s-night.webp", "/events/shuko-clubhouse-2000s-night-720.webp"],
]);

export default async function Home() {
  // Give the card, its background and the Room preview one shared URL before rendering.
  const events = (await getPublicEvents()).filter(isWebsiteListedEvent).map(event => ({
    ...customerEvent(event),
    image: homepagePreviews.get(event.image) ?? event.image,
  }));
  return <HomeScreen events={events} />;
}
