import type { Metadata, Viewport } from "next";
import Script from "next/script";
import scannerAppBootstrap from "../lib/scanner-app-bootstrap";
import staffAppBootstrap from "../lib/staff-app-bootstrap";
import "../styles/customer.css";
import "./booking-consent.css";
import CustomerDock from "./customer-dock";
import PwaRegistration from "./pwa-registration";
import WorkspaceReturn from "./workspace-return";
import AnalyticsBeacon from "./analytics-beacon";
import MobileAppFrame from "./mobile-app-frame";
import BrandArrival from "./brand-arrival";
import "./brand-arrival.css";
import InputModality from "./input-modality";
import StaffAppSession from "./staff-app-session";
import "../styles/input-modality.css";
import "../styles/guest-list-experience.css";
import "./scan/scanner-app.css";

export const viewport: Viewport = { width: "device-width", initialScale: 1, viewportFit: "cover", interactiveWidget: "resizes-content", themeColor: "#281b2b" };

export const metadata: Metadata = {
  metadataBase: new URL("https://tickets.becoreops.com"),
  title: {
    default: "BeCore Tickets — Accra's party shortlist",
    template: "%s · BeCore Tickets",
  },
  description: "Accra nights worth leaving the house for. Pick your party, pay with MoMo or card and meet your people in The Room.",
  applicationName: "BeCore Tickets",
  openGraph: {
    type: "website",
    locale: "en_GH",
    siteName: "BeCore Tickets",
    title: "BeCore Tickets — Accra's party shortlist",
    description: "Give the group chat an actual plan. Accra parties, MoMo or card tickets and a private Room for the people going.",
    url: "/",
    images: [{ url: "/social-card.png?v=5", width: 1200, height: 630, alt: "BeCore Tickets — Accra's edited night out" }],
  },
  twitter: {
    card: "summary_large_image",
    title: "BeCore Tickets — Accra's party shortlist",
    description: "Give the group chat an actual plan. Accra parties, MoMo or card tickets and a private Room for the people going.",
    images: ["/social-card.png?v=5"],
  },
  manifest: "/manifest.webmanifest?v=5",
  themeColor: "#281b2b",
  icons: {
    icon: [
      { url: "/favicon.ico?v=5", sizes: "any" },
      { url: "/favicon.svg?v=5", type: "image/svg+xml" },
      { url: "/favicon-32x32.png?v=5", sizes: "32x32", type: "image/png" },
      { url: "/favicon-64x64.png?v=5", sizes: "64x64", type: "image/png" },
    ],
    shortcut: "/favicon.ico?v=5",
    apple: [{ url: "/apple-touch-icon.png?v=5", sizes: "180x180", type: "image/png" }],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en-GB">
      <head><link rel="preconnect" href="https://images.unsplash.com" crossOrigin="anonymous" />{/* Before paint: only an explicitly installed staff window may restore to staff. */}
        <Script id="scanner-app-launch" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: scannerAppBootstrap }} />
        <Script id="staff-app-launch" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: staffAppBootstrap }} />
      </head>
      <body><InputModality /><StaffAppSession /><BrandArrival /><MobileAppFrame /><WorkspaceReturn />{children}<CustomerDock /><AnalyticsBeacon /><PwaRegistration /></body>
    </html>
  );
}
