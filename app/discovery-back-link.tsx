"use client";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { restorePublicDestination } from "./public-browsing-memory";

export default function DiscoveryBackLink() {
  return <Link href="/events" scroll={false} aria-label="Back to The Drop" className="back-link event-back-to-drop" onClick={event => {
    if (!event.button && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) restorePublicDestination("/events");
  }}><ArrowLeft size={15} aria-hidden="true" /><span>The Drop</span></Link>;
}
