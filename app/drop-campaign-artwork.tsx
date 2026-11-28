"use client";

import Image from "next/image";
import { useEffect, useRef } from "react";

export default function DropCampaignArtwork() {
  const rail = useRef<HTMLDivElement>(null);
  const nudged = useRef(false);

  useEffect(() => {
    const strip = rail.current;
    const mobileMotion = matchMedia("(max-width: 640px) and (prefers-reduced-motion: no-preference)");
    if (!strip || !mobileMotion.matches || nudged.current) return;
    let cue: Animation | undefined;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.intersectionRatio < 0.55 || document.hidden) return;
      observer.disconnect();
      if (strip.scrollLeft !== 0 || strip.scrollWidth <= strip.clientWidth) return;
      nudged.current = true;
      cue = strip.firstElementChild?.animate(
        [{ transform: "translateX(0)" }, { transform: "translateX(-22px)", offset: 0.45 }, { transform: "translateX(0)" }],
        { duration: 620, easing: "ease-in-out" },
      );
    }, { threshold: 0.55 });

    const events = ["pointerdown", "wheel", "keydown", "focusin", "scroll"] as const;
    const cancel = () => {
      nudged.current = true;
      observer.disconnect();
      cue?.cancel();
    };
    for (const event of events) strip.addEventListener(event, cancel, { passive: true, once: true });
    mobileMotion.addEventListener("change", cancel, { once: true });
    observer.observe(strip);

    return () => {
      observer.disconnect();
      cue?.cancel();
      for (const event of events) strip.removeEventListener(event, cancel);
      mobileMotion.removeEventListener("change", cancel);
    };
  }, []);

  return <div className="drop-campaign">
    <div ref={rail} className="drop-campaign__strip" role="region" aria-label="Campaign artwork" tabIndex={0}>
      <div className="drop-campaign__panels">
        {[1, 2, 3].map((panel) => <Image key={panel} src={`/campaigns/find-the-z-${panel}.webp`}
          width={800} height={1000} loading="eager" unoptimized draggable={false}
          alt={panel === 1 ? "Club House Inc and The Yorke Way: It’s timeeee to find the Z in December. A yellow trail connects three illustrated panels." : ""} />)}
      </div>
    </div>
  </div>;
}
