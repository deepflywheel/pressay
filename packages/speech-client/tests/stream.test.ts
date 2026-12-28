import { describe, expect, it, vi } from 'vitest';
import type {
  ConnectSpeechClientGrantOptions,
  SpeechStreamHandlers,
} from '@deepflywheel/speech/client';
import { createPcmSpeechStream } from '../src/index.js';

function harness(
  stage?: 'create' | 'encode' | 'finish',
  abortOnError = false,
  terms: string[] = [],
) {
  const calls: unknown[] = [];
  let handlers: SpeechStreamHandlers = {};
  let bytes = 0;
  let ended = false;
  const onEnd = vi.fn();
  const encoder = {
    encode: vi.fn(() => {
      if (stage === 'encode') throw Error('secret');
      return new Uint8Array([1, 2]);
    }),
    finish: vi.fn(() => {
      if (stage === 'finish') throw Error('secret');
      return new Uint8Array([3]);
    }),
    free: vi.fn(),
  };
  const raw = {
    ready: Promise.resolve(),
    supportsAudioProgress: true,
    sendAudio: vi.fn((chunk: Uint8Array, ms?: number) => {
      calls.push([Array.from(chunk), ms]);
      bytes += chunk.length;
      return !ended;
    }),
    finish: vi.fn(async () => {
      calls.push('finish');
      ended = true;
      handlers.onEnd?.({ reason: 'finalized', audioBytes: bytes, durationMs: 0, finalCount: 1 });
      return 'finalized' as const;
    }),
    abort: vi.fn(() => {
      if (ended) return;
      ended = true;
      handlers.onEnd?.({ reason: 'aborted', audioBytes: bytes, durationMs: 0, finalCount: 0 });
    }),
  };
  let result: ReturnType<typeof createPcmSpeechStream>;
  const onError = vi.fn(() => {
    if (abortOnError) result.abort();
  });
  const connect = vi.fn((options: ConnectSpeechClientGrantOptions) => {
    handlers = options.handlers;
    return raw;
  });
  const options = {
    grant: {
      credentialSecret: 'temporary-secret',
      websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
      expiresAt: '2099-01-01T00:00:00.000Z',
    },
    provider: 'soniox' as const,
    model: 'stt-rt-v5',
    sampleRateHz: 16000,
    context: { terms },
    handlers: { onEnd, onError },
  };
  const create = () =>
    (result = createPcmSpeechStream(options, connect, () => {
      if (stage === 'create') throw Error('secret');
      return encoder;
    }));
  return { calls, encoder, raw, onEnd, onError, connect, create };
}

describe('产品侧编码生命周期', () => {
  it('adds the product spelling only when there is room after user terms', () => {
    for (const terms of [
      [],
      ['Custom'],
      ['PRESSAY'],
      Array.from({ length: 200 }, (_, i) => String(i)),
    ]) {
      const before = [...terms];
      const h = harness(undefined, false, terms);
      h.create().abort();
      expect(h.connect.mock.calls[0]?.[0].context?.terms).toEqual(
        before.length === 200 || before.includes('PRESSAY') ? before : [...before, 'Pressay'],
      );
      expect(terms).toEqual(before);
    }
  });

  it('rejects a timeout summary that omits accepted encoded bytes', () => {
    const h = harness();
    const stream = h.create();
    stream.sendAudio(new Uint8Array(640));
    h.connect.mock.calls[0]![0].handlers.onEnd?.({
      reason: 'finish_timeout',
      audioBytes: 1,
      durationMs: 500,
      finalCount: 1,
    });
    expect(h.onEnd).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reason: 'error', errorCode: 'closed' }),
    );
  });
  it('编码结果与累计时长送往包，尾页先于结束且重复 finish 不重排空', async () => {
    const h = harness(),
      stream = h.create();
    await stream.ready;

    expect(stream.sendAudio(new Uint8Array(640))).toBe(true);
    const done = stream.finish(1000);

    expect(stream.finish(1000)).toBe(done);
    expect(stream.sendAudio(new Uint8Array(640))).toBe(false);
    await expect(done).resolves.toBe('finalized');
    expect(h.calls).toEqual([[[1, 2], 20], [[3], 20], 'finish']);
    expect(h.encoder.finish).toHaveBeenCalledOnce();
    expect(h.encoder.free).toHaveBeenCalledOnce();
    expect(h.onEnd).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reason: 'finalized', audioBytes: 640 }),
    );
  });
  it('取消只释放一次，不 drain 或发送尾音频', () => {
    const h = harness(),
      stream = h.create();
    stream.abort();
    stream.abort();

    expect(h.encoder.free).toHaveBeenCalledOnce();
    expect(h.encoder.finish).not.toHaveBeenCalled();
    expect(stream.sendAudio(new Uint8Array(640))).toBe(false);
  });
  it('编码器缺失时不建立供应商连接', () => {
    const h = harness('create');

    expect(h.create).toThrow(expect.objectContaining({ code: 'audio_encoding_failed' }));
    expect(h.connect).not.toHaveBeenCalled();
  });
  it.each(['encode', 'finish'] as const)('%s 失败在同步取消后仍保留根因', async (stage) => {
    const h = harness(stage, true),
      stream = h.create();
    await stream.ready;
    if (stage === 'encode') expect(stream.sendAudio(new Uint8Array(640))).toBe(false);
    else await expect(stream.finish(1000)).resolves.toBe('closed');

    expect(h.onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: 'audio_encoding_failed' }),
    );
    expect(h.onEnd).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reason: 'error', errorCode: 'audio_encoding_failed' }),
    );
    expect(h.encoder.free).toHaveBeenCalledOnce();
    expect(h.raw.finish).not.toHaveBeenCalled();
  });
  it('没有编码输出的写入仍传递输入时间轴，后续输出不丢失', async () => {
    const h = harness();
    h.encoder.encode.mockReturnValueOnce(new Uint8Array());
    const stream = h.create();
    await stream.ready;
    stream.sendAudio(new Uint8Array(640));
    stream.sendAudio(new Uint8Array(640));
    await stream.finish(1000);

    expect(h.calls).toEqual([[[], 20], [[1, 2], 40], [[3], 40], 'finish']);
  });
  it('发送拒绝不会宣称已接受 PCM，结束时清理编码器', async () => {
    const h = harness();
    h.raw.sendAudio.mockReturnValue(false);
    const stream = h.create();

    expect(stream.sendAudio(new Uint8Array(640))).toBe(false);
    await expect(stream.finish(1000)).resolves.toBe('closed');
    expect(h.onEnd).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ audioBytes: 0 }));
    expect(h.encoder.free).toHaveBeenCalledOnce();
  });
});
