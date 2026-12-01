import { describe, expect, it } from 'vitest';

import { makeTimeline } from '../../scripts/dictation-flow-timeline.mjs';

describe('口述回放时间轴', () => {
  const finals = [
    { text: '第一句。', startMs: 0, endMs: 2_000 },
    { text: '第二句。', startMs: 2_800, endMs: 5_000 },
  ];

  it('等待说话时长，停止按键先于 ASR 尾段与文本通道 stop', () => {
    expect(makeTimeline(finals, 1)).toEqual([
      { type: 'transcript_final', atMs: 2_300, text: '第一句。', startMs: 0, endMs: 2_000 },
      { type: 'user_stop', atMs: 5_000 },
      { type: 'transcript_final', atMs: 5_300, text: '第二句。', startMs: 2_800, endMs: 5_000 },
      { type: 'stop', atMs: 5_300 },
    ]);
  });

  it('语速同时改变音频时间戳与发送时间，ASR 延迟保持独立', () => {
    const events = makeTimeline(finals, 2);

    expect(events[0]).toMatchObject({ atMs: 1_300, startMs: 0, endMs: 1_000 });
    expect(events[2]).toMatchObject({ atMs: 2_800, startMs: 1_400, endMs: 2_500 });
  });

  it('说完等待后停止，不能人为留住最后一批来强制调用大模型', () => {
    const events = makeTimeline(finals, 1, { stopHoldMs: 3_000 });

    expect(events.map((event) => [event.type, event.atMs])).toEqual([
      ['transcript_final', 2_300],
      ['transcript_final', 5_300],
      ['user_stop', 8_000],
      ['stop', 8_300],
    ]);
  });

  it('录制回放保留供应商的突发到达节奏，stop 不得先于最后一个 final', () => {
    const events = makeTimeline(
      finals.map((final) => ({ ...final, arriveMs: 7_000 })),
      1,
    );

    expect(events.map((event) => [event.type, event.atMs])).toEqual([
      ['user_stop', 5_000],
      ['transcript_final', 7_000],
      ['transcript_final', 7_000],
      ['stop', 7_000],
    ]);
  });

  it('拒绝空样例、错误倍速与倒序时间，避免静默压缩口述', () => {
    expect(() => makeTimeline([], 1)).toThrow();
    expect(() => makeTimeline(finals, 0)).toThrow();
    expect(() => makeTimeline([...finals].reverse(), 1)).toThrow();
  });
});
