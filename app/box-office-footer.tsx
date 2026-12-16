"use client";

import { ArrowUp } from "lucide-react";
import Link from "next/link";
import BrandLogo from "./brand-logo";
import PaymentFooter from "./payment-footer";

export default function BoxOfficeFooter({ home = false }: { home?: boolean }) {
  return <footer className="night-footer compact-footer box-office-footer">
      <PaymentFooter />
      <BrandLogo prominent />
      <p>Accra, we’re going out. Tell the group chat.</p>
      <div><Link href="/staff">Event staff</Link><Link href="/organizer/submit">Organisers</Link><Link href="/about">About us</Link><Link href="/help">Help</Link><Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link></div>
      {home && <a className="home-to-top" href="#main-content" aria-label="Back to top"
        onClick={event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          document.getElementById("main-content")?.focus({ preventScroll: true });
          window.scrollTo({ top: 0, left: 0, behavior: "instant" });
        }}><ArrowUp aria-hidden="true" size={20} /></a>}
    </footer>;
}
