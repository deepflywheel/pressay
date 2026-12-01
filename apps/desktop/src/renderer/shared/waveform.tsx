import { useEffect, useMemo, useRef, type ReactNode } from 'react';

import { VoicePulse } from './voice-pulse.js';

/**
 * Waveform.
 *
 * The overall sound intensity triggers fluctuations near the middle, spreading to both sides; random disturbances are used only in the form triggered by the sound and at its tail.
 * No autonomous loops added; the refresh rate only affects smoothness based on elapsed time.
 *
 * Animation does not use React state: re-rendering an entire row of nodes at 60fps is a complete waste of resources.
 * Here, in the effect, rAF is used to directly modify the DOM style.
 */
const WAVEFORM_BARS = 10;
const BAR_MIN_HEIGHT = 2;
const BAR_MAX_HEIGHT = 18;
const REDUCED_UPDATE_MS = 200;

export function Waveform({
  level,
  activity = level,
  capturing = true,
  bars: barCount = WAVEFORM_BARS,
  fluid = false,
  testId = 'capsule-waveform',
}: {
  level: number;
  activity?: number;
  capturing?: boolean;
  /** Number of lines; default is 10 (transcription capsule). The layout in command mode fills the available width with more lines. */
  bars?: number;
  /** Fill the remaining width of the parent container, evenly distribute the items between the bars; default fixed content slots (transcription capsules). */
  fluid?: boolean;
  testId?: string;
}): ReactNode {
  const containerRef = useRef<HTMLDivElement>(null);
  const levelRef = useRef(level);
  const activityRef = useRef(activity);
  const capturingRef = useRef(capturing);

  useEffect(() => {
    levelRef.current = level;
    activityRef.current = activity;
    capturingRef.current = capturing;
  }, [level, activity, capturing]);

  const bars = useMemo(() => Array.from({ length: barCount }, (_, index) => index), [barCount]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const center = (barCount - 1) / 2;
    const elements = [...container.children] as HTMLElement[];
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const pulses = new VoicePulse(barCount);
    let wasReduced = motion?.matches ?? false;
    let lastUpdate = -Infinity;
    let frame = 0;

    const tick = (): void => {
      const now = performance.now();
      const reduced = motion?.matches ?? false;
      if (reduced !== wasReduced) {
        pulses.reset();
        wasReduced = reduced;
      }
      if (reduced && now - lastUpdate < REDUCED_UPDATE_MS) {
        frame = requestAnimationFrame(tick);
        return;
      }
      lastUpdate = now;
      const input = Number.isFinite(levelRef.current)
        ? Math.min(1, Math.max(0, levelRef.current))
        : 0;
      if (!capturingRef.current) pulses.reset();
      const values = reduced
        ? elements.map((_, index) => {
            const distance = center === 0 ? 0 : Math.abs(index - center) / center;
            return capturingRef.current && activityRef.current > 0.07
              ? (0.3 + 0.7 * Math.pow(input, 0.7)) * (1 - distance * 0.56)
              : 0;
          })
        : pulses.sample(
            capturingRef.current ? input : 0,
            now,
            capturingRef.current ? activityRef.current : 0,
          );
      const span = BAR_MAX_HEIGHT - BAR_MIN_HEIGHT;
      elements.forEach((element, index) => {
        element.style.height = `${Math.round(BAR_MIN_HEIGHT + span * (values[index] ?? 0))}px`;
        element.style.opacity = capturingRef.current ? '1' : '0.5';
      });
      frame = requestAnimationFrame(tick);
    };
    tick();

    return () => cancelAnimationFrame(frame);
  }, [barCount]);

  return (
    <div
      ref={containerRef}
      data-testid={testId}
      className={
        fluid
          ? 'flex h-6 min-w-0 flex-1 items-center justify-between'
          : 'flex h-6 shrink-0 items-center justify-center'
      }
      // The width of the content slot is a design commitment: the width of the capsule is fixed, and the waveform cannot expand on its own.
      style={
        fluid ? undefined : { width: 'var(--size-wave-slot)', gap: 'var(--size-desktop-wave-gap)' }
      }
    >
      {bars.map((index) => (
        <span
          key={index}
          className="block rounded-full"
          style={{
            width: 'var(--size-desktop-wave-bar)',
            height: BAR_MIN_HEIGHT,
            background: 'var(--cmp-wave)',
          }}
        />
      ))}
    </div>
  );
}
