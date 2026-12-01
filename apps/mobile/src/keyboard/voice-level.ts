import {
  VOICE_BAR_GAIN,
  VOICE_BAR_MAX,
  VOICE_BAR_MIN,
  VOICE_BARS,
  VOICE_GLOW_GAIN,
  VOICE_GLOW_MAX,
  VOICE_PULSE_GAIN,
  VOICE_PULSE_MAX,
} from './geometry';

/**
 * The large circle responds to sound as described in voice keyboard, matching Typeless on Android. Native code on each platform sends one volume level,
 * Vertical bars, body magnification, and halos are all calculated here, with the same copy at both ends.
 */

/** The vertical bar is updated once per block of native volume (about 40 milliseconds); the interface draws the latest vertical bar in one frame every 100 milliseconds (the same as Typeless's block-based update). */
export const VOICE_LEVEL_BLOCK_MS = 40;
export const VOICE_LEVEL_FRAME_MS = 100;
/** Envelope with a high middle and low sides, one vertical line with a weight. */
export const VOICE_BAR_ENVELOPE: readonly number[] = [0.2, 0.4, 0.7, 1, 0.7, 0.4, 0.2];
export const VOICE_SILENCE_LEVEL = 0.03;
export const VOICE_SILENCE_DECAY = 0.1;
export const VOICE_LEVEL_GAIN = 1.2;
/** Jitter is uniformly taken within [-0.1, 0.3): The vertical bars do not move simultaneously during speech. */
export const VOICE_JITTER_FLOOR = -0.1;
export const VOICE_JITTER_CEIL = 0.3;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export const SILENT_BARS: readonly number[] = Array(VOICE_BARS).fill(0);

/**
 * Vertical bar received after a block of volume (0–1): Active channels are valued based on the envelope with some jitter; Muted channels decrease in level according to the number of blocks past them, with each block multiplied by 0.1.
 * The next block is almost zero, with no trailing flickering.
 */
export function nextBars(
  previous: readonly number[],
  level: number,
  elapsedMs: number = VOICE_LEVEL_BLOCK_MS,
  random: () => number = Math.random,
): number[] {
  if (level > VOICE_SILENCE_LEVEL) {
    return VOICE_BAR_ENVELOPE.map((weight) =>
      clamp(
        weight * level * VOICE_LEVEL_GAIN +
          VOICE_JITTER_FLOOR +
          random() * (VOICE_JITTER_CEIL - VOICE_JITTER_FLOOR),
        0,
        1,
      ),
    );
  }
  const decay = VOICE_SILENCE_DECAY ** Math.max(1, elapsedMs / VOICE_LEVEL_BLOCK_MS);
  return previous.map((value) => value * decay);
}

/** Vertical bar height (dp). */
export function barHeight(value: number): number {
  return clamp(VOICE_BAR_MIN + value * VOICE_BAR_GAIN, VOICE_BAR_MIN, VOICE_BAR_MAX);
}

/** Value of the middle one: drives the large circle ontology and halo. */
export function centerValue(bars: readonly number[]): number {
  return bars[Math.floor(bars.length / 2)] ?? 0;
}

export function pulseScale(center: number): number {
  return Math.min(VOICE_PULSE_MAX, 1 + VOICE_PULSE_GAIN * center);
}

export function glowScale(center: number): number {
  return Math.min(VOICE_GLOW_MAX, 1 + VOICE_GLOW_GAIN * center);
}
