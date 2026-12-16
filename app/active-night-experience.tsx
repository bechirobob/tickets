"use client";

import Image from "next/image";
import Link from "next/link";
import {
  ArrowUp,
  ArrowUpRight,
  AudioLines,
  CarFront,
  BadgeCheck,
  BatteryFull,
  CalendarDays,
  Camera,
  ConciergeBell,
  ChevronLeft,
  Gem,
  LockKeyhole,
  Signal,
  Wifi,
} from "lucide-react";
import type { CSSProperties } from "react";
import { useState } from "react";
import EventExplorer from "./event-explorer";
import DropCampaignArtwork from "./drop-campaign-artwork";
import { eventImageUrl } from "./event-images";
import type { CustomerEvent } from "../lib/customer-screen";
import RoomPreviewCarousel, { type RoomSceneProps, useRoomPlayback } from "./room-preview-carousel";
import { useRoomDemo } from "./use-room-demo";
import { FlashMarker, RoomComposeContent, RoomReaction } from "./room-chat-parts";
import SegmentedControl from "./segmented-control";
import { ActionLink } from "./action";

const fallbackImage = "/atmospheres/behind-the-night.webp";

const sceneThemes: Record<CustomerEvent["vibe"], { acid: string; signal: string; bone: string; dark: string }> = {
  "Late night": { acid: "#d7f45b", signal: "#bd3f11", bone: "#f1eee6", dark: "#10110f" },
  "Day party": { acid: "#f0d36d", signal: "#a94718", bone: "#f4efe2", dark: "#16130d" },
  "Alté": { acid: "#c8d9f2", signal: "#a74432", bone: "#edf0ef", dark: "#101216" },
  "Amapiano": { acid: "#e2c9eb", signal: "#963d50", bone: "#f2ecee", dark: "#151014" },
};

function HostUpdate({ label, time, dateTime, title, detail, compact = false }: { label: string; time: string; dateTime: string; title: string; detail: string; compact?: boolean }) {
  return <article className={`scene-host${compact ? " scene-host--compact" : ""}`}>
    <span className="scene-host__mark" aria-hidden="true"><BadgeCheck size={14} /></span>
    <div className="scene-host__content">
      <header><small>{label}</small><time dateTime={dateTime}>{time}</time></header>
      <p><strong>{title}</strong> <span>{detail}</span></p>
    </div>
  </article>;
}

function RoomPhone({ event, heroImage, conversation }: { event: CustomerEvent | null; heroImage: string; conversation: "arrival" | "inside" }) {
  const eventTitle = event?.title ?? "After Dark";
  const venue = event?.venue ?? "the venue";
  const { paused, reducedMotion } = useRoomPlayback();
  const { phoneRef, streamRef, step, ready, running, visible, visibleCount, typing, resetting, completeStep, pauseReason } = useRoomDemo(paused, reducedMotion, 0, conversation === "inside" ? 4 : 5);

  return <article ref={phoneRef} data-demo-step={step} data-demo-ready={ready} data-demo-running={running} data-demo-visible={visible} data-demo-complete-step={completeStep} data-demo-pause-reason={pauseReason ?? undefined} className={`room-product-phone room-product-phone--${conversation}`} role="group" aria-roledescription="slide" aria-label={conversation === "arrival" ? "Before arrival, 1 of 2" : "Inside the night, 2 of 2"}>
    <Image className="room-product-phone__render" src={`/devices/box-office-${conversation}.webp`} width={732} height={1485} alt="" aria-hidden="true" unoptimized />
    <div className="room-product-phone__display">
    <div className="room-product-phone__hardware" aria-hidden="true"><span>{conversation === "arrival" ? "9:24" : "10:48"}</span><i /><b><Signal size={9} /><span>5G</span><Wifi size={10} /><BatteryFull size={13} /></b></div>
    <div className="room-product-phone__screen">
      <header className="room-product-phone__header"><ChevronLeft size={17} aria-hidden="true" /><Image src={eventImageUrl(heroImage, 120)} width={24} height={30} alt="" aria-hidden="true" unoptimized /><div><small>The Room</small><b>{eventTitle}</b></div><span>Preview</span></header>
      <div ref={streamRef} className="room-product-phone__stream" data-resetting={resetting} aria-live="off">
        {conversation === "arrival" ? <>
          <article data-room-item="arrival-0" hidden={visibleCount < 1} className="scene-message"><span>K</span><div className="scene-message__body"><small className="scene-message__meta">Kofi · 9:18 PM</small><div className="chat-message-anchor"><div className="scene-message__bubble"><p>Anyone at {venue} yet?</p></div><div className="chat-tapbacks room-demo-reaction" data-reaction-visible={visibleCount >= 1} style={{ "--reaction-delay": "650ms" } as CSSProperties} aria-label="4 laughing reactions"><RoomReaction emoji="😂" count={4} /></div></div></div></article>
          <article data-room-item="arrival-1" hidden={visibleCount < 2} className="scene-message scene-message--own"><div className="scene-message__body"><small className="scene-message__meta">You · 9:19 PM</small><div className="chat-message-anchor"><div className="scene-message__bubble"><p>“Five minutes away” in the spiritual sense.</p></div><div className="chat-tapbacks room-demo-reaction" data-reaction-visible={visibleCount >= 2} style={{ "--reaction-delay": "650ms" } as CSSProperties} aria-label="2 laughing reactions"><RoomReaction emoji="😂" count={2} /></div></div></div></article>
          <article data-room-item="arrival-2" hidden={visibleCount < 3} className="scene-message"><span>A</span><div className="scene-message__body"><small className="scene-message__meta">Ama · 9:20 PM</small><div className="chat-message-anchor"><div className="scene-message__bubble"><p>Send the pin. Abena’s coming too.</p></div></div></div></article>
          <article data-room-item="arrival-3" hidden={visibleCount < 4} className="scene-message"><span>Y</span><div className="scene-message__body"><small className="scene-message__meta">Yaw · 9:22 PM</small><div className="chat-message-anchor"><div className="scene-message__bubble"><p>By the entrance. Look for the loud shirt.</p></div><div className="chat-tapbacks room-demo-reaction" data-reaction-visible={visibleCount >= 4} style={{ "--reaction-delay": "650ms" } as CSSProperties} aria-label="3 fire reactions"><RoomReaction emoji="🔥" count={3} /></div></div></div></article>
          <article data-room-item="arrival-4" hidden={visibleCount < 5} className="scene-message scene-message--own"><div className="scene-message__body"><small className="scene-message__meta">You · 9:24 PM</small><div className="chat-message-anchor"><div className="scene-message__bubble"><p>Found the car. Nobody move.</p></div></div></div></article>
        </> : <>
          <article data-room-item="inside-0" hidden={visibleCount < 1} className="scene-message"><span>A</span><div className="scene-message__body"><small className="scene-message__meta">Ama <b className="scene-vip-badge" title="VIP ticket holder"><Gem size={10} aria-hidden="true" /><span className="sr-only">VIP ticket holder</span></b> · 10:42 PM</small><div className="chat-message-anchor"><div className="scene-message__bubble"><p>{event?.vibe ?? "Front left"} is the move tonight.</p></div><div className="chat-tapbacks room-demo-reaction" data-reaction-visible={visibleCount >= 1} style={{ "--reaction-delay": "650ms" } as CSSProperties} aria-label="6 watching reactions"><RoomReaction emoji="👀" count={6} /></div></div></div></article>
          <article data-room-item="inside-1" hidden={visibleCount < 2} className="scene-flash-message"><small>Ama · 10:43 PM</small><FlashMarker /></article>
          <article data-room-item="inside-2" hidden={visibleCount < 3} className="scene-message scene-message--own"><div className="scene-message__body"><small className="scene-message__meta">You · 10:44 PM</small><div className="chat-message-anchor"><div className="scene-message__bubble"><p>Found you. This set is ridiculous.</p></div><div className="chat-tapbacks room-demo-reaction" data-reaction-visible={visibleCount >= 3} style={{ "--reaction-delay": "650ms" } as CSSProperties} aria-label="5 fire reactions"><RoomReaction emoji="🔥" count={5} /></div></div></div></article>
          <div data-room-item="host" hidden={visibleCount < 4}><HostUpdate label="HOST UPDATE" time="10:47 PM" dateTime="22:47" title="Gate change." detail="Use Gate 2 for last entry." compact /></div>
        </>}
        {typing && <div className="room-demo-typing" data-room-item="typing" aria-label="Someone is typing"><span /><span /><span /></div>}
      </div>
      <div className="room-product-phone__composer chat-compose-bar" aria-hidden="true"><RoomComposeContent accessory={<>{conversation === "inside" && <span className="scene-concierge" aria-label="VIP concierge"><ConciergeBell size={15} /></span>}<Camera size={17} /></>} field={<span className="chat-compose-placeholder">Message The Room</span>} send={<span className="chat-send"><ArrowUp size={16} /></span>} /></div>
    </div>
    <span className="room-product-phone__home" aria-hidden="true" />
    </div>
  </article>;
}

function RoomIntro({ active, select }: RoomSceneProps) {
  return <div className="room-product-scene__copy">
    <Link className="room-access" href="/help#room-private">
      <LockKeyhole size={14} aria-hidden="true" /> Private to guests with Room access <ArrowUpRight size={15} aria-hidden="true" />
    </Link>
    <h2 id="room-title">The night has a <span>Room.</span></h2>
    <p aria-live="polite">{active === 0
      ? "Find your people before you find the dance floor."
      : "Get host updates and Flashes you get one look at."}</p>
    <SegmentedControl role="group" aria-label="Choose a Room preview" className="room-scenes">
      <button type="button" aria-pressed={active === 0} onClick={() => select(0)}><CarFront size={19} aria-hidden="true" /> On the way</button>
      <button type="button" aria-pressed={active === 1} onClick={() => select(1)}><AudioLines size={19} aria-hidden="true" /> Inside</button>
    </SegmentedControl>
  </div>;
}

function RoomRecord({ active, select }: RoomSceneProps) {
  return <button type="button" className="room-record" data-side={active}
    aria-label={active === 0 ? "Flip record to Inside" : "Flip record to On the way"}
    onClick={() => select(1 - active)}>
    <svg viewBox="0 0 160 160" aria-hidden="true">
      <defs><path id="record-rim" d="M 19,80 a 61,61 0 1,1 122,0 a 61,61 0 1,1 -122,0" /></defs>
      <circle cx="80" cy="80" r="78" fill="var(--acid)" />
      <circle cx="80" cy="80" r="73" fill="none" stroke="currentColor" />
      <circle cx="80" cy="80" r="55" fill="none" stroke="currentColor" />
      <text fontSize="10" letterSpacing="2.25" fontWeight="750"><textPath href="#record-rim" textLength="381">BECORE TICKETS ✦ ACCRA GH ✦ BECORE TICKETS ✦ ACCRA GH ✦ </textPath></text>
      <text x="80" y="65" textAnchor="middle" fontWeight="800" letterSpacing="-1.2" fontSize="19">The Room</text>
      <circle cx="80" cy="80" r="6" />
      <text x="80" y="108" textAnchor="middle" fontWeight="750" letterSpacing="2" fontSize="12">SIDE {active === 0 ? "A" : "B"}</text>
    </svg>
  </button>;
}

export default function ActiveNightExperience({ events }: { events: CustomerEvent[] }) {
  const [observedAt] = useState(() => Date.now());
  const active = events.find((event) => event.eventState !== "cancelled" && event.eventState !== "postponed" && (!event.startsAt || Date.parse(event.endsAt ?? event.startsAt) > observedAt)) ?? null;
  const heroImage = active?.image ?? fallbackImage;
  const mood = active?.vibe ?? "Late night";
  const theme = Object.hasOwn(sceneThemes, mood) ? sceneThemes[mood] : sceneThemes["Late night"];
  const sceneStyle = {
    "--acid": theme.acid,
    "--signal": theme.signal,
    "--bone": theme.bone,
    "--scene-dark": theme.dark,
  } as CSSProperties;

  return <div className="active-night-experience" style={sceneStyle} data-active-night={active?.slug ?? "waiting"}>
    <section className="night-drop night-drop--compact" id="drop" aria-labelledby="drop-title">
      <div className="compact-section-head"><div><p className="night-kicker"><span /> The Drop / Accra</p><h1 id="drop-title">Where are we going?</h1></div></div>
      <DropCampaignArtwork />
      <EventExplorer events={events} featuredSlug={active?.slug} />
      {events.length > 0 && <div className="box-office-drop-actions"><ActionLink href="/events" icon={<CalendarDays size={16} />}>Browse all events</ActionLink></div>}
    </section>

    <section className="room-product-scene active-night-room" id="the-room" aria-labelledby="room-title">
      <Image className="room-product-scene__atmosphere" src={eventImageUrl(heroImage, 1200, 75)} width={1200} height={800} sizes="100vw" alt="" aria-hidden="true" unoptimized />
      <RoomPreviewCarousel Intro={RoomIntro} RecordButton={RoomRecord}>
        <RoomPhone event={active} heroImage={heroImage} conversation="arrival" />
        <RoomPhone event={active} heroImage={heroImage} conversation="inside" />
      </RoomPreviewCarousel>
    </section>
  </div>;
}
