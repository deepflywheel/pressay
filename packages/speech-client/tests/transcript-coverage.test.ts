import { describe, expect, it } from 'vitest';
import { TranscriptCoverage } from '../src/transcript-coverage.js';

function feed(c: TranscriptCoverage, frames: number, kind: 'silent' | 'constant' | 'varying') {
  for (let i = 0; i < frames; i++) {
    const values = new Int16Array(320);
    const level = kind === 'silent' ? 0 : kind === 'varying' && i % 2 ? 3000 : 500;
    for (let j = 0; j < values.length; j++) values[j] = j % 2 ? level : -level;
    const frame = new Uint8Array(values.buffer);
    c.audio(frame.subarray(0, 202));
    c.audio(frame.subarray(202));
  }
}

describe('口述尾部覆盖', () => {
  it.each(['silent', 'constant', 'varying'] as const)(
    '最后稳定词后五秒 %s，仅持续变化的有声段触发恢复',
    (kind) => {
      const c = new TranscriptCoverage(200);
      feed(c, 150, 'varying');
      c.transcript(true, 'Mac', 3200);
      feed(c, 250, kind);
      expect(c.unsafe(false)).toBe(kind === 'varying');
      c.transcript(true, '。', 8200);
      expect(c.unsafe(false)).toBe(kind === 'varying');
      c.transcript(true, 'mini', 8200);
      expect(c.unsafe(false)).toBe(false);
    },
  );
  it('先收到长临时句再稳定前半句，补齐尾句后才解除风险', () => {
    const c = new TranscriptCoverage(200);
    c.transcript(false, 'Mac mini 的时候', 6000);
    c.transcript(true, 'Mac', 3000);
    expect(c.unsafe(false)).toBe(true);
    expect(c.unsafe(true)).toBe(true);
    c.transcript(true, ' mini 的时候', 5900);
    expect(c.unsafe(false)).toBe(false);
  });
  it('分段截止允许带齐临时尾部，但拒绝空尾缺口和超过协议上限的尾部', () => {
    const c = new TranscriptCoverage(200);
    feed(c, 100, 'silent');
    c.transcript(true, 'Mac', 700);
    expect(c.unsafe(true)).toBe(true);
    c.transcript(false, 'mini', 2200);
    expect(c.unsafe(true, 'mini')).toBe(false);
    expect(c.unsafe(true, '字'.repeat(20001))).toBe(true);
    expect(c.unsafe(false)).toBe(true);
  });
});
