import { describe, expect, it } from 'vitest';
import { VOICE_BAR_MAX, VOICE_BAR_MIN, VOICE_GLOW_MAX, VOICE_PULSE_MAX } from './geometry';
import {
  SILENT_BARS,
  VOICE_BAR_ENVELOPE,
  barHeight,
  centerValue,
  glowScale,
  nextBars,
  pulseScale,
} from './voice-level';

/** The large circle moves with the sound (voice keyboard, similar to Typeless Android): a volume value calculates a vertical bar, the body expands, and a halo appears. */
describe('语音面的音量动效算法', () => {
  it('有声：竖条按中间高两边低的包络取值，抖动落在 [-0.1, 0.3)', () => {
    const quiet = nextBars(SILENT_BARS, 0.5, 40, () => 0.25);
    quiet.forEach((value, index) =>
      expect(value).toBeCloseTo(VOICE_BAR_ENVELOPE[index]! * 0.5 * 1.2),
    );

    expect(nextBars(SILENT_BARS, 0.5, 40, () => 0)[3]).toBeCloseTo(0.6 - 0.1);
    expect(nextBars(SILENT_BARS, 0.5, 40, () => 0.999)[3]).toBeCloseTo(0.6 + 0.2996);
    // Range 0–1: The loudest sound should not exceed the maximum circle.
    expect(Math.max(...nextBars(SILENT_BARS, 1, 40, () => 0.999))).toBe(1);
    expect(Math.min(...nextBars(SILENT_BARS, 0.04, 40, () => 0))).toBe(0);
  });

  it('静音（不高于 0.03）：按经过的块数衰减，每块乘 0.1，停说的下一块就压到几乎为零', () => {
    const loud = [0.2, 0.4, 0.7, 1, 0.7, 0.4, 0.2];
    nextBars(loud, 0.03, 40, () => 0.5).forEach((value, index) =>
      expect(value).toBeCloseTo(loud[index]! * 0.1),
    );
    // iOS updates every 100 milliseconds: After 2.5 updates, the middle one changes from 1 to 0.003, and the halo no longer protrudes.
    expect(nextBars(loud, 0, 100, () => 0.5)[3]).toBeCloseTo(0.1 ** 2.5, 5);
    // The interval is shorter than one block, and it decays at least by one block.
    expect(nextBars(loud, 0, 10, () => 0.5)[3]).toBeCloseTo(0.1);
    expect(nextBars(SILENT_BARS, 0, 40, () => 0.9)).toEqual(SILENT_BARS);
  });

  it('竖条高 4 + 55 × 值，截在 4–54；中间那根驱动本体与光晕放大并各自封顶', () => {
    expect(barHeight(0)).toBe(VOICE_BAR_MIN);
    expect(barHeight(0.5)).toBe(31.5);
    expect(barHeight(1)).toBe(VOICE_BAR_MAX);
    expect(centerValue([0, 0, 0, 0.7, 0, 0, 0])).toBe(0.7);
    expect(pulseScale(0)).toBe(1);
    expect(pulseScale(0.5)).toBeCloseTo(1.2);
    expect(pulseScale(1)).toBe(VOICE_PULSE_MAX);
    expect(glowScale(0)).toBe(1);
    expect(glowScale(0.25)).toBeCloseTo(1.45);
    expect(glowScale(1)).toBe(VOICE_GLOW_MAX);
  });
});
