import { expect, it } from 'vitest';
import { VoicePulse } from '../../../src/renderer/shared/voice-pulse.js';
const random = () => {
  let seed = 17;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
};
it('静音不生成起伏；声音等待后从中央展开，停止后最终归点', () => {
  const pulse = new VoicePulse(10, () => 0.2);

  expect(pulse.sample(0, 0)).toEqual(Array(10).fill(0));
  pulse.sample(0.8, 50, 0.6);

  expect(pulse.sample(0.8, 100, 0.6).every((v) => v === 0)).toBe(true);
  const early = pulse.sample(0.8, 150, 0.6);

  expect(early[4]).toBeGreaterThan(0);
  expect(early[0]).toBe(0);
  expect(pulse.sample(0.8, 250, 0.6).every((v) => v > 0)).toBe(true);
  for (let t = 300; t <= 6000; t += 50) pulse.sample(0, t, 0);

  expect(pulse.sample(0, 6050, 0)).toEqual(Array(10).fill(0));
});
it('持续说话十秒仍有连续饱满律动，不周期性坍缩为圆点', () => {
  const pulse = new VoicePulse(10, random());
  let small = 0,
    total = 0;
  const contours = new Set<string>();
  for (let t = 0; t <= 10000; t += 1000 / 60) {
    const values = pulse.sample(0.8, t, 0.4);
    expect(values.every((v) => v >= 0 && v <= 19 / 16)).toBe(true);
    if (t > 1000) {
      total++;
      if (Math.max(...values) < 0.35) small++;
      contours.add(values.join(','));
    }
  }

  expect(small / total).toBeLessThan(0.05);
  expect(contours.size).toBeGreaterThan(40);
});
it('相同输入在 60Hz 与 120Hz 形态相同，重置后无迟到扩散', () => {
  const run = (hz: number) => {
    const pulse = new VoicePulse(10, random());
    pulse.sample(0.8, 0, 0.4);
    for (let i = 1; i <= hz * 3; i++) pulse.sample(0.8, (i * 1000) / hz, 0.4);
    const values = pulse.sample(0.8, 3000, 0.4);
    pulse.reset();
    expect(pulse.sample(0, 3001, 0)).toEqual(Array(10).fill(0));
    return values;
  };

  expect(run(60)).toEqual(run(120));
});
it('弱驱动不会因过渡增强误触发，随机峰值没有长期左右偏置', () => {
  const pulse = new VoicePulse(10, random());
  for (let t = 0; t < 1000; t += 50) expect(pulse.sample(0.5, t, 0.02)).toEqual(Array(10).fill(0));
  let left = 0,
    right = 0;
  for (let t = 1000; t < 61000; t += 50) {
    const values = pulse.sample(0.8, t, 0.5);
    left += values.slice(0, 5).reduce((a, b) => a + b, 0);
    right += values.slice(5).reduce((a, b) => a + b, 0);
  }

  expect(left / right).toBeGreaterThan(0.8);
  expect(left / right).toBeLessThan(1.2);
});
