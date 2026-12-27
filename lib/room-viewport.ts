/** Room height is independent of the public shell's viewport CSS variable. */
export function mountRoomViewport(onViewport: (height: number, top: number) => void): () => void {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};
  let frame = 0;
  const update = () => {
    if (document.hidden || viewport.scale !== 1 || !Number.isFinite(viewport.height) || viewport.height <= 0) return;
    // Safari can pan after resizing the keyboard, without another height change.
    const top = viewport.offsetTop ?? 0;
    if (Number.isFinite(top)) onViewport(viewport.height, Math.max(0, top));
  };
  const resume = () => {
    window.cancelAnimationFrame(frame);
    frame = 0;
    if (document.hidden) return;
    update();
    // iOS may restore the viewport after delivering its foreground event.
    frame = window.requestAnimationFrame(() => { frame = 0; update(); });
  };
  update();
  viewport.addEventListener("resize", update);
  viewport.addEventListener("scroll", update);
  window.addEventListener("pageshow", resume);
  document.addEventListener("visibilitychange", resume);
  return () => {
    window.cancelAnimationFrame(frame);
    viewport.removeEventListener("resize", update);
    viewport.removeEventListener("scroll", update);
    window.removeEventListener("pageshow", resume);
    document.removeEventListener("visibilitychange", resume);
  };
}
