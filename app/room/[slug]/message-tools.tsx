"use client";

import { ArrowLeft, Copy, Flag, MoreHorizontal, Reply, SmilePlus, Shield, UserRoundX } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { RoomReaction } from "../../room-chat-parts";

type Reaction = { emoji: string; count: number; mine: boolean };

export default function MessageTools({ children, content, name, own, disabled, removed, reactions, onReact, onReply, onReport, onBlock }: {
  children: ReactNode; content: string; name: string; own: boolean; disabled: boolean; removed: boolean; reactions: Reaction[];
  onReact: (emoji: string) => void; onReply: () => void; onReport?: () => void; onBlock?: () => void;
}) {
  const id = useId();
  const anchor = useRef<HTMLDivElement>(null);
  const tray = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gesture = useRef<{ id: number; x: number; y: number; horizontal: boolean } | null>(null);
  const invoker = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const [panel, setPanel] = useState<"actions" | "reactions" | "safety">("actions");
  const [copyStatus, setCopyStatus] = useState("");
  const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closingRef = useRef(false);
  const streamHeight = useRef(0);
  const adjustedScroll = useRef<number | null>(null);

  function cancelHold() { if (hold.current) clearTimeout(hold.current); hold.current = null; }
  useEffect(() => () => { cancelHold(); if (exitTimer.current) clearTimeout(exitTimer.current); }, []);

  const positionTray = useCallback(() => {
    if (!anchor.current || !tray.current || !trigger.current) return;
    const stream = anchor.current.closest<HTMLElement>(".room-stream");
    if (!stream) return;
    streamHeight.current = stream.clientHeight;
    const shelf = { width: tray.current.offsetWidth, height: tray.current.offsetHeight };
    const viewport = window.visualViewport;
    const left = viewport?.offsetLeft ?? 0;
    const top = viewport?.offsetTop ?? 0;
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    // Reserve just one row under this message. Keep the composer and the next
    // message outside the popover even when opening the last item on a phone.
    anchor.current.style.marginBottom = (shelf.height + 10) + "px";
    const bottom = Math.min(stream.getBoundingClientRect().bottom, top + height);
    const overflow = anchor.current.getBoundingClientRect().bottom + shelf.height + 8 - bottom;
    if (overflow > 0) {
      stream.scrollTop += Math.ceil(overflow);
    }
    // A queued scroll from revealing the trigger can arrive after the tray opens.
    // Only a change from this positioned view should dismiss it.
    adjustedScroll.current = stream.scrollTop;
    const dots = trigger.current.getBoundingClientRect();
    const bubble = anchor.current.getBoundingClientRect();
    const x = tray.current.dataset.panel === "reactions"
      ? (own ? bubble.right - shelf.width : bubble.left)
      : (own ? dots.left : dots.right - shelf.width);
    tray.current.style.left = Math.max(left + 8, Math.min(x, left + width - shelf.width - 8)) + "px";
    tray.current.style.top = Math.max(top + 8, Math.min(bubble.bottom + 5, bottom - shelf.height - 3)) + "px";
  }, [own]);

  const close = useCallback((restore = false, after?: () => void, immediate = false) => {
    if (closingRef.current) return;
    cancelHold();
    closingRef.current = true;
    setClosing(true);
    const finish = () => {
      tray.current?.hidePopover(); setOpen(false); setClosing(false); closingRef.current = false;
      if (restore || after) (invoker.current ?? trigger.current)?.focus({ preventScroll: true });
      after?.();
    };
    if (immediate || window.matchMedia("(prefers-reduced-motion: reduce)").matches) finish();
    else exitTimer.current = setTimeout(finish, 140);
  }, []);

  function openActions(reactionsOnly = false, button = trigger.current) {
    cancelHold();
    if (removed || !tray.current || open || closingRef.current) return;
    invoker.current = button;
    setPanel(reactionsOnly ? "reactions" : "actions"); setCopyStatus(""); setOpen(true);
  }

  useLayoutEffect(() => {
    const menu = tray.current;
    if (!menu || !open) return;
    if (!menu.matches(":popover-open")) menu.showPopover();
    positionTray();
    menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    const resize = new ResizeObserver(() => {
      const resized = stream && stream.clientHeight !== streamHeight.current;
      positionTray();
      if (resized) adjustedScroll.current = stream.scrollTop;
    });
    resize.observe(menu);
    const stream = anchor.current?.closest<HTMLElement>(".room-stream");
    if (stream) resize.observe(stream);
    const target = anchor.current;
    return () => {
      resize.disconnect();
      target?.style.removeProperty("margin-bottom");
      adjustedScroll.current = null;
    };
  }, [open, panel, positionTray]);

  useEffect(() => {
    if (!open) return;
    function outside(event: globalThis.PointerEvent) {
      if (!tray.current?.contains(event.target as Node) && !invoker.current?.contains(event.target as Node)) close();
    }
    function key(event: KeyboardEvent) {
      if (event.key === "Escape") { event.preventDefault(); close(true); }
      if (event.key === "Tab") {
        // Hide before the browser computes its next tab stop.
        close(false, undefined, true);
        trigger.current?.focus({ preventScroll: true });
      }
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) && tray.current?.contains(document.activeElement)) {
        event.preventDefault();
        const buttons = Array.from(tray.current.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (current + (event.key === "ArrowLeft" ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next]?.focus({ preventScroll: true });
      }
    }
    const hide = (event: Event) => {
      if (event.target instanceof HTMLElement && event.target.matches(".room-stream")) {
        // WebKit clamps scrollTop when the reply preview or keyboard retracts.
        if (event.target.clientHeight !== streamHeight.current) {
          positionTray();
          return;
        }
        if (event.target.scrollTop !== adjustedScroll.current) { close(); return; }
        adjustedScroll.current = null;
        return;
      }
      close();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.visualViewport?.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.visualViewport?.removeEventListener("resize", hide);
    };
  }, [open, close, positionTray]);

  async function copy() {
    try { await navigator.clipboard.writeText(content); close(true); }
    catch { setCopyStatus("Copy is unavailable. Select the message text instead."); }
  }

  const resetGesture = useCallback(function resetGesture() {
    cancelHold();
    window.removeEventListener("blur", resetGesture);
    window.removeEventListener("pointerdown", resetGesture, true);
    gesture.current = null;
    anchor.current?.style.removeProperty("--reply-drag");
    anchor.current?.removeAttribute("data-swipe");
  }, []);

  useEffect(() => {
    if (disabled || removed) resetGesture();
    return resetGesture;
  }, [disabled, removed, resetGesture]);

  function startHold(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType === "mouse" || removed || open) return;
    if (!event.isPrimary) { resetGesture(); return; }
    if (event.clientX < 24 || event.clientX > window.innerWidth - 24) return;
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, horizontal: false };
    window.addEventListener("blur", resetGesture);
    window.addEventListener("pointerdown", resetGesture, true);
    const node = event.currentTarget;
    if (node.hasPointerCapture(event.pointerId) || event.isTrusted) node.setPointerCapture(event.pointerId);
    hold.current = setTimeout(() => {
      resetGesture();
      openActions(!disabled);
    }, 450);
  }

  function trackSwipe(event: PointerEvent<HTMLDivElement>) {
    const start = gesture.current;
    if (!start || event.pointerId !== start.id || !anchor.current) return;
    const dx = (event.clientX - start.x) * (own ? -1 : 1);
    const dy = Math.abs(event.clientY - start.y);
    if (!start.horizontal && Math.hypot(dx, dy) < 9) return;
    cancelHold();
    if (disabled || removed || dx < 0 || dy > 28 || (!start.horizontal && dx < dy * 1.6)) {
      resetGesture();
      return;
    }
    start.horizontal = true;
    anchor.current.dataset.swipe = dx >= 52 ? "ready" : "moving";
    anchor.current.style.setProperty("--reply-drag", (own ? -1 : 1) * Math.min(dx, 60) + "px");
  }

  function finishSwipe(event: PointerEvent<HTMLDivElement>) {
    const start = gesture.current;
    if (!start || event.pointerId !== start.id) return;
    const reply = start.horizontal && (event.clientX - start.x) * (own ? -1 : 1) >= 52 &&
      Math.abs(event.clientY - start.y) <= 28 && !disabled && !removed;
    resetGesture();
    if (reply) onReply();
  }

  return <div ref={anchor} className={`chat-message-anchor${open ? " is-active" : ""}`}>
    <Reply className="reply-cue" size={18} aria-hidden="true" />
    <div className="room-bubble" onPointerDown={startHold} onPointerUp={finishSwipe}
      onPointerCancel={resetGesture} onLostPointerCapture={resetGesture} onPointerMove={trackSwipe}
      onContextMenu={(event) => { if (!removed) { event.preventDefault(); resetGesture(); openActions(); } }}
      onDoubleClick={() => openActions(!disabled)}>{children}</div>
    {!removed && reactions.length > 0 && <div className="chat-tapbacks" aria-label="Message reactions">{reactions.map((reaction) => <button key={reaction.emoji} type="button" aria-label={`${reaction.emoji}, ${reaction.count} reactions`} aria-pressed={reaction.mine} disabled={disabled} onClick={() => onReact(reaction.emoji)}><RoomReaction emoji={reaction.emoji} count={reaction.count} /></button>)}</div>}
    {!removed && <>
      <div className="room-quick-actions">
        <button type="button" title="React" aria-label={`React to ${own ? "your" : name + "'s"} message`} disabled={disabled} onClick={(event) => open ? close(true) : openActions(true, event.currentTarget)}><SmilePlus size={17} aria-hidden="true" /></button>
        <button type="button" title="Reply" aria-label={`Reply to ${own ? "yourself" : name}`} disabled={disabled} onClick={onReply}><Reply size={17} aria-hidden="true" /></button>
      </div>
      <button ref={trigger} type="button" className="room-message-menu" aria-label={`Actions for ${own ? "your" : name + "'s"} message`} aria-expanded={open} aria-controls={id} onClick={() => open ? close(true) : openActions()}><MoreHorizontal aria-hidden="true" size={18} /></button>
      <div ref={tray} id={id} popover="manual" role="toolbar" aria-label={`Actions for ${own ? "your" : name + "'s"} message`} className="chat-action-tray" data-panel={panel} data-phase={closing ? "closing" : "open"}>
        {panel === "reactions" ? <div className="chat-action-reactions" role="group" aria-label="Choose a reaction">{["🔥", "❤️", "😂", "👏", "👀"].map((emoji) => <button key={emoji} type="button" aria-label={`React ${emoji}`} aria-pressed={reactions.some((reaction) => reaction.emoji === emoji && reaction.mine)} disabled={disabled || closing} onClick={() => { onReact(emoji); close(true); }}><span>{emoji}</span></button>)}</div>
        : <div className="chat-action-links">{panel === "safety" ? <>
          <button type="button" aria-label="Back to message actions" onClick={() => setPanel("actions")}><ArrowLeft aria-hidden="true" size={14} /></button>
          {onReport && <button type="button" onClick={() => close(false, onReport)}><Flag aria-hidden="true" size={14} />Report</button>}
          {onBlock && <button type="button" onClick={() => close(false, onBlock)}><UserRoundX aria-hidden="true" size={14} />Block</button>}
        </> : <>
          <button type="button" aria-label="Choose a reaction" title="React" disabled={disabled || closing} className="room-touch-fallback" onClick={() => setPanel("reactions")}><SmilePlus aria-hidden="true" size={18} /></button>
          <button type="button" aria-label="Reply" title="Reply" disabled={disabled} onClick={() => { close(); onReply(); }}><Reply aria-hidden="true" size={17} /></button>
          <button type="button" onClick={() => void copy()}><Copy aria-hidden="true" size={14} />Copy</button>
          {(onReport || onBlock) && <button type="button" aria-label="More message actions" title="Report or block" onClick={() => setPanel("safety")}><Shield aria-hidden="true" size={16} /></button>}
        </>}</div>}
        {copyStatus && <p className="chat-action-feedback" role="status">{copyStatus}</p>}
      </div>
    </>}
  </div>;
}
