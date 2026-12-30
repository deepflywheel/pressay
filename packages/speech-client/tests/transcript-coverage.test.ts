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

describe('Speech coverage before selecting a winner', () => {
  function signal(c: TranscriptCoverage, n: number, kind: 'weak' | 'tone' | 'speech') {
    for (let i = 0; i < n; i++) {
      const level = (kind === 'weak' ? 100 : 1500) * (i % 3 ? 1 : 0.2);
      const a = Int16Array.from({ length: 320 }, (_, j) =>
        Math.round(level * Math.sin((2 * Math.PI * (kind === 'tone' ? 8 : 3 + (i % 5)) * j) / 320)),
      );
      c.audio(new Uint8Array(a.buffer));
    }
  }
  it.each(['weak', 'speech'] as const)(
    'detects an uncovered second of %s after the last stable word',
    (kind) => {
      const c = new TranscriptCoverage(200);
      signal(c, 350, 'speech');
      signal(c, 50, kind);
      c.transcript(true, 'first', 7200);
      expect(c.unsafe(false)).toBe(true);
      c.transcript(true, 'last', 8200);
      expect(c.unsafe(false)).toBe(false);
    },
  );
  it('does not restart recognition for a modulated steady tone after a complete sentence', () => {
    const c = new TranscriptCoverage(200);
    signal(c, 150, 'speech');
    signal(c, 250, 'tone');
    c.transcript(true, 'done', 3200);
    expect(c.unsafe(false)).toBe(false);
  });
  it('does not let a shorter final with matching times clear an unfinished word', () => {
    const c = new TranscriptCoverage(200);
    c.transcript(false, '先去开会再回家', 2000);
    c.transcript(true, '先去开会', 2000);
    expect(c.unsafe(false)).toBe(true);
    c.transcript(true, '再回家', 2400);
    expect(c.unsafe(false)).toBe(false);
  });
});

describe('Coverage across a whole utterance', () => {
  it.each(['start', 'middle', 'missing-time', 'continuous'] as const)(
    'checks %s even when the last provider event is final',
    (kind) => {
      const c = new TranscriptCoverage(200);
      feed(c, 400, 'varying');
      if (kind === 'middle') c.transcript(true, 'opening', 2000, 200);
      if (kind === 'missing-time') c.transcript(true, 'only', 0, 0);
      else c.transcript(true, 'closing', 8200, kind === 'continuous' ? 200 : 6000);
      expect(c.unsafe(false)).toBe(kind !== 'continuous');
    },
  );
  it('does not classify a long quiet pause between final segments as omitted speech', () => {
    const c = new TranscriptCoverage(200);
    feed(c, 100, 'varying');
    feed(c, 200, 'silent');
    feed(c, 100, 'varying');
    c.transcript(true, 'first', 2200, 200);
    c.transcript(true, 'second', 8200, 6200);
    expect(c.unsafe(false)).toBe(false);
  });
});

describe('Local evidence inside a timestamp gap', () => {
  it.each(['start', 'middle', 'tail'])('ignores an isolated click at the %s', (position) => {
    const c = new TranscriptCoverage(200);
    if (position === 'start') {
      feed(c, 34, 'silent');
    } else {
      feed(c, 34, 'varying');
      c.transcript(true, 'one', 880, 200);
    }
    feed(c, 15, 'silent');
    const click = new Int16Array(320);
    click[100] = 5000;
    c.audio(new Uint8Array(click.buffer));
    feed(c, 50, 'silent');
    if (position !== 'tail') {
      feed(c, 50, 'varying');
      c.transcript(true, 'two', 3200, 2200);
    }
    expect(c.rejectionReason(false)).toBeNull();
    expect(c.gapEvidence).toBeUndefined();
  });

  it('rechecks a gap after late timestamped finals and reports only durations', () => {
    const c = new TranscriptCoverage(200);
    feed(c, 200, 'varying');
    c.transcript(true, 'one', 1200, 200);
    c.transcript(true, 'three', 4200, 3200);
    expect(c.rejectionReason(false)).toBe('internal_gap');
    expect(c.gapEvidence).toEqual({ gapMs: 2000, activeMs: 200 });
    c.transcript(true, 'two', 3200, 1200);
    expect(c.rejectionReason(false)).toBeNull();
    expect(c.gapEvidence).toBeUndefined();
  });

  it('keeps weak tail evidence even with an isolated click after speech', () => {
    const c = new TranscriptCoverage(200);
    feed(c, 85, 'varying');
    feed(c, 14, 'silent');
    const click = new Int16Array(320);
    click[100] = 5000;
    c.audio(new Uint8Array(click.buffer));
    c.transcript(true, 'one', 1200, 200);
    expect(c.rejectionReason(false)).toBe('voiced_tail');
  });

  it('allows a punctuation revision with an adjusted preview timestamp', () => {
    const c = new TranscriptCoverage(200);
    c.transcript(false, 'Good morning!', 2000);
    c.transcript(true, 'Good morning.', 1500);
    expect(c.rejectionReason(false)).toBeNull();
  });
});

describe('Provider omission evidence', () => {
  it('keeps a skipped negation until its timed final arrives', () => {
    const c = new TranscriptCoverage(200);
    c.transcript(true, 'please', 1100, 200);
    c.transcript(false, 'do not', 1340, 1100);
    c.transcript(true, 'send', 2000, 1340);
    expect(c.rejectionReason(false)).toBe('internal_gap');
    c.transcript(true, 'do not', 1340, 1100);
    expect(c.rejectionReason(false)).toBeNull();
  });

  it('keeps a single edge cluster diagnostic even in a long session', () => {
    const c = new TranscriptCoverage(200);
    feed(c, 1500, 'varying');
    c.transcript(true, 'first', 30200, 200);
    feed(c, 20, 'varying');
    feed(c, 40, 'silent');
    feed(c, 50, 'varying');
    c.transcript(true, 'second', 32400, 31400);
    expect(c.rejectionReason(false)).toBeNull();
    expect(c.comparison).toMatchObject({ previousGap: true, gapStartMs: 30000, gapEndMs: 31200 });
  });
});

it('does not count microphone lead-in as transcribed speech for a truncated prefix', () => {
  const c = new TranscriptCoverage(200);
  feed(c, 25, 'silent');
  feed(c, 60, 'varying');
  c.transcript(true, 'first', 1300, 700);
  expect(c.rejectionReason(false)).toBe('voiced_tail');
  c.transcript(true, 'last', 1900, 1300);
  expect(c.rejectionReason(false)).toBeNull();
});

it('ignores only the exact timed replay and keeps an existing pending preview', () => {
  const c = new TranscriptCoverage(200);
  c.transcript(true, '不要发', 1200, 200);
  c.transcript(false, '不要发', 1200, 200);
  expect(c.rejectionReason(false)).toBeNull();
  c.transcript(false, '不要发', 2200, 1200);
  expect(c.rejectionReason(false)).toBe('pending_preview');
  c.transcript(false, '不要发', 1200, 200);
  expect(c.rejectionReason(false)).toBe('pending_preview');
});
it.each([
  ['去不去', '去'],
  ['不要发', '要发'],
  ['他没来', '他来。'],
  ['转账5000', '转账500'],
  ['下午三点半', '下午三点'],
  ['发给张三和李四', '发给张三'],
  ['开会啊', '开会'],
])('does not silently accept a shorter final for %s', (preview, final) => {
  const c = new TranscriptCoverage(200);
  c.transcript(false, preview, 1200, 200);
  c.transcript(true, final, 1200, 200);
  expect(c.rejectionReason(false)).toBe('pending_preview');
  expect(c.previewEvidence).toEqual({ previewDeltaMs: 0, previewShortened: true });
});
