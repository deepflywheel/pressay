import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  instance: null as {
    url: URL | string;
    options: { headers?: Record<string, string> } | undefined;
    emit(event: string, payload?: unknown): void;
    readyState: number;
    send: ReturnType<typeof vi.fn>;
  } | null,
}));

vi.mock('ws', () => {
  class MockWebSocket {
    static OPEN = 1;
    static CONNECTING = 0;
    readyState = 0;
    send = vi.fn();
    url: URL;
    options: { headers?: Record<string, string> } | undefined;
    private handlers = new Map<string, Array<(payload?: unknown) => void>>();

    constructor(url: URL, options?: { headers?: Record<string, string> }) {
      this.url = url;
      this.options = options;
      state.instance = this;
    }

    on(event: string, handler: (payload?: unknown) => void): this {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
      return this;
    }

    close(): void {
      this.readyState = 3;
    }

    terminate(): void {
      this.readyState = 3;
    }

    emit(event: string, payload?: unknown): void {
      if (event === 'open') this.readyState = 1;
      for (const handler of this.handlers.get(event) ?? []) handler(payload);
    }
  }
  return { default: MockWebSocket };
});

import { connectSpeechStreamWithGrant } from '../src/client.js';
import { getSpeechFromEnv } from '../src/env.js';
import { InternalSpeechStream } from '../src/stream.js';
import type { ProviderSession } from '../src/providers/protocol.js';
import type {
  SpeechFinalEvent,
  SpeechPartialEvent,
  SpeechStreamHandlers,
  SpeechStreamSummary,
} from '../src/contract.js';

class MockBrowserWebSocket {
  static readonly OPEN = 1;
  static readonly CONNECTING = 0;
  readyState = 0;
  send = vi.fn();
  options = undefined;
  private readonly handlers = new Map<string, Array<(event?: unknown) => void>>();

  constructor(
    readonly url: string,
    readonly protocols?: readonly string[],
  ) {
    state.instance = this;
  }

  addEventListener(event: string, handler: (event?: unknown) => void): void {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), handler]);
  }

  close(): void {
    this.readyState = 3;
  }

  emit(event: string, payload?: unknown): void {
    if (event === 'open') this.readyState = 1;
    const value = event === 'message' ? { data: payload } : payload;
    for (const handler of this.handlers.get(event) ?? []) handler(value);
  }
}

const SAMPLE_PRODUCT_ENV = {
  DF_SPEECH_PROVIDER: 'soniox',
  DF_SPEECH_TRANSPORT: 'product-relay',
  DF_SPEECH_MODEL: 'stt-rt-v5',
  DF_SPEECH_LANGUAGE_HINTS_STRICT: 'true',
  DF_SPEECH_ENABLE_ENDPOINT_DETECTION: 'false',
  DF_SPEECH_PROVIDER_API_KEY: 'sample-product-provider-api-key',
};

/** The client only provides the current identification policy; the provider and model are bound by a self-described grant. */
const CLIENT_RECOGNITION = {
  languageHintsStrict: false,
  enableEndpointDetection: true,
} as const;

const GRANT = {
  version: 1 as const,
  provider: 'soniox' as const,
  model: 'stt-rt-v4',
  region: 'us' as const,
  credentialSecret: 'temporary-provider-secret',
  websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
  expiresAt: '2099-07-25T12:00:00.000Z',
  maxSessionSeconds: 7_200,
};

function sonioxMessage(payload: unknown): Buffer {
  return Buffer.from(JSON.stringify(payload));
}

function openSampleStream(handlers: SpeechStreamHandlers = {}) {
  return getSpeechFromEnv({ env: SAMPLE_PRODUCT_ENV }).openStream({
    sampleRateHz: 16_000,
    languageHints: ['zh', 'en'],
    handlers,
  });
}

describe('Speech 共享流（Soniox / product-relay）', () => {
  beforeEach(() => {
    state.instance = null;
    vi.clearAllMocks();
  });

  it('只交付本流有效的单调处理进度，空 token 与终态同包也不漏报', async () => {
    const events: string[] = [];
    const stream = openSampleStream({
      onAudioProgress: ({ processedAudioMs }) => events.push(`progress:${processedAudioMs}`),
      onFinal: () => events.push('final'),
      onEnd: () => events.push('end'),
    });
    expect(stream.supportsAudioProgress).toBe(true);
    state.instance?.emit('open');
    await stream.ready;
    stream.sendAudio(new Uint8Array(100), 100); // The compressed bytes are independent of the cumulative input duration.
    for (const value of [40, 40, 20, -1, '60', null, 101]) {
      state.instance?.emit('message', sonioxMessage({ tokens: [], total_audio_proc_ms: value }));
    }
    expect(events).toEqual(['progress:40']);
    const finished = stream.finish(1_000);
    state.instance?.emit(
      'message',
      sonioxMessage({
        tokens: [{ text: '尾句', is_final: true }],
        total_audio_proc_ms: 100,
        finished: true,
      }),
    );
    expect(await finished).toBe('finalized');
    state.instance?.emit('message', sonioxMessage({ total_audio_proc_ms: 90 }));
    expect(events).toEqual(['progress:40', 'final', 'progress:100', 'end']);
    const next = openSampleStream({
      onAudioProgress: ({ processedAudioMs }) => events.push(`next:${processedAudioMs}`),
    });
    state.instance?.emit('open');
    await next.ready;
    next.sendAudio(new Uint8Array(40), 20);
    state.instance?.emit('message', sonioxMessage({ total_audio_proc_ms: 20 }));
    expect(events.at(-1)).toBe('next:20');
    next.abort();
  });

  it('初始化消息来自部署配置：模型、严格语言候选与 endpoint detection', async () => {
    const stream = openSampleStream();
    state.instance?.emit('open');
    await stream.ready;
    const init = JSON.parse((state.instance?.send.mock.calls[0]?.[0] as string) ?? '{}');
    expect(init).toMatchObject({
      model: 'stt-rt-v5',
      language_hints: ['zh', 'en'],
      language_hints_strict: true,
      enable_endpoint_detection: false,
      audio_format: 'auto',
    });
    // Secrets are sent with the connection; the api_key in the connection message has been rejected by Soniox since 2027-01-15.
    expect(state.instance?.options?.headers).toEqual({
      authorization: 'Bearer sample-product-provider-api-key',
    });
    expect(init).not.toHaveProperty('api_key');
    stream.abort();
  });

  it('final 是增量片段，partial 是未稳定尾部；先 final 后 finalized', async () => {
    const partials: SpeechPartialEvent[] = [];
    const finals: SpeechFinalEvent[] = [];
    const order: string[] = [];
    const stream = openSampleStream({
      onPartial: (event) => {
        partials.push(event);
        order.push('partial');
      },
      onFinal: (event) => {
        finals.push(event);
        order.push('final');
      },
    });
    state.instance?.emit('open');
    await stream.ready;

    state.instance?.emit(
      'message',
      sonioxMessage({
        tokens: [
          { text: '你好', is_final: true, language: 'zh', start_ms: 0, end_ms: 300 },
          { text: '世', is_final: false, start_ms: 300, end_ms: 400 },
        ],
      }),
    );
    state.instance?.emit(
      'message',
      sonioxMessage({
        tokens: [
          { text: '世界', is_final: true, language: 'zh', start_ms: 300, end_ms: 600 },
          { text: ' <FIN> ', is_final: true },
        ],
      }),
    );
    expect(finals.map((event) => event.text)).toEqual(['你好', '世界']);
    expect(finals[1]).toMatchObject({ language: 'zh', startMs: 300, endMs: 600 });
    expect(partials).toEqual([{ text: '世', startMs: 300, endMs: 400 }]);
    expect(order).toEqual(['final', 'partial', 'final']);

    const finish = stream.finish(1_000);
    await expect(finish).resolves.toBe('finalized');
  });

  it('finish 屏障：发送 finalize，等待 <fin>，重复完成信号只收敛一次', async () => {
    const summaries: SpeechStreamSummary[] = [];
    const stream = openSampleStream({ onEnd: (summary) => summaries.push(summary) });
    state.instance?.emit('open');
    await stream.ready;
    expect(stream.sendAudio(Buffer.from([1, 2, 3, 4]))).toBe(true);

    const finish = stream.finish(1_000);
    expect(state.instance?.send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'finalize' }));
    state.instance?.emit('message', sonioxMessage({ tokens: [], finished: true }));
    state.instance?.emit('message', sonioxMessage({ tokens: [], finished: true }));
    await expect(finish).resolves.toBe('finalized');
    expect(stream.finish(1_000)).toBe(finish);
    expect(summaries).toEqual([
      expect.objectContaining({
        reason: 'finalized',
        audioBytes: 4,
        finalCount: 0,
      }),
    ]);
  });

  it('finalized 后拒绝迟到文本，finish 请求后的在途音频帧静默丢弃', async () => {
    const finals: SpeechFinalEvent[] = [];
    const summaries: SpeechStreamSummary[] = [];
    const stream = openSampleStream({
      onFinal: (event) => finals.push(event),
      onEnd: (summary) => summaries.push(summary),
    });
    state.instance?.emit('open');
    await stream.ready;
    const finish = stream.finish(1_000);
    const sendCallsBeforeLateFrame = state.instance?.send.mock.calls.length;
    expect(stream.sendAudio(Buffer.from([1]))).toBe(false);
    expect(state.instance?.send.mock.calls.length).toBe(sendCallsBeforeLateFrame);
    state.instance?.emit(
      'message',
      sonioxMessage({
        tokens: [{ text: '尾', is_final: true, start_ms: 0, end_ms: 100 }],
        finished: true,
      }),
    );
    await finish;
    state.instance?.emit(
      'message',
      sonioxMessage({
        tokens: [{ text: '迟到', is_final: true, start_ms: 100, end_ms: 200 }],
      }),
    );
    expect(finals.map((event) => event.text)).toEqual(['尾']);
    expect(summaries).toEqual([expect.objectContaining({ reason: 'finalized', audioBytes: 0 })]);
  });

  it('等时间戳或缺时间戳的 final token 不被去重丢字', async () => {
    const finals: SpeechFinalEvent[] = [];
    const stream = openSampleStream({ onFinal: (event) => finals.push(event) });
    state.instance?.emit('open');
    await stream.ready;
    state.instance?.emit(
      'message',
      sonioxMessage({
        tokens: [{ text: '你好', is_final: true, start_ms: 0, end_ms: 300 }],
      }),
    );
    state.instance?.emit(
      'message',
      sonioxMessage({
        tokens: [
          { text: '。', is_final: true, start_ms: 300, end_ms: 300 },
          { text: '再见', is_final: true },
        ],
      }),
    );
    expect(finals.map((event) => event.text)).toEqual(['你好', '。再见']);
    stream.abort();
  });

  it('就绪前音频进入有界队列并在就绪后按序发送；溢出以 queue_overflow 终止流', async () => {
    const summaries: SpeechStreamSummary[] = [];
    const stream = getSpeechFromEnv({ env: SAMPLE_PRODUCT_ENV }).openStream({
      sampleRateHz: 16_000,
      handlers: { onEnd: (summary) => summaries.push(summary) },
      maxPendingFrames: 1,
    });
    stream.sendAudio(Buffer.from([1]));
    expect(() => stream.sendAudio(Buffer.from([2]))).not.toThrow();
    await expect(stream.ready).rejects.toMatchObject({ code: 'queue_overflow' });
    expect(summaries).toEqual([
      expect.objectContaining({ reason: 'error', errorCode: 'queue_overflow' }),
    ]);
  });

  it('就绪后队列溢出通过 onError 交付并终止流，不抛回调用方', async () => {
    const errors: unknown[] = [];
    const stream = getSpeechFromEnv({ env: SAMPLE_PRODUCT_ENV }).openStream({
      sampleRateHz: 16_000,
      handlers: { onError: (error) => errors.push(error) },
      maxPendingFrames: 1,
    });
    state.instance?.emit('open');
    await stream.ready;
    // Simulate that the socket is no longer writable (closed), and the frames are queued until overflow.
    if (state.instance) state.instance.readyState = 2;
    stream.sendAudio(Buffer.from([1]));
    expect(() => stream.sendAudio(Buffer.from([2]))).not.toThrow();
    expect(errors).toEqual([expect.objectContaining({ code: 'queue_overflow', retryable: true })]);
  });

  it('供应商错误映射为 provider-neutral 类别并终止流', async () => {
    const errors: unknown[] = [];
    const summaries: SpeechStreamSummary[] = [];
    const stream = openSampleStream({
      onError: (error) => errors.push(error),
      onEnd: (summary) => summaries.push(summary),
    });
    state.instance?.emit('open');
    await stream.ready;
    state.instance?.emit('message', sonioxMessage({ error_code: 401, error_message: 'denied' }));
    expect(errors).toEqual([expect.objectContaining({ code: 'invalid_grant', retryable: false })]);
    expect(summaries).toEqual([
      expect.objectContaining({ reason: 'error', errorCode: 'invalid_grant' }),
    ]);
  });

  it('就绪后意外断开立即交付错误与 closed 终态，finish 返回 closed', async () => {
    const errors: unknown[] = [];
    const summaries: SpeechStreamSummary[] = [];
    const stream = openSampleStream({
      onError: (error) => errors.push(error),
      onEnd: (summary) => summaries.push(summary),
    });
    state.instance?.emit('open');
    await stream.ready;
    const finish = stream.finish(1_000);
    state.instance?.emit('close');
    await expect(finish).resolves.toBe('closed');
    expect(errors).toEqual([expect.objectContaining({ code: 'closed', retryable: true })]);
    expect(summaries).toEqual([expect.objectContaining({ reason: 'closed', errorCode: 'closed' })]);
  });

  it('finish 超时中止流且不伪造 final', async () => {
    vi.useFakeTimers();
    const summaries: SpeechStreamSummary[] = [];
    const stream = openSampleStream({ onEnd: (summary) => summaries.push(summary) });
    state.instance?.emit('open');
    await stream.ready;
    const finish = stream.finish(100);
    await vi.advanceTimersByTimeAsync(100);
    await expect(finish).resolves.toBe('timeout');
    expect(summaries).toEqual([expect.objectContaining({ reason: 'finish_timeout' })]);
    vi.useRealTimers();
  });

  it('连接超过有界预算时 ready 拒绝 connect_timeout', async () => {
    vi.useFakeTimers();
    const stream = getSpeechFromEnv({ env: SAMPLE_PRODUCT_ENV }).openStream({
      sampleRateHz: 16_000,
      handlers: {},
      connectTimeoutMs: 100,
    });
    const rejection = expect(stream.ready).rejects.toMatchObject({
      code: 'connect_timeout',
      retryable: true,
    });
    await vi.advanceTimersByTimeAsync(100);
    await rejection;
    vi.useRealTimers();
  });
});

describe('Speech 共享流（百炼 / product-relay）', () => {
  beforeEach(() => {
    state.instance = null;
    vi.clearAllMocks();
  });

  const CN_ENV = {
    DF_SPEECH_PROVIDER: 'bailian',
    DF_SPEECH_TRANSPORT: 'product-relay',
    DF_SPEECH_MODEL: 'qwen-audio-3.0-asr-flash-streaming',
    DF_SPEECH_PROVIDER_API_KEY: 'bailian-provider-api-key',
  };

  it('封装初始化、增量 final、finish 序列与完成信号', async () => {
    const finals: SpeechFinalEvent[] = [];
    const partials: SpeechPartialEvent[] = [];
    const stream = getSpeechFromEnv({ env: CN_ENV }).openStream({
      sampleRateHz: 16_000,
      languageHints: ['zh'],
      context: { terms: ['DeepFlywheel', '魔法葫芦', 'DeepFlywheel'] },
      handlers: {
        onFinal: (event) => finals.push(event),
        onPartial: (event) => partials.push(event),
      },
    });
    state.instance?.emit('open');
    expect(new URL(String(state.instance?.url)).pathname).toBe('/api-ws/v1/inference');
    expect(state.instance?.options?.headers?.['authorization']).toBe(
      'Bearer bailian-provider-api-key',
    );
    const runTask = JSON.parse(state.instance?.send.mock.calls[0]?.[0] as string);
    expect(runTask).toMatchObject({
      header: { action: 'run-task', streaming: 'duplex' },
      payload: {
        model: 'qwen-audio-3.0-asr-flash-streaming',
        parameters: {
          format: 'opus',
          sample_rate: 16_000,
          vocabulary: { DeepFlywheel: 4, 魔法葫芦: 4 },
        },
      },
    });
    state.instance?.emit('message', sonioxMessage({ header: { event: 'task-started' } }));
    await stream.ready;

    stream.sendAudio(Buffer.from([1, 2]));
    expect(state.instance?.send).toHaveBeenLastCalledWith(Buffer.from([1, 2]));

    state.instance?.emit(
      'message',
      sonioxMessage({
        header: { event: 'result-generated' },
        payload: { output: { sentence: { text: '进行中', sentence_end: false } } },
      }),
    );
    const finish = stream.finish(1_000);
    const finishTask = JSON.parse(state.instance?.send.mock.calls.at(-1)?.[0] as string);
    expect(finishTask.header).toMatchObject({ action: 'finish-task', streaming: 'duplex' });
    state.instance?.emit(
      'message',
      sonioxMessage({
        header: { event: 'result-generated' },
        payload: {
          output: {
            sentence: {
              text: '进行中',
              sentence_end: true,
              begin_time: 0,
              end_time: 500,
            },
          },
        },
      }),
    );
    state.instance?.emit('message', sonioxMessage({ header: { event: 'task-finished' } }));
    await expect(finish).resolves.toBe('finalized');
    expect(partials).toEqual([{ text: '进行中' }]);
    expect(finals).toEqual([{ text: '进行中', startMs: 0, endMs: 500 }]);
  });
});

describe('direct-grant 客户端入口', () => {
  beforeEach(() => {
    state.instance = null;
    vi.clearAllMocks();
    vi.stubGlobal('WebSocket', MockBrowserWebSocket);
  });

  it('自描述 grant 决定模型，客户端只提供语言与识别策略', async () => {
    const stream = connectSpeechStreamWithGrant({
      grant: GRANT,
      languageHintsStrict: CLIENT_RECOGNITION.languageHintsStrict,
      enableEndpointDetection: CLIENT_RECOGNITION.enableEndpointDetection,
      sampleRateHz: 16_000,
      languageHints: ['zh', 'en'],
      handlers: {},
    });
    state.instance?.emit('open');
    await stream.ready;
    const init = JSON.parse((state.instance?.send.mock.calls[0]?.[0] as string) ?? '{}');
    expect(init).toMatchObject({
      model: 'stt-rt-v4',
      language_hints_strict: false,
      enable_endpoint_detection: true,
    });
    stream.abort();
  });

  it('浏览器 runtime 以子协议列表随连接发送 Soniox 凭据，开流消息不带 api_key', async () => {
    const stream = connectSpeechStreamWithGrant({
      grant: GRANT,
      sampleRateHz: 16_000,
      handlers: {},
    });
    const socket = state.instance as unknown as MockBrowserWebSocket;
    expect(socket.protocols).toEqual(['soniox-api-key', 'temporary-provider-secret']);
    socket.emit('open');
    await stream.ready;
    const init = JSON.parse((socket.send.mock.calls[0]?.[0] as string) ?? '{}');
    expect(init).not.toHaveProperty('api_key');
    expect(JSON.stringify(init)).not.toContain('temporary-provider-secret');
    stream.abort();
  });

  it('Soniox 空候选表示完全自动识别，不发送空 hint 或 strict', async () => {
    const stream = connectSpeechStreamWithGrant({
      grant: GRANT,
      sampleRateHz: 16_000,
      languageHints: [],
      handlers: {},
    });
    state.instance?.emit('open');
    await stream.ready;
    const init = JSON.parse((state.instance?.send.mock.calls[0]?.[0] as string) ?? '{}');
    expect(init).not.toHaveProperty('language_hints');
    expect(init).not.toHaveProperty('language_hints_strict');
    stream.abort();
  });

  it('grant endpoint 不属于声明供应商时建连前拒绝', () => {
    expect(() =>
      connectSpeechStreamWithGrant({
        grant: { ...GRANT, websocketUrl: 'wss://evil.example.com/transcribe' },
        sampleRateHz: 16_000,
        handlers: {},
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_grant' }));
    expect(state.instance).toBeNull();
  });

  it('grant endpoint 即使属于供应商也必须使用 wss', () => {
    expect(() =>
      connectSpeechStreamWithGrant({
        grant: { ...GRANT, websocketUrl: 'https://stt-rt.soniox.com/transcribe-websocket' },
        sampleRateHz: 16_000,
        handlers: {},
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_grant' }));
    expect(state.instance).toBeNull();
  });

  it('过期或畸形 grant 同步拒绝', () => {
    expect(() =>
      connectSpeechStreamWithGrant({
        grant: { ...GRANT, expiresAt: '2020-01-01T00:00:00.000Z' },
        sampleRateHz: 16_000,
        handlers: {},
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_grant' }));
    expect(() =>
      connectSpeechStreamWithGrant({
        grant: { ...GRANT, credentialSecret: 'short' },
        sampleRateHz: 16_000,
        handlers: {},
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_grant' }));
  });

  it('构造期失败异步交付：调用方先拿到 stream 引用，再收到 ready 拒绝与终态摘要', async () => {
    const brokenSession: ProviderSession = {
      buildUrl() {
        throw new Error('broken url');
      },
      headers: () => undefined,
      openMessages: () => [],
      readyOnOpen: () => true,
      encodeAudio: (frame) => frame,
      finishMessages: () => [],
      decode: () => [],
    };
    const events: string[] = [];
    const stream = new InternalSpeechStream({
      session: brokenSession,
      handlers: { onEnd: () => events.push('end') },
    });
    expect(events).toEqual([]);
    await expect(stream.ready).rejects.toMatchObject({ code: 'invalid_config' });
    expect(events).toEqual(['end']);
  });

  it('拒绝非法采样率与超限语言提示', () => {
    expect(() =>
      connectSpeechStreamWithGrant({
        ...CLIENT_RECOGNITION,
        grant: GRANT,
        sampleRateHz: 7_999,
        handlers: {},
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_config' }));
    expect(() =>
      connectSpeechStreamWithGrant({
        ...CLIENT_RECOGNITION,
        grant: GRANT,
        sampleRateHz: 16_000,
        languageHints: Array.from({ length: 9 }, () => 'zh'),
        handlers: {},
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_config' }));
  });
});

describe('产品编码后的 Ogg Opus 传输', () => {
  beforeEach(() => {
    state.instance = null;
    vi.stubGlobal('WebSocket', MockBrowserWebSocket);
  });

  it('按序发送产品提交的全部字节，尾页先于 finalize，摘要统计编码字节', async () => {
    const onEnd = vi.fn();
    const stream = connectSpeechStreamWithGrant({
      grant: GRANT,
      sampleRateHz: 16_000,
      handlers: { onEnd },
    });
    const first = new Uint8Array([79, 103, 103, 83]);
    stream.sendAudio(first, 20);
    first.fill(0); // The connection queue must have its own memory before connection.
    state.instance!.emit('open');
    await stream.ready;
    const socket = state.instance!;
    const init = JSON.parse(socket.send.mock.calls[0]![0]);
    expect(init).toMatchObject({ audio_format: 'auto' });
    expect(init).not.toHaveProperty('sample_rate');
    expect(init).not.toHaveProperty('num_channels');
    expect(stream.sendAudio(new Uint8Array([69, 79, 83]), 40)).toBe(true);
    const finish = stream.finish(1_000);
    expect(
      socket.send.mock.calls
        .slice(1)
        .map(([data]) => (typeof data === 'string' ? JSON.parse(data) : [...data])),
    ).toEqual([[79, 103, 103, 83], [69, 79, 83], { type: 'finalize' }]);
    expect(stream.sendAudio(new Uint8Array([1]), 60)).toBe(false);
    socket.emit(
      'message',
      JSON.stringify({
        tokens: [
          { text: '尾词', is_final: true },
          { text: '<fin>', is_final: true },
        ],
      }),
    );
    await expect(finish).resolves.toBe('finalized');
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ audioBytes: 7, reason: 'finalized' }),
    );
  });

  it.each([NaN, Infinity, -1, 19])('拒绝非法或回退的累计时长 %s', async (duration) => {
    const onError = vi.fn();
    const stream = connectSpeechStreamWithGrant({
      grant: GRANT,
      sampleRateHz: 16_000,
      handlers: { onError },
    });
    state.instance!.emit('open');
    await stream.ready;
    expect(stream.sendAudio(new Uint8Array([1]), 20)).toBe(true);
    expect(stream.sendAudio(new Uint8Array([2]), duration)).toBe(false);
    expect(onError).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: 'invalid_config' }),
    );
  });
});
