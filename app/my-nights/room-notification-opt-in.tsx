"use client";

import { useEffect, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { requestJson } from "../../lib/client-request";
import "./room-notification-opt-in.css";

const url = "/api/customer/notifications/subscription";
type Config = { available: boolean; publicKey: string | null; deviceSubscribed: boolean; roomUpdates: boolean; roomOptInEligible: boolean; deviceRevoked: boolean };
type State = "hidden" | "ready" | "install";
async function workerReady(): Promise<ServiceWorkerRegistration> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([navigator.serviceWorker.ready, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Phone alerts are not ready.")), 10_000);
    })]);
  } finally { clearTimeout(timer); }
}

export default function RoomNotificationOptIn({ attendeeId, eventSlugs }: { attendeeId: string; eventSlugs: string[] }) {
  const [state, setState] = useState<State>("hidden");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const active = useRef(false);
  const choice = useRef(false);
  const selected = useRef<string | null>(null);
  const key = `becore:room-notification-choice:v1:${attendeeId}`;
  const slugKey = JSON.stringify(eventSlugs);
  function remember() {
    choice.current = true;
    try { localStorage.setItem(key, "done"); } catch {}
    setState("hidden");
  }
  function configuration(slug: string, subscription?: PushSubscription | null) {
    const params = new URLSearchParams({ roomOptInEvent: slug, roomOptInAttendeeId: attendeeId });
    if (subscription) params.set("endpoint", subscription.endpoint);
    return requestJson<Config>(`${url}?${params}`, { cache: "no-store" });
  }

  useEffect(() => {
    let cancelled = false;
    let version = 0;
    async function load() {
      if (active.current || choice.current) return;
      const current = ++version;
      setState("hidden");
      selected.current = null;
      // If this browser cannot persist a choice, do not create a recurring nudge.
      try {
        if (localStorage.getItem(key) === "done") return;
        localStorage.setItem(key, "available");
        if (localStorage.getItem(key) !== "available") return;
      } catch { return; }
      const ios = /iPad|iPhone|iPod/u.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
      const installed = window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
      const needsInstall = ios && !installed;
      if (!needsInstall && !("Notification" in window && "serviceWorker" in navigator && "PushManager" in window)) return;
      if (!needsInstall && Notification.permission === "denied") return;
      try {
        const subscription = needsInstall ? null : await (await workerReady()).pushManager.getSubscription();
        for (const slug of JSON.parse(slugKey) as string[]) {
          const config = await configuration(slug, subscription);
          if (cancelled || current !== version || choice.current) return;
          if (!config.available || config.deviceRevoked) return;
          if (subscription && config.deviceSubscribed && config.roomUpdates) { remember(); return; }
          if (config.roomOptInEligible) { selected.current = slug; setState(needsInstall ? "install" : "ready"); return; }
        }
      } catch { /* Optional suggestion must not interrupt ticket access. */ }
    }
    void load();
    const refresh = () => { void load(); };
    const storage = (event: StorageEvent) => {
      if (event.key === key && event.newValue === "done") { choice.current = true; setState("hidden"); }
    };
    window.addEventListener("focus", refresh);
    window.addEventListener("becore-notifications-changed", refresh);
    window.addEventListener("storage", storage);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("becore-notifications-changed", refresh);
      window.removeEventListener("storage", storage);
    };
    // Remount on identity changes; the serialized list keeps entitlement refreshes stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, slugKey]);

  async function enable() {
    const slug = selected.current;
    if (!slug || state !== "ready" || active.current || choice.current) return;
    try { if (localStorage.getItem(key) === "done") { remember(); return; } } catch { return; }
    active.current = true; setBusy(true);
    // Keep the optional decision one-time even after rejection or dismissal.
    choice.current = true;
    try { localStorage.setItem(key, "done"); } catch {}
    try {
      // Web Push permission must be requested from the explicit tap, before network awaits.
      if (Notification.permission !== "granted" && await Notification.requestPermission() !== "granted") return;
      const registration = await workerReady();
      let subscription = await registration.pushManager.getSubscription();
      const config = await configuration(slug, subscription);
      if (!config.available || !config.publicKey || !config.roomOptInEligible || config.deviceRevoked) { setFailed(true); return; }
      if (subscription && config.deviceSubscribed && config.roomUpdates) return;
      if (!subscription) {
        const key = config.publicKey.replaceAll("-", "+").replaceAll("_", "/");
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(atob(key.padEnd(Math.ceil(key.length / 4) * 4, "=")), character => character.charCodeAt(0)) });
      }
      await requestJson(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...subscription.toJSON(), roomUpdates: true, roomOptInEvent: slug, roomOptInAttendeeId: attendeeId }) });
      window.dispatchEvent(new Event("becore-notifications-changed"));
    } catch { setFailed(true); }
    finally { active.current = false; setBusy(false); setState("hidden"); }
  }

  if (state === "hidden") return failed ? <p className="room-notification-opt-in__status" role="status">Room alerts couldn’t be turned on. You can try again in The Room.</p> : null;
  return <aside className="room-notification-opt-in" aria-label="Room notification suggestion">
    <Bell size={20} aria-hidden="true" />
    <div className="room-notification-opt-in__body">
      <strong>The Room is warming up.</strong>
      <p>Catch the plans, the banter and what the Host has in store. Turn on Room notifications so you don’t miss a thing.</p>
      {state === "install" ? <p>On iPhone or iPad, open Share in Safari, add BeCore Tickets to your Home Screen and open it there to enable notifications.</p> : null}
      <div className="room-notification-opt-in__actions">
        {state === "ready" ? <button type="button" aria-label="Stay tuned to The Room — enable Room notifications" disabled={busy} aria-busy={busy} onClick={() => void enable()}>{busy ? "One moment…" : "Stay tuned to The Room"}</button> : null}
        <button type="button" disabled={busy} onClick={remember}>Not now</button>
      </div>
    </div>
  </aside>;
}
