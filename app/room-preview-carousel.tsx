"use client";

import type { ComponentType, ReactNode, UIEvent } from "react";
import { createContext, useContext, useEffect, useRef, useState } from "react";

const Playback = createContext({ paused: false, reducedMotion: true });
export const useRoomPlayback = () => useContext(Playback);

export type RoomSceneProps = { active: number; select: (index: number) => void };

export default function RoomPreviewCarousel({ children, Intro, RecordButton }: {
  children: ReactNode;
  Intro: ComponentType<RoomSceneProps>;
  RecordButton: ComponentType<RoomSceneProps>;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [interacting, setInteracting] = useState(false);
  const [keyboardFocused, setKeyboardFocused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(true);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  function select(index: number) {
    const track = trackRef.current;
    if (!track) return;
    track.scrollTo({
      left: index === 0 ? 0 : track.scrollWidth - track.clientWidth,
      behavior: reducedMotion ? "instant" : "smooth",
    });
  }

  function trackPosition(event: UIEvent<HTMLDivElement>) {
    const track = event.currentTarget;
    setActive(track.scrollLeft > (track.scrollWidth - track.clientWidth) / 2 ? 1 : 0);
  }

  return <>
    <Intro active={active} select={select} />
    <div className="room-sleeve">
      <RecordButton active={active} select={select} />
      <div className="room-product-preview" data-active={active} role="region" aria-roledescription="carousel" aria-label="The Room preview">
        <Playback value={{ paused: interacting || keyboardFocused, reducedMotion }}>
          <div ref={trackRef} className="room-product-scene__phones" tabIndex={0}
            onScroll={trackPosition}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              select(event.key === "ArrowLeft" ? 0 : 1);
            }}
            onPointerDown={() => { setInteracting(true); setKeyboardFocused(false); }}
            onPointerUp={() => setInteracting(false)}
            onPointerCancel={() => setInteracting(false)}
            onPointerLeave={() => setInteracting(false)}
            onFocus={(event) => setKeyboardFocused(event.currentTarget.matches(":focus-visible"))}
            onBlur={() => setKeyboardFocused(false)} aria-live="off">
            {children}
          </div>
        </Playback>
        <p className="sr-only" aria-live="polite">Room preview {active + 1} of 2. Swipe or use the arrow keys to see both views.</p>
      </div>
    </div>
  </>;
}
