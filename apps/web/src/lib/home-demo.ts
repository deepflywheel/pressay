// The website demonstration can be found in web「Homepage」; this page sets the playback timing.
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

/** Advance only when visible on screen; reduce dynamic effect to null to request complete static results. */
function mountLoop(
  root: HTMLElement,
  duration: number,
  render: (time: number | null) => void,
  pause: () => void,
): () => void {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let elapsed = 0;
  let last: number | null = null;
  let frame = 0;
  let visible = false;
  const sync = () => {
    const running = visible && !document.hidden && !reduced.matches;
    root.dataset.playing = String(running);
    if (running && !frame) frame = requestAnimationFrame(tick);
    if (!running) {
      cancelAnimationFrame(frame);
      frame = 0;
      last = null;
      pause();
    }
  };
  const tick = (now: number) => {
    frame = 0;
    if (last !== null) elapsed = (elapsed + now - last) % duration;
    last = now;
    render(elapsed);
    sync();
  };
  const onMotion = () => {
    elapsed = 0;
    last = null;
    render(reduced.matches ? null : 0);
    sync();
  };
  const observer = new IntersectionObserver(
    ([entry]) => {
      visible = entry!.isIntersecting;
      sync();
    },
    { threshold: 0.15 },
  );
  observer.observe(root);
  document.addEventListener('visibilitychange', sync);
  reduced.addEventListener('change', onMotion);
  onMotion();
  return () => {
    cancelAnimationFrame(frame);
    pause();
    observer.disconnect();
    document.removeEventListener('visibilitychange', sync);
    reduced.removeEventListener('change', onMotion);
  };
}

function writePrefix(node: HTMLElement, characters: string[], count: number): void {
  const next = characters.slice(0, count).join('');
  if (node.textContent !== next) node.textContent = next;
}

/** Oral renderer for speed comparison. */
function voiceRenderer(root: HTMLElement) {
  const output = root.querySelector<HTMLElement>('[data-voice-text]')!;
  const text = Array.from(output.textContent!);
  return (time: number | null, start: number, duration: number) => {
    const progress = time === null ? 1 : clamp((time - start) / duration);
    writePrefix(output, text, Math.floor(progress * text.length));
    root.dataset.enhanced = String(time !== null);
    root.dataset.phase =
      progress >= 1 ? 'complete' : time !== null && time < start ? 'idle' : 'listening';
  };
}

/** When dictating the text, keep the keyboard paused for the same duration of completion, then start over together. */
export function mountSpeedDemo(root: HTMLElement): () => void {
  const typed = root.querySelector<HTMLElement>('[data-type-text]')!;
  const text = Array.from(typed.textContent!);
  const renderVoice = voiceRenderer(root.querySelector<HTMLElement>('[data-voice-demo]')!);
  const keys = [...root.querySelectorAll<HTMLElement>('[data-typing-key]')];
  // Keep the same writing window on both sides, then leave the full message readable.
  const start = 200;
  const voiceMs = 3000;
  const fadeStart = start + voiceMs + 2000;
  const loopMs = fadeStart + 240;
  const interval = voiceMs / text.length;
  const hold = Math.min(120, interval * 0.75);
  let pressed: HTMLElement | undefined;
  const press = (key?: HTMLElement) => {
    if (pressed === key) return;
    pressed?.removeAttribute('data-key-active');
    key?.setAttribute('data-key-active', '');
    pressed = key;
  };
  return mountLoop(
    root,
    loopMs,
    (time) => {
      const progress = Math.min(voiceMs, Math.max(0, (time ?? 0) - start));
      root.toggleAttribute('data-fading', time !== null && time >= fadeStart);
      const count = time === null ? text.length : Math.floor((text.length * progress) / voiceMs);
      writePrefix(typed, text, count);
      renderVoice(time, start, voiceMs);
      const down = count > 0 && count < text.length && progress - count * interval < hold;
      press(
        down
          ? (keys.find((key) => key.dataset.typingKey === text[count - 1]!.toUpperCase()) ??
              keys[((count - 1) * 7) % keys.length])
          : undefined,
      );
    },
    () => press(),
  );
}
