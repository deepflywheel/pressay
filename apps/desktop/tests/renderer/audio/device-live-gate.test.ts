import { describe, expect, it } from 'vitest';

import { DeviceLiveGate } from '../../../src/renderer/audio/device-live-gate.js';

const RATE = 16_000;
const ms = (value: number): number => (RATE * value) / 1_000;
const zeros = (duration: number): Float32Array => new Float32Array(ms(duration));
const level = (duration: number, amplitude: number): Float32Array => {
  // A stable signal with alternating positive and negative values, where the peak value represents the amplitude.
  const out = new Float32Array(ms(duration));
  for (let index = 0; index < out.length; index += 1)
    out[index] = index % 2 ? -amplitude : amplitude;
  return out;
};
/** Launch sound that decays exponentially at a rate of 10 ms times the factor exponent. */
const decay = (duration: number, start: number, factor: number): Float32Array => {
  const out = new Float32Array(ms(duration));
  for (let index = 0; index < out.length; index += 1) {
    out[index] = (index % 2 ? -1 : 1) * start * factor ** (index / ms(10));
  }
  return out;
};

/** Quantum blockwise feeding with 128 samples per joblet, collecting and releasing samples for evaluation. */
function feed(gate: DeviceLiveGate, ...parts: Float32Array[]) {
  const joined = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  const released: number[] = [];
  const decisions = [];
  for (let start = 0; start < joined.length; start += 128) {
    const output = gate.push(joined.subarray(start, start + 128), RATE);
    for (const block of output.release) released.push(...block);
    if (output.decision) decisions.push(output.decision);
  }
  return { released, decisions };
}

describe('DeviceLiveGate', () => {
  it('内置麦克风冷启动：丢弃渲染零、衰减爆音与 -100 dBFS 以下的尾巴，从真实信号起放行', () => {
    const gate = new DeviceLiveGate();
    // Measured shape: Rendering zero, followed by a burst of noise that decays from 3e-3 every 10 ms to approximately 0.3 times, with the tail dropping to the order of 1e-8. Realistic background noise starts after 200 ms.
    const { released, decisions } = feed(
      gate,
      zeros(40),
      decay(110, 3e-3, 0.3),
      level(50, 5e-9),
      level(300, 1e-2),
    );

    expect(decisions).toEqual([{ reason: 'startup_mute', liveOffsetMs: 200, trimmedMs: 200 }]);
    expect(Math.abs(released[0]!)).toBeCloseTo(1e-2);
    expect(released.length).toBe(ms(300));
  });

  it('爆音之后满启动静音窗：真实信号出现 10 ms 即确认，不再等 50 ms', () => {
    const gate = new DeviceLiveGate();
    // The cold start shape lasts for 200 ms, but the real signal only provides 20 ms: Slow confirmation cannot be determined at this time, while fast confirmation has already been determined.
    const { released, decisions } = feed(
      gate,
      zeros(40),
      decay(110, 3e-3, 0.3),
      level(50, 5e-9),
      level(20, 1e-2),
    );

    expect(decisions).toEqual([{ reason: 'startup_mute', liveOffsetMs: 200, trimmedMs: 200 }]);
    expect(released.length).toBeGreaterThan(0);
  });

  it('渲染零之后的首个非静音段不适用快速确认：仍按衰减识别爆音', () => {
    const gate = new DeviceLiveGate();
    // At the beginning, there are 90 milliseconds of rendering time during which no sound is heard. However, there were no sudden loud noises beforehand. Any sudden loud noises must be identified by slowing down the rendering process.
    const { decisions } = feed(gate, zeros(90), decay(60, 3e-3, 0.3), zeros(100), level(100, 1e-2));

    expect(decisions).toEqual([{ reason: 'startup_mute', liveOffsetMs: 250, trimmedMs: 250 }]);
  });

  it('爆音峰值在第二个窗口：仍按衰减识别，不误判为真实开麦', () => {
    const gate = new DeviceLiveGate();
    const rising = new Float32Array(ms(10)).fill(1e-3);
    const { decisions } = feed(
      gate,
      zeros(80),
      rising,
      decay(60, 2e-3, 0.25),
      zeros(100),
      level(100, 1e-2),
    );

    expect(decisions).toEqual([{ reason: 'startup_mute', liveOffsetMs: 250, trimmedMs: 250 }]);
  });

  it('爆音开头带 20 ms 平台：50 ms 时已衰减，仍判为设备启动样本（开发版实测形状）', () => {
    const gate = new DeviceLiveGate();
    const plateau = level(20, 2e-2);
    const { decisions } = feed(
      gate,
      zeros(30),
      plateau,
      decay(110, 1e-2, 0.4),
      level(60, 5e-9),
      level(200, 2e-2),
    );

    expect(decisions).toEqual([{ reason: 'startup_mute', liveOffsetMs: 220, trimmedMs: 220 }]);
  });

  it('设备一开就有持续信号：只裁开头渲染零', () => {
    const gate = new DeviceLiveGate();
    const { released, decisions } = feed(gate, zeros(40), level(200, 0.01));

    expect(decisions).toEqual([{ reason: 'immediate', liveOffsetMs: 40, trimmedMs: 40 }]);
    expect(released.length).toBe(ms(200));
  });

  it('开口即说：首个持续段从流开头确认，一个样本都不裁', () => {
    const gate = new DeviceLiveGate();
    const { released, decisions } = feed(gate, level(80, 0.3), zeros(80), level(200, 0.3));

    expect(decisions).toEqual([{ reason: 'immediate', liveOffsetMs: 0, trimmedMs: 0 }]);
    expect(released.length).toBe(ms(360));
  });

  it('待裁区域含明显电平：按真实声音整段保留', () => {
    const gate = new DeviceLiveGate();
    // Loud and rapidly decaying transients (such as applause) will not be recognized as an open microphone, but should also not be cut out as device noise.
    const { released, decisions } = feed(gate, decay(60, 0.5, 0.05), zeros(80), level(200, 0.05));

    expect(decisions).toEqual([{ reason: 'real_signal', liveOffsetMs: 0, trimmedMs: 0 }]);
    expect(released.length).toBe(ms(340));
  });

  it('持续静音：满判定上限整段保留', () => {
    const gate = new DeviceLiveGate();
    const { released, decisions } = feed(gate, zeros(700));

    expect(decisions).toEqual([{ reason: 'timeout', liveOffsetMs: 0, trimmedMs: 0 }]);
    expect(released.length).toBe(ms(700));
  });

  it('判定前停止：暂存样本全部放行，不丢任何采音', () => {
    const gate = new DeviceLiveGate();
    const { released } = feed(gate, zeros(40), decay(30, 3e-3, 0.3));

    expect(released).toEqual([]);
    const flushed = gate.flush();

    expect(flushed.decision).toEqual({ reason: 'stopped', liveOffsetMs: 0, trimmedMs: 0 });
    expect(flushed.release.reduce((sum, block) => sum + block.length, 0)).toBe(ms(70));
    expect(gate.flush()).toEqual({ release: [] });
  });

  it('判定后原样放行后续量子', () => {
    const gate = new DeviceLiveGate();
    feed(gate, level(120, 0.1));
    const next = new Float32Array(128).fill(0.4);

    expect(gate.push(next, RATE)).toEqual({ release: [next] });
  });
});
