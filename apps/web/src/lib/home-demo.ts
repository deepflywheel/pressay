const clamp = (value: number) => Math.max(0, Math.min(1, value));

/** CSS owns the loop. Vary playback rate without restarting the tracks on hover. */
export function mountAppMarquee(root: HTMLElement): () => void {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const tracks = [...root.querySelectorAll<HTMLElement>('.app-marquee-track')];
  // Fill the trailing edge of wide screens without changing the two-group animation distance.
  const tails = tracks.map((track) => track.appendChild(track.firstElementChild!.cloneNode(true)));
  let visible = false;
  let hovering = false;
  let frame = 0;
  const animations = () => tracks.flatMap((track) => track.getAnimations());
  const sync = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    const playing = visible && !document.hidden && !reduced.matches;
    root.dataset.marqueePlaying = String(playing);
    if (playing) {
      for (const animation of animations()) animation.updatePlaybackRate(hovering ? 0.23 : 1);
    }
  };
  const onPointer = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') return;
    hovering = event.type === 'pointerenter';
    if (root.dataset.marqueePlaying !== 'true') return;
    if (frame) cancelAnimationFrame(frame);
    const target = hovering ? 0.23 : 1;
    const running = animations().map((animation) => ({ animation, from: animation.playbackRate }));
    const start = performance.now();
    const tick = (now: number) => {
      const progress = clamp((now - start) / 500);
      const eased = progress * progress * (3 - 2 * progress);
      for (const { animation, from } of running) {
        animation.updatePlaybackRate(from + (target - from) * eased);
      }
      frame = progress < 1 ? requestAnimationFrame(tick) : 0;
    };
    frame = requestAnimationFrame(tick);
  };
  root.addEventListener('pointerenter', onPointer);
  root.addEventListener('pointerleave', onPointer);
  const observer = new IntersectionObserver(
    ([entry]) => {
      visible = entry!.isIntersecting;
      sync();
    },
    { threshold: 0.15 },
  );
  observer.observe(root);
  document.addEventListener('visibilitychange', sync);
  reduced.addEventListener('change', sync);
  sync();
  return () => {
    if (frame) cancelAnimationFrame(frame);
    root.removeEventListener('pointerenter', onPointer);
    root.removeEventListener('pointerleave', onPointer);
    tails.forEach((tail) => tail.parentNode?.removeChild(tail));
    root.dataset.marqueePlaying = 'false';
    observer.disconnect();
    document.removeEventListener('visibilitychange', sync);
    reduced.removeEventListener('change', sync);
  };
}
