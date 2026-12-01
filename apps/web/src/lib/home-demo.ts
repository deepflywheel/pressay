// The website demonstration can be found in web「Homepage」; this page sets the playback timing.
const clamp = (value: number) => Math.max(0, Math.min(1, value));

/** The icon stream is uniformly displaced by CSS. Here, it is only managed for visibility: it pauses when the viewport is left, the page is hidden, or the animation effects are weakened. */
export function mountAppMarquee(root: HTMLElement): () => void {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let visible = false;
  const sync = () => {
    root.dataset.marqueePlaying = String(visible && !document.hidden && !reduced.matches);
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
  reduced.addEventListener('change', sync);
  sync();
  return () => {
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
  // 4 second round: Each side completes the text word by word within a 3 second window, based on the length of their respective texts.
  const start = 200;
  const voiceMs = 3000;
  const loopMs = 4000;
  const interval = 300;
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
      const pressIndex = time === null ? text.length : Math.floor(progress / interval);
      const count = time === null ? text.length : Math.floor((text.length * progress) / voiceMs);
      writePrefix(typed, text, count);
      renderVoice(time, start, voiceMs);
      // Key presses are independent of text length: indicated every 600ms, hold for 300ms before releasing to avoid continuous flickering.
      const down =
        time !== null &&
        time < start + voiceMs &&
        pressIndex > 0 &&
        count > 0 &&
        pressIndex % 2 === 1;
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
