import { expect, it } from 'vitest';
import { vocalStrength, VoiceEnvelope } from '../../../src/renderer/audio/voice-meter.js';
it.each([16000, 44100, 48000])('不同采样率映射相同人声范围：%iHz', (rate) => {
  const data = new Uint8Array(1024).fill(128);

  expect(vocalStrength(data, rate, 2048)).toBeCloseTo(128 / 255);
  data.fill(0);
  data[Math.round((3000 * 2048) / rate)] = 255;

  expect(vocalStrength(data, rate, 2048)).toBe(0);
});
it('噪声底收敛，开口增强，连续语音维持驱动，停止归零', () => {
  const envelope = new VoiceEnvelope(() => 0.5);
  for (let t = 0; t < 3000; t += 16.667) envelope.sample(0.008, t);

  expect(envelope.sample(0.008, 3000).activity).toBe(0);
  let value = envelope.sample(0.4, 3050);
  for (let t = 3100; t < 13000; t += 16.667) value = envelope.sample(0.4, t);

  expect(value.activity).toBeGreaterThan(0.2);
  expect(value.level).toBeGreaterThan(0.6);
  for (let t = 13000; t < 16000; t += 16.667) value = envelope.sample(0, t);

  expect(value).toEqual({ level: 0, activity: 0 });
});
it('弱声与强声可区分，非有限输入不污染状态', () => {
  const sample = (input: number) => {
    const e = new VoiceEnvelope(() => 0.5);
    let out = e.sample(0, 0);
    for (let t = 50; t <= 500; t += 50) out = e.sample(input, t);
    return out;
  };

  expect(sample(0.5).level).toBeGreaterThan(sample(0.08).level);
  expect(sample(NaN)).toEqual({ level: 0, activity: 0 });
});
