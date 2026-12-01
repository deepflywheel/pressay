import { describe, expect, it } from 'vitest';

import { AudioPrebuffer } from './audio-prebuffer';

describe('AudioPrebuffer', () => {
  it('按拾音顺序完整刷新所有联网前音频', () => {
    const buffer = new AudioPrebuffer(8);
    buffer.append(Uint8Array.from([1, 2]).buffer);
    buffer.append(Uint8Array.from([3, 4, 5]).buffer);
    const sent: number[][] = [];

    buffer.flush((chunk) => sent.push([...new Uint8Array(chunk)]));

    expect(sent).toEqual([
      [1, 2],
      [3, 4, 5],
    ]);
    expect(buffer.size).toBe(0);
  });

  it('超过有界容量时明确失败而不静默丢帧', () => {
    const buffer = new AudioPrebuffer(3);
    buffer.append(Uint8Array.from([1, 2]).buffer);

    expect(() => buffer.append(Uint8Array.from([3, 4]).buffer)).toThrow('pre_ready_audio_overflow');
    expect(buffer.size).toBe(2);
  });
});
