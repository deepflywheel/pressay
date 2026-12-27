import { SPEECH_FLOW_PROVIDER_SESSION_MAX_MS } from '@pressay/contracts';
import { EventEmitter } from 'node:events';

import type * as SpeechPackage from '@deepflywheel/speech/client-node';
import type { WebContents } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { beginSpeechTrace, freezeSpeechTrace } from '../../../src/main/diagnostics/speech-trace.js';

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  handlers: [] as SpeechPackage.SpeechStreamHandlers[],
  streams: [] as SpeechPackage.SpeechStream[],
  connectFailed: vi.fn(
    async (_provider: string, _code: SpeechPackage.SpeechErrorCode | undefined) => undefined,
  ),
}));

vi.mock('@deepflywheel/speech/client-node', async (importOriginal) => ({
  ...(await importOriginal<typeof SpeechPackage>()),
  connectSpeechStreamWithGrantOnNode: mocks.connect,
}));

vi.mock('../../../src/main/audio/recording-audio.js', () => ({
  createRecordingEncoder: () => ({
    encode: (pcm: Uint8Array) => pcm,
    finish: () => new Uint8Array(),
    free() {},
  }),
}));
vi.mock('../../../src/main/telemetry/activity-events.js', () => ({
  recordSpeechConnectFailed: mocks.connectFailed,
}));

const { SpeechStreamHost } = await import('../../../src/main/voice/speech-stream-host.js');
const { SpeechError } = await import('@deepflywheel/speech/client-node');

const grant: SpeechPackage.SpeechClientGrant = {
  version: 1,
  provider: 'bailian',
  model: 'qwen-audio-3.0-asr-flash-streaming',
  region: 'cn',
  credentialSecret: 'st-temporary-bailian-key',
  websocketUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
  expiresAt: new Date(Date.now() + 120_000).toISOString(),
  maxSessionSeconds: SPEECH_FLOW_PROVIDER_SESSION_MAX_MS / 1_000,
};

class FakeWebContents extends EventEmitter {
  readonly id = 7;
  readonly send = vi.fn();
  destroyed = false;
  isDestroyed(): boolean {
    return this.destroyed;
  }

  destroy(): void {
    this.destroyed = true;
    this.emit('destroyed');
  }
}

const request = (runId: string) => ({ runId, sampleRateHz: 16_000, languageHints: [], terms: [] });

function stream(overrides: Partial<SpeechPackage.SpeechStream> = {}): SpeechPackage.SpeechStream {
  return {
    supportsAudioProgress: true,
    ready: Promise.resolve(),
    sendAudio: vi.fn(() => true),
    finish: vi.fn(async () => 'finalized' as const),
    abort: vi.fn(),
    ...overrides,
  };
}

describe('SpeechStreamHost', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers = [];
    mocks.streams = [];
    mocks.connect.mockImplementation(
      (options: { handlers: SpeechPackage.SpeechStreamHandlers }) => {
        mocks.handlers.push(options.handlers);
        const connected = stream();
        mocks.streams.push(connected);
        return connected;
      },
    );
  });

  it.each([0, 4])('帧偏移 %i 重复或跳跃后即使总字节追平也拒绝回执', async (offset) => {
    const host = new SpeechStreamHost();
    const owner = new FakeWebContents();
    host.stageGrant('gap', grant);
    await host.open(owner as unknown as WebContents, request('gap'));
    const frame = new Uint8Array([1, 2]);
    expect(host.sendAudio(owner.id, 'gap', frame, 0)).toBe(true);
    expect(host.sendAudio(owner.id, 'gap', frame, offset)).toBe(false);
    expect(host.sendAudio(owner.id, 'gap', frame, 2)).toBe(true);
    vi.mocked(mocks.streams[0]!.finish).mockImplementationOnce(async () => {
      mocks.handlers[0]?.onEnd?.({
        reason: 'finalized',
        audioBytes: 4,
        durationMs: 10,
        finalCount: 1,
      });
      return 'finalized';
    });
    await expect(host.finishWithReceipt(owner.id, 'gap', 4000)).resolves.toBe('incomplete');
  });
  it.each(['finalized', 'timeout'] as const)(
    '%s returns counts even when onEnd removes the stream before finish resolves',
    async (result) => {
      const host = new SpeechStreamHost();
      const owner = new FakeWebContents();
      host.stageGrant('seal', grant);
      await host.open(owner as unknown as WebContents, request('seal'));
      host.sendAudio(owner.id, 'seal', new Uint8Array([1, 2]));
      mocks.handlers[0]?.onPartial?.({ text: '临时' });
      vi.mocked(mocks.streams[0]!.finish).mockImplementationOnce(async () => {
        mocks.handlers[0]?.onFinal?.({ text: '稳定' });
        mocks.handlers[0]?.onEnd?.({
          reason: result === 'timeout' ? 'finish_timeout' : 'finalized',
          audioBytes: 2,
          durationMs: 10,
          finalCount: 1,
        });
        return result;
      });
      await expect(host.finishWithReceipt(owner.id, 'seal', 4000)).resolves.toEqual({
        result,
        audioBytes: 2,
        partialCount: 1,
        finalCount: 1,
      });
      await expect(host.finishWithReceipt(owner.id, 'seal', 4000)).resolves.toBe('closed');
    },
  );
  it('实时识别记录就绪、首帧、进度与收尾时刻，不记录识别正文', async () => {
    beginSpeechTrace('stream');
    const host = new SpeechStreamHost();
    const owner = new FakeWebContents();
    host.stageGrant('stream', grant);
    await host.open(owner as unknown as WebContents, request('stream'));
    host.sendAudio(owner.id, 'stream', new Uint8Array([1, 2]));
    mocks.handlers[0]?.onPartial?.({ text: 'private transcript' });
    mocks.handlers[0]?.onAudioProgress?.({ processedAudioMs: 25 });
    await host.finish(owner.id, 'stream', 4000);
    mocks.handlers[0]?.onEnd?.({
      reason: 'finalized',
      audioBytes: 2,
      durationMs: 100,
      finalCount: 1,
    });
    const frozen = freezeSpeechTrace('stream');
    expect(frozen.speechTrace).toMatchObject([
      {
        kind: 'realtime',
        provider: grant.provider,
        readyMs: expect.any(Number),
        firstAudioMs: expect.any(Number),
        firstResponseMs: expect.any(Number),
        lastProgressMs: expect.any(Number),
        processedMs: 25,
        finishMs: expect.any(Number),
        stage: 'done',
      },
    ]);
    expect(JSON.stringify(frozen)).not.toContain('private transcript');
  });

  it('只在 Main Process 消费 grant，并把三家共用事件归一后送回 owning renderer', async () => {
    const host = new SpeechStreamHost();
    const owner = new FakeWebContents();
    host.stageGrant('run-1', grant);
    await host.open(owner as unknown as WebContents, {
      runId: 'run-1',
      sampleRateHz: 16_000,
      languageHints: ['zh', 'en'],
      terms: ['DeepFlywheel'],
    });

    expect(mocks.connect).toHaveBeenCalledWith(
      expect.objectContaining({
        grant,
        sampleRateHz: 16_000,
        languageHints: ['zh', 'en'],
        context: { terms: ['DeepFlywheel'] },
      }),
    );
    mocks.handlers[0]?.onPartial?.({ text: '你好 Pressay' });

    expect(owner.send).toHaveBeenCalledWith('voice:speech-event', {
      runId: 'run-1',
      type: 'partial',
      sequence: 1,
      text: '你好 Pressay',
    });

    host.sendAudio(owner.id, 'run-1', new Uint8Array([1, 2]));
    const connected = mocks.streams[0]!;

    expect(connected.sendAudio).toHaveBeenCalledWith(new Uint8Array([1, 2]), 0.0625);
    await expect(host.finish(owner.id, 'run-1', 4_000)).resolves.toBe('finalized');
  });

  it('grant 单次消费，非 owning renderer 不能发送或结束音频', async () => {
    const host = new SpeechStreamHost();
    const owner = new FakeWebContents();
    host.stageGrant('run-2', grant);
    await host.open(owner as unknown as WebContents, {
      ...request('run-2'),
    });

    await expect(
      host.open(owner as unknown as WebContents, {
        ...request('run-2'),
      }),
    ).rejects.toMatchObject({ code: 'invalid_grant' });

    const connected = mocks.streams[0]!;
    host.sendAudio(99, 'run-2', new Uint8Array([1]));

    expect(connected.sendAudio).not.toHaveBeenCalled();
    await expect(host.finish(99, 'run-2', 4_000)).resolves.toBe('closed');
  });

  it('拒绝已经过期的 grant；替换 grant 会清掉旧 expiry timer', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-08-26T00:00:00.000Z') });
    try {
      const host = new SpeechStreamHost();
      const owner = new FakeWebContents();
      host.stageGrant('expired', { ...grant, expiresAt: new Date(Date.now() - 1).toISOString() });

      await expect(
        host.open(owner as unknown as WebContents, request('expired')),
      ).rejects.toMatchObject({ code: 'invalid_grant' });
      expect(mocks.connect).not.toHaveBeenCalled();

      host.stageGrant('replaced', {
        ...grant,
        expiresAt: new Date(Date.now() + 100).toISOString(),
      });
      host.stageGrant('replaced', {
        ...grant,
        expiresAt: new Date(Date.now() + 1_000).toISOString(),
      });
      await vi.advanceTimersByTimeAsync(101);

      await expect(
        host.open(owner as unknown as WebContents, request('replaced')),
      ).resolves.toEqual({ supportsAudioProgress: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('owner 销毁会中止流并移除所有权，之后的音频与 finish 都是安全空操作', async () => {
    const host = new SpeechStreamHost();
    const owner = new FakeWebContents();
    host.stageGrant('destroyed', grant);
    await host.open(owner as unknown as WebContents, request('destroyed'));
    const connected = mocks.streams[0]!;

    owner.destroy();

    expect(connected.abort).toHaveBeenCalledOnce();
    expect(owner.listenerCount('destroyed')).toBe(0);
    host.sendAudio(owner.id, 'destroyed', new Uint8Array([1, 2]));

    expect(connected.sendAudio).not.toHaveBeenCalled();
    await expect(host.finish(owner.id, 'destroyed', 4_000)).resolves.toBe('closed');
  });

  it('ready reject 会中止并清理；同 run 的新连接会替换旧连接', async () => {
    const host = new SpeechStreamHost();
    const owner = new FakeWebContents();
    const rejected = stream({ ready: Promise.reject(new Error('connect failed')) });
    mocks.connect.mockReturnValueOnce(rejected);
    host.stageGrant('failed', grant);

    await expect(host.open(owner as unknown as WebContents, request('failed'))).rejects.toThrow(
      'connect failed',
    );
    expect(rejected.abort).toHaveBeenCalledOnce();
    expect(owner.listenerCount('destroyed')).toBe(0);
    await expect(host.finish(owner.id, 'failed', 4_000)).resolves.toBe('closed');

    host.stageGrant('replace-active', grant);
    await host.open(owner as unknown as WebContents, request('replace-active'));
    const first = mocks.connect.mock.results.at(-1)?.value as SpeechPackage.SpeechStream;
    host.stageGrant('replace-active', grant);
    await host.open(owner as unknown as WebContents, request('replace-active'));

    expect(first.abort).toHaveBeenCalledOnce();
    expect(owner.listenerCount('destroyed')).toBe(1);
  });

  it('error/end 归一回 owning renderer，end 清理后不再接收音频；销毁后不发送迟到事件', async () => {
    const host = new SpeechStreamHost();
    const owner = new FakeWebContents();
    host.stageGrant('events', grant);
    await host.open(owner as unknown as WebContents, request('events'));
    const connected = mocks.streams[0]!;
    const handlers = mocks.handlers[0]!;

    handlers.onError?.({
      name: 'SpeechError',
      message: 'offline',
      code: 'unavailable',
      retryable: true,
    } as SpeechPackage.SpeechError);

    expect(owner.send).toHaveBeenLastCalledWith('voice:speech-event', {
      runId: 'events',
      type: 'error',
      code: 'unavailable',
      retryable: true,
    });
    handlers.onEnd?.({ reason: 'finalized', durationMs: 20, audioBytes: 8, finalCount: 1 });

    expect(owner.listenerCount('destroyed')).toBe(0);
    host.sendAudio(owner.id, 'events', new Uint8Array([1, 2]));

    expect(connected.sendAudio).not.toHaveBeenCalled();

    owner.destroyed = true;
    const sent = owner.send.mock.calls.length;
    handlers.onPartial?.({ text: 'late' });

    expect(owner.send).toHaveBeenCalledTimes(sent);
  });

  it('abortAll（auth 解绑清场）中止全部在途流并作废全部暂存 grant', async () => {
    const host = new SpeechStreamHost();
    const owner = new FakeWebContents();
    host.stageGrant('run-open', grant);
    await host.open(owner as unknown as WebContents, request('run-open'));
    host.stageGrant('run-staged', grant);

    host.abortAll();

    expect(mocks.streams[0]?.abort).toHaveBeenCalledOnce();
    expect(owner.listenerCount('destroyed')).toBe(0);
    // Channel terminated: Subsequent audio is a safe null operation.
    host.sendAudio(owner.id, 'run-open', new Uint8Array([1, 2]));

    expect(mocks.streams[0]?.sendAudio).not.toHaveBeenCalled();
    // The temporary grant has been invalidated: After re-login, the authorization of the previous account cannot be used to start streaming.
    await expect(
      host.open(owner as unknown as WebContents, request('run-staged')),
    ).rejects.toMatchObject({ code: 'invalid_grant' });
  });
});

describe('实时连接失败上报', () => {
  const end = (
    overrides: Partial<SpeechPackage.SpeechStreamSummary>,
  ): SpeechPackage.SpeechStreamSummary => ({
    reason: 'error',
    durationMs: 10,
    audioBytes: 0,
    finalCount: 0,
    ...overrides,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers = [];
    mocks.streams = [];
    mocks.connect.mockImplementation(
      (options: { handlers: SpeechPackage.SpeechStreamHandlers }) => {
        mocks.handlers.push(options.handlers);
        const connected = stream();
        mocks.streams.push(connected);
        return connected;
      },
    );
  });

  it('实时连接失败：就绪前失败报一条，供应商取自本次 grant', async () => {
    const host = new SpeechStreamHost();
    const owner = new FakeWebContents();
    const timeout = new SpeechError('connect_timeout', '语音供应商连接超时', true);
    mocks.connect.mockImplementationOnce(
      (options: { handlers: SpeechPackage.SpeechStreamHandlers }) => {
        mocks.handlers.push(options.handlers);
        return stream({ ready: Promise.reject(timeout) });
      },
    );
    host.stageGrant('pre-ready', { ...grant, provider: 'soniox' });

    await expect(host.open(owner as unknown as WebContents, request('pre-ready'))).rejects.toBe(
      timeout,
    );
    mocks.handlers[0]?.onEnd?.(end({ errorCode: 'connect_timeout' }));
    // Only one final state: late repetitions of onEnd do not generate a second instance.
    mocks.handlers[0]?.onEnd?.(end({ errorCode: 'connect_timeout' }));

    expect(mocks.connectFailed).toHaveBeenCalledExactlyOnceWith('soniox', 'connect_timeout');
  });

  it.each(['invalid_grant', 'rate_limited', 'unavailable'] as const)(
    '实时连接失败：音频帧已写出、供应商在任何识别或进度消息前以 %s 拒绝，仍是连接失败',
    async (code) => {
      const host = new SpeechStreamHost();
      const owner = new FakeWebContents();
      host.stageGrant('rejected', grant);
      await host.open(owner as unknown as WebContents, request('rejected'));
      host.sendAudio(owner.id, 'rejected', new Uint8Array([1, 2]));
      host.sendAudio(owner.id, 'rejected', new Uint8Array([3, 4]));

      expect(mocks.streams[0]?.sendAudio).toHaveBeenCalledTimes(2);
      const handlers = mocks.handlers[0]!;
      handlers.onError?.(new SpeechError(code, '供应商拒绝', false));
      handlers.onEnd?.(end({ errorCode: code, audioBytes: 4 }));

      // The reason code is mapped from recordSpeechConnectFailed from this structured error code (activity-events.test.ts).
      expect(mocks.connectFailed).toHaveBeenCalledExactlyOnceWith('bailian', code);
      expect(owner.send).toHaveBeenLastCalledWith(
        'voice:speech-event',
        expect.objectContaining({ type: 'end' }),
      );
    },
  );

  it.each([
    [
      'partial',
      (handlers: SpeechPackage.SpeechStreamHandlers) => handlers.onPartial?.({ text: '你' }),
    ],
    [
      'final',
      (handlers: SpeechPackage.SpeechStreamHandlers) => handlers.onFinal?.({ text: '你好' }),
    ],
    [
      'audio_progress',
      (handlers: SpeechPackage.SpeechStreamHandlers) =>
        handlers.onAudioProgress?.({ processedAudioMs: 20 }),
    ],
  ] as const)('收到首条 %s 之后的流错误是断流，不是连接失败', async (_kind, respond) => {
    const host = new SpeechStreamHost();
    const owner = new FakeWebContents();
    host.stageGrant('lost', grant);
    await host.open(owner as unknown as WebContents, request('lost'));
    host.sendAudio(owner.id, 'lost', new Uint8Array([1, 2]));
    const handlers = mocks.handlers[0]!;
    respond(handlers);
    handlers.onError?.(new SpeechError('closed', '语音供应商连接已关闭', true));
    handlers.onEnd?.(end({ reason: 'closed', errorCode: 'closed', audioBytes: 2 }));

    expect(mocks.connectFailed).not.toHaveBeenCalled();
  });

  it.each([
    ['主动中止（取消、换流、清场）', end({ reason: 'aborted' })],
    ['正常收尾', end({ reason: 'finalized' })],
    ['收尾超时', end({ reason: 'finish_timeout' })],
    ['本机编码故障', end({ errorCode: 'audio_encoding_failed' })],
  ])('首条识别或进度消息前的%s不是连接失败', async (_label, summary) => {
    const host = new SpeechStreamHost();
    const owner = new FakeWebContents();
    host.stageGrant('not-connect', grant);
    await host.open(owner as unknown as WebContents, request('not-connect'));
    mocks.handlers[0]?.onEnd?.(summary);

    expect(mocks.connectFailed).not.toHaveBeenCalled();
  });

  it('上报不等待发送：发送挂起时 onEnd 照常把终态交回 renderer 并释放流', async () => {
    mocks.connectFailed.mockImplementationOnce(() => new Promise<undefined>(() => {}));
    const host = new SpeechStreamHost();
    const owner = new FakeWebContents();
    host.stageGrant('pending-send', grant);
    await host.open(owner as unknown as WebContents, request('pending-send'));
    mocks.handlers[0]?.onEnd?.(end({ errorCode: 'unavailable' }));

    expect(mocks.connectFailed).toHaveBeenCalledExactlyOnceWith('bailian', 'unavailable');
    expect(owner.listenerCount('destroyed')).toBe(0);
    host.sendAudio(owner.id, 'pending-send', new Uint8Array([1, 2]));

    expect(mocks.streams[0]?.sendAudio).not.toHaveBeenCalled();
  });
});

it('候选作废撤销尚未消费的 grant，迟到开流不得建连', async () => {
  const host = new SpeechStreamHost();
  const owner = new FakeWebContents();
  host.stageGrant('cancelled-candidate', grant);
  host.abort('cancelled-candidate');

  await expect(
    host.open(owner as unknown as WebContents, request('cancelled-candidate')),
  ).rejects.toMatchObject({ code: 'invalid_grant' });
});
