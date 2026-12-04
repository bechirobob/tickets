import Image from "next/image";
import { eventImageUrl } from "./event-images";

export default function GuestListIdentity({ title, image, date, venue }: { title: string; image?: string | null; date: string; venue: string }) {
  return <div className="guest-list-identity">
    {image ? <Image src={eventImageUrl(image, 120, 78)} width={42} height={65} alt="" unoptimized /> : null}
    <div><strong>{title}</strong><small>{date} · {venue}</small></div>
  </div>;
}
