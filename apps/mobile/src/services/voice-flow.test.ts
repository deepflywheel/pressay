import type { DictationContext } from '@pressay/contracts';
import { SpeechError } from '@deepflywheel/speech/client';
import type * as SpeechClientPackage from '@deepflywheel/speech/client';
import {
  CLIENT_EVENT_SPEECH_CONNECT_FAILED_BODY_SCHEMA,
  SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS,
  SPEECH_FLOW_PROVIDER_SESSION_MAX_MS,
  SPEECH_FLOW_RECONNECT_AFTER_STOP_BUDGET_MS,
  SPEECH_FLOW_SEGMENTED_REFINE_TIMEOUT_MS,
  SPEECH_FLOW_MAX_RUN_MS,
  SPEECH_FLOW_URGENT_COUNTDOWN_MS,
  SPEECH_FLOW_WARNING_AT_MS,
  speechFallbackDelayMs,
} from '@pressay/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  startAudioCapture: vi.fn<() => Promise<void>>(),
  confirmAudioCapture: vi.fn<(confirmedAtTicks: string | null) => Promise<void>>(),
  stopAudioCapture: vi.fn<() => Promise<number>>(),
  finishAudioCapture: vi.fn<() => Promise<void>>(),
  createVoiceRun: vi.fn(),
  getMe: vi.fn(),
  connectSpeech: vi.fn(),
  createFileVoiceRun: vi.fn(),
  reportClientEvent: vi.fn<(accessToken: string, body: unknown) => Promise<void>>(),
  countWords: vi.fn(async () => 3),
  audioListener: null as ((event: { base64: string }) => void) | null,
  captureTerminalListener: null as
    | ((event: { reason: 'microphone_busy' | 'user_stopped' }) => void)
    | null,
  handlers: [] as SpeechClientPackage.SpeechStreamHandlers[],
  streams: [] as SpeechClientPackage.SpeechStream[],
}));

vi.mock('@deepflywheel/speech/client', async (importOriginal) => ({
  ...(await importOriginal<typeof SpeechClientPackage>()),
  connectSpeechStreamWithGrant: mocks.connectSpeech,
}));

vi.mock('../native/mobile-runtime', () => ({
  createLiveAudioEncoding: () => ({
    format: 'ogg_opus',
    sampleRateHz: 16000,
    create: () => ({ encode: (pcm: Uint8Array) => pcm, finish: () => new Uint8Array(), free() {} }),
  }),
  mobileRuntime: {
    onAudioChunk: (listener: (event: { base64: string }) => void) => {
      mocks.audioListener = listener;
      return () => {
        mocks.audioListener = null;
      };
    },
    onAudioCaptureInterrupted: (
      listener: (event: { reason: 'microphone_busy' | 'user_stopped' }) => void,
    ) => {
      mocks.captureTerminalListener = listener;
      return () => {
        mocks.captureTerminalListener = null;
      };
    },
    startAudioCapture: mocks.startAudioCapture,
    confirmAudioCapture: mocks.confirmAudioCapture,
    stopAudioCapture: mocks.stopAudioCapture,
    finishAudioCapture: mocks.finishAudioCapture,
    countWords: mocks.countWords,
  },
}));

vi.mock('./api-client', () => ({
  CLIENT_HEADER_VALUE: 'pressay-ios/1.2.1',
  CLIENT_EVENT_ORIGIN: { platform: 'ios', clientVersion: '1.2.1' },
  createVoiceRun: mocks.createVoiceRun,
  getMe: mocks.getMe,
  createFileVoiceRun: mocks.createFileVoiceRun,
  reportClientEvent: mocks.reportClientEvent,
  toWebSocketUrl: (path: string) => `wss://pressay.test${path}`,
}));

import {
  VoiceRun,
  resetProviderCooldownForTests,
  shouldEmitTimingTick,
  type VoiceRunSnapshot,
  visibleRunRemainingMs,
} from './voice-flow';
import {
  AudioEncodingError,
  keyboardFailureReason,
  normalizeServiceFailure,
  VoiceTimeoutError,
  MicrophoneBusyError,
  NetworkUnavailableError,
  VoiceRunCancelledError,
} from './voice-channel';
import { refineFileTranscript } from './refine-file-transcript';
import { RecordingSession } from './file-recovery';
import { voiceTicketWarmSlot } from './voice-ticket-warm-slot';
import type { VoiceRunOptions } from './voice-flow';
import { ApiError, NoResponseError } from './api-error';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readonly sent: unknown[] = [];
  readyState = FakeWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(
    readonly url: string,
    _protocols?: unknown,
    readonly options?: { headers: Record<string, string> },
  ) {
    FakeWebSocket.instances.push(this);
  }

  send(value: unknown): void {
    if (this.readyState !== FakeWebSocket.OPEN) throw new Error('WebSocket 尚未打开');
    this.sent.push(value);
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
  }
}

function grant() {
  return {
    version: 1 as const,
    provider: 'soniox' as const,
    model: 'stt-rt-v5',
    region: 'us' as const,
    credentialSecret: 's'.repeat(32),
    websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
    expiresAt: '2099-01-01T00:00:00.000Z',
    maxSessionSeconds: SPEECH_FLOW_PROVIDER_SESSION_MAX_MS / 1_000,
  };
}

function makeRun(
  onSnapshot: (snapshot: VoiceRunSnapshot) => void = () => undefined,
  offlineQaFixture = false,
  context?: DictationContext,
  extra: Partial<VoiceRunOptions> = {},
): VoiceRun {
  return new VoiceRun({
    offlineQaFixture,
    ...(context ? { context } : {}),
    auth: {
      session: {
        accessToken: 'a'.repeat(32),
        // The snapshot at the time of issuance has expired; it is still necessary to directly request a ticket to allow the server to determine the current sliding window.
        expiresAt: '2020-01-01T00:00:00.000Z',
      },
    },
    spokenLanguages: ['zh', 'en'],
    displayLocale: 'zh-TW',
    vocabulary: [{ word: 'DeepFlywheel', heardAs: ['Deep Flywheel'] }],
    onSnapshot,
    ...extra,
  });
}

async function readySocket(index = 0): Promise<FakeWebSocket> {
  await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBeGreaterThan(index));
  const socket = FakeWebSocket.instances[index]!;
  socket.open();
  socket.onmessage?.({ data: JSON.stringify({ type: 'ready' }) });
  await vi.dynamicImportSettled();
  return socket;
}

beforeEach(() => {
  // Provider cooling is a module-level state with a real clock: If not reset, it will carry over the failure of the previous scenario.
  // Let the conclusion of this document depend on the order of writing (once in a random execution, it was four rounds of red and three rounds of green).
  resetProviderCooldownForTests();
  FakeWebSocket.instances = [];
  mocks.audioListener = null;
  mocks.captureTerminalListener = null;
  mocks.handlers = [];
  mocks.streams = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  mocks.startAudioCapture.mockReset().mockResolvedValue();
  mocks.confirmAudioCapture.mockReset().mockResolvedValue();
  mocks.stopAudioCapture.mockReset().mockResolvedValue(0);
  mocks.finishAudioCapture.mockReset().mockResolvedValue();
  mocks.createFileVoiceRun.mockReset();
  mocks.reportClientEvent.mockReset().mockResolvedValue(undefined);
  mocks.createVoiceRun
    .mockReset()
    .mockImplementation(async (_token, avoid, _warm, _ticket, _segmented, initialFallback) => {
      // The provider is parsed by the server side; the client mechanism is indifferent to the specific provider, and the mock always returns Soniox.
      const attempt = mocks.createVoiceRun.mock.calls.length;
      return {
        runId: `run-${attempt}`,
        ticket: 'ticket',
        channelPath: `/ws/speech/runs/run-${attempt}`,
        providerGrant:
          initialFallback && avoid === 'soniox'
            ? {
                ...grant(),
                provider: 'bailian',
                region: 'cn',
                model: 'qwen-audio-3.0-asr-flash-streaming',
                websocketUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
              }
            : grant(),
      };
    });
  mocks.connectSpeech
    .mockReset()
    .mockImplementation((options: { handlers: SpeechClientPackage.SpeechStreamHandlers }) => {
      const stream: SpeechClientPackage.SpeechStream = {
        ready: Promise.resolve(),
        supportsAudioProgress: false,
        sendAudio: vi.fn(() => true),
        finish: vi.fn().mockResolvedValue('finalized'),
        abort: vi.fn(),
      };
      mocks.handlers.push(options.handlers);
      mocks.streams.push(stream);
      return stream;
    });
});

describe('VoiceRun Provider-Direct', () => {
  it('已协商分段时客户端保留临时结果，超时才随最终信号发送', async () => {
    mocks.createVoiceRun.mockResolvedValueOnce({
      runId: 'segmented-run',
      ticket: 'new-ticket',
      channelPath: '/ws/speech/runs/segmented-run',
      providerGrant: grant(),
      flow: 'segmented',
    });
    const run = makeRun();
    void run.result.catch(() => undefined);
    await run.start();
    const socket = await readySocket();
    await vi.waitFor(() => expect(mocks.streams).toHaveLength(1));
    vi.mocked(mocks.streams[0]!.finish).mockImplementationOnce(async () => {
      const audioBytes = vi
        .mocked(mocks.streams[0]!.sendAudio)
        .mock.calls.reduce((total, [bytes]) => total + bytes.byteLength, 0);
      mocks.handlers[0]?.onEnd?.({
        reason: 'finish_timeout',
        audioBytes,
        durationMs: 500,
        finalCount: 1,
      });
      return 'timeout';
    });
    mocks.handlers[0]?.onFinal?.({ text: '稳定原文' });
    mocks.handlers[0]?.onPartial?.({ text: '临时尾部' });
    await run.stop();
    await vi.waitFor(() => {
      const sent = socket.sent.map((value) => JSON.parse(String(value)));
      expect(sent[0]?.config?.flow).toBe('segmented');
      expect(sent.map((message) => message.type)).not.toContain('transcript_partial');
      expect(sent.slice(-2)).toEqual([
        { type: 'recording_stopped' },
        { type: 'stop', completion: 'deadline', pendingText: '临时尾部' },
      ]);
    });
    await run.cancel();
  });

  it('指令不协商分段流程：转录后由 HTTP 指令执行', async () => {
    const run = makeRun(() => undefined, false, undefined, {
      mode: 'command',
      recording: recordingForRun(),
      fileRecoveryEnabled: true,
    });
    void run.result.catch(() => undefined);
    await run.start();
    const socket = await readySocket();

    expect(mocks.createVoiceRun.mock.calls[0]?.[4]).toBe(false);
    expect(JSON.parse(String(socket.sent[0])).config).not.toHaveProperty('flow');
    await run.cancel();
  });

  it('分段口述停止后服务端无终态：8 秒看门狗到期以本机原文保全', async () => {
    mocks.createVoiceRun.mockResolvedValueOnce({
      runId: 'segmented-run',
      ticket: 'new-ticket',
      channelPath: '/ws/speech/runs/segmented-run',
      providerGrant: grant(),
      flow: 'segmented',
    });
    const run = makeRun();
    await run.start();
    await readySocket();
    await vi.waitFor(() => expect(mocks.streams).toHaveLength(1));
    mocks.handlers[0]!.onFinal?.({ text: '稳定原文', language: 'zh' });
    await run.stop();
    vi.useFakeTimers();
    try {
      await vi.advanceTimersByTimeAsync(SPEECH_FLOW_SEGMENTED_REFINE_TIMEOUT_MS - 1);
      let settled = false;
      void run.result.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      await vi.advanceTimersByTimeAsync(0);

      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(1);

      await expect(run.result).resolves.toMatchObject({
        outcome: 'succeeded',
        refinedText: '稳定原文',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('分段 ASR 超时且本机没有任何文字时，不发截止停止，转交文件恢复', async () => {
    mocks.createVoiceRun.mockResolvedValueOnce({
      runId: 'segmented-run',
      ticket: 'new-ticket',
      channelPath: '/ws/speech/runs/segmented-run',
      providerGrant: grant(),
      flow: 'segmented',
    });
    const recording = recordingForRun();
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    void run.result.catch(() => undefined);
    await run.start();
    const socket = await readySocket();
    await vi.waitFor(() => expect(mocks.streams).toHaveLength(1));
    vi.mocked(mocks.streams[0]!.finish).mockResolvedValueOnce('timeout');
    await run.stop();
    await vi.waitFor(() => expect(recording.recover).toHaveBeenCalled());
    const sent = socket.sent.map((value) => JSON.parse(String(value)));

    expect(sent.map((message) => message.type)).not.toContain('stop');
    await run.cancel();
  });

  it('编码故障不转成通用服务错误，也不申请备用供应商', async () => {
    const run = makeRun(() => undefined);
    await run.start();
    await readySocket();
    mocks.handlers[0]!.onError?.(new SpeechError('audio_encoding_failed', '音频编码失败', false));

    await expect(run.result).rejects.toBeInstanceOf(AudioEncodingError);
    expect(mocks.createVoiceRun).toHaveBeenCalledOnce();
    expect(mocks.reportClientEvent).not.toHaveBeenCalled();
  });

  it('预警阈值单次温和提示，强提醒区间逐秒暴露剩余时间，达到上限归零', () => {
    expect(visibleRunRemainingMs(SPEECH_FLOW_WARNING_AT_MS - 1, 'sustained')).toBeUndefined();
    expect(visibleRunRemainingMs(SPEECH_FLOW_WARNING_AT_MS, 'preparing')).toBeUndefined();
    expect(visibleRunRemainingMs(SPEECH_FLOW_WARNING_AT_MS, 'sustained')).toBe(
      SPEECH_FLOW_MAX_RUN_MS - SPEECH_FLOW_WARNING_AT_MS,
    );
    expect(shouldEmitTimingTick(SPEECH_FLOW_WARNING_AT_MS, false)).toBe(true);
    expect(shouldEmitTimingTick(SPEECH_FLOW_WARNING_AT_MS + 1_000, true)).toBe(false);
    expect(
      shouldEmitTimingTick(SPEECH_FLOW_MAX_RUN_MS - SPEECH_FLOW_URGENT_COUNTDOWN_MS, true),
    ).toBe(true);
    expect(visibleRunRemainingMs(SPEECH_FLOW_MAX_RUN_MS, 'sustained')).toBe(0);
  });

  it('Simulator 隔离 fixture 允许拾音交互但禁止申请票据或联网', async () => {
    const snapshots: VoiceRunSnapshot[] = [];
    const run = makeRun((snapshot) => snapshots.push(snapshot), true);

    await run.start();

    await expect(run.result).rejects.toThrow('语音服务暂时不可用，请重试');

    expect(mocks.startAudioCapture).toHaveBeenCalledOnce();
    expect(mocks.createVoiceRun).not.toHaveBeenCalled();
    expect(mocks.connectSpeech).not.toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(snapshots.at(-1)).toMatchObject({
      phase: 'failed',
      outcome: 'failed',
      error: '语音服务暂时不可用，请重试',
    });
  });

  it('票据身份立即可见，取消后保留，未领票为空', async () => {
    const snapshots: VoiceRunSnapshot[] = [];
    const run = makeRun((snapshot) => snapshots.push(snapshot));
    await run.prepare();

    expect(snapshots.at(-1)?.serverRunId).toBeNull();
    await run.confirm('12345');
    await readySocket();

    expect(snapshots.at(-1)?.serverRunId).toBe('run-1');

    await run.cancel();

    await expect(run.result).rejects.toBeInstanceOf(VoiceRunCancelledError);
    expect(snapshots.at(-1)?.serverRunId).toBe('run-1');
  });

  it('握手未完成即取消时不掐断连接：握手完成后立刻关闭，期间不发 start', async () => {
    const run = makeRun();
    await run.start();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const socket = FakeWebSocket.instances[0]!;
    await run.cancel();

    await expect(run.result).rejects.toBeInstanceOf(VoiceRunCancelledError);
    // Upgrade request is still pending: Closing now will prevent the ticket from being exchanged at all, resulting in wasted prequalification time during the validity period.
    expect(socket.readyState).toBe(FakeWebSocket.CONNECTING);
    socket.open();

    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    expect(socket.sent).toEqual([]);
  });

  it('键盘旁证仅随当前文本 start 交接，ASR 只收词形和产品拼写', async () => {
    const context = { appId: 'test.host', input: { before: '星澜项目' } };
    const run = makeRun(undefined, false, context);
    await run.start();
    const socket = await readySocket();

    expect(JSON.parse(String(socket.sent[0])).config.context).toBeUndefined();
    expect(mocks.connectSpeech).toHaveBeenCalledWith(
      expect.objectContaining({ context: { terms: ['DeepFlywheel', 'Pressay'] } }),
    );

    await run.cancel();

    await expect(run.result).rejects.toBeInstanceOf(VoiceRunCancelledError);
  });

  it.each([[[]], [['ja']]])(
    '[pressay-rf-2026-11-02-2] 实时 ASR 与任务配置共用有效语言：%j',
    async (saved) => {
      const run = makeRun(undefined, false, undefined, { spokenLanguages: saved });
      await run.start();
      const socket = await readySocket();
      const expected = saved.length ? saved : ['zh', 'en'];

      expect(mocks.connectSpeech).toHaveBeenCalledWith(
        expect.objectContaining({ languageHints: expected }),
      );
      expect(JSON.parse(String(socket.sent[0])).config.spokenLanguages).toEqual(expected);
      expect(saved).toEqual(saved.length ? ['ja'] : []);

      await run.cancel();

      await expect(run.result).rejects.toBeInstanceOf(VoiceRunCancelledError);
    },
  );

  it('确认采音在途时取消，迟到的成功回执不能重启计时器、界面或领票', async () => {
    const changed = vi.fn();
    const run = makeRun(changed);
    const cancelled = expect(run.result).rejects.toBeInstanceOf(VoiceRunCancelledError);
    await run.prepare();
    let confirm!: () => void;
    mocks.confirmAudioCapture.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        confirm = resolve;
      }),
    );
    const confirming = run.confirm();
    await vi.waitFor(() => expect(mocks.confirmAudioCapture).toHaveBeenCalledOnce());
    await run.cancel();
    await cancelled;
    changed.mockClear();
    vi.useFakeTimers();
    try {
      confirm();
      await confirming;
      expect(changed).not.toHaveBeenCalled();
      expect(mocks.createVoiceRun).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      expect(mocks.finishAudioCapture).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('发送取消失败且本机仍在停录时收到成稿，取消仍是唯一结果并且只释放一次', async () => {
    const run = makeRun();
    const cancelled = expect(run.result).rejects.toBeInstanceOf(VoiceRunCancelledError);
    await run.start();
    const socket = await readySocket();
    let finishStop!: () => void;
    mocks.stopAudioCapture.mockReturnValueOnce(
      new Promise<number>((resolve) => {
        finishStop = () => resolve(0);
      }),
    );
    socket.send = () => {
      throw new Error('closed');
    };
    const cancelling = run.cancel();
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '取消后的旧结果',
        wordCount: 4,
        detectedLanguage: 'zh',
        quality: 'formatted',
      }),
    });
    finishStop();
    await cancelling;
    await cancelled;
    await run.cancel();
    expect(mocks.finishAudioCapture).toHaveBeenCalledOnce();
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
  });

  it('按下只在内存预采音，确认后建立两个独立连接', async () => {
    const run = makeRun();
    await run.prepare();

    expect(mocks.startAudioCapture).toHaveBeenCalledOnce();
    expect(mocks.createVoiceRun).not.toHaveBeenCalled();

    await run.confirm('12345');

    expect(mocks.confirmAudioCapture).toHaveBeenCalledWith('12345');

    const socket = await readySocket();

    expect(mocks.connectSpeech).toHaveBeenCalledWith(
      expect.objectContaining({
        grant: expect.objectContaining({ provider: 'soniox' }),
        languageHints: ['zh', 'en'],
        languageHintsStrict: false,
        context: { terms: ['DeepFlywheel', 'Pressay'] },
      }),
    );
    const startMessage = JSON.parse(String(socket.sent[0])) as Record<string, unknown>;

    expect(startMessage).toMatchObject({
      type: 'start',
      config: {
        displayLocale: 'zh-TW',
        outputLanguage: 'auto',
        spokenLanguages: ['zh', 'en'],
        vocabulary: [{ word: 'DeepFlywheel', heardAs: ['Deep Flywheel'] }],
      },
    });
    // The run identity has been incorporated into the path (issued by the server), start no longer carries a runId; the protocol also does not include a version number.
    expect(startMessage).not.toHaveProperty('runId');
    expect(startMessage).not.toHaveProperty('protocolVersion');

    await run.cancel();

    await expect(run.result).rejects.toBeInstanceOf(VoiceRunCancelledError);
  });

  it('音频只发送给供应商，Pressay 只接收首帧信号与转录事件', async () => {
    const run = makeRun();
    await run.start();
    const socket = await readySocket();

    mocks.audioListener?.({ base64: Buffer.alloc(640, 1).toString('base64') });

    expect(mocks.streams[0]?.sendAudio).toHaveBeenCalled();
    expect(socket.sent.every((value) => typeof value === 'string')).toBe(true);
    expect(JSON.parse(String(socket.sent.at(-1)))).toEqual({ type: 'asr_started' });

    mocks.handlers[0]?.onFinal?.({ text: '你好 Pressay。', language: 'zh' });

    expect(JSON.parse(String(socket.sent.at(-1)))).toEqual({
      type: 'transcript_final',
      text: '你好 Pressay。',
      language: 'zh',
    });

    await run.cancel();

    await expect(run.result).rejects.toBeInstanceOf(VoiceRunCancelledError);
  });

  it('终态带口述原文：已发出的 stable final 原样拼接，与成稿各是一份；一句 final 都没有时不带该字段', async () => {
    const run = makeRun();
    await run.start();
    const socket = await readySocket();
    mocks.audioListener?.({ base64: Buffer.alloc(640, 1).toString('base64') });
    mocks.handlers[0]?.onPartial?.({ text: '尾巴不算' });
    mocks.handlers[0]?.onFinal?.({ text: '嗯明天下午三点', language: 'zh' });
    mocks.handlers[0]?.onFinal?.({ text: '开会' });
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '明天下午三点开会。',
        wordCount: 8,
        detectedLanguage: 'zh',
        quality: 'formatted',
      }),
    });

    await expect(run.result).resolves.toMatchObject({
      refinedText: '明天下午三点开会。',
      transcript: '嗯明天下午三点开会',
    });

    const silent = makeRun();
    await silent.start();
    const second = await readySocket(1);
    mocks.handlers[1]?.onFinal?.({ text: '  ' });
    second.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '正常文字',
        wordCount: 2,
        detectedLanguage: null,
        quality: 'formatted',
      }),
    });

    expect(await silent.result).not.toHaveProperty('transcript');
  });

  it('首帧前失败自动换发备用 grant，当前流最多切换一次', async () => {
    let rejectFirst!: (error: Error) => void;
    mocks.connectSpeech.mockImplementationOnce(
      (options: { handlers: SpeechClientPackage.SpeechStreamHandlers }) => {
        mocks.handlers.push(options.handlers);
        const stream: SpeechClientPackage.SpeechStream = {
          supportsAudioProgress: false,
          ready: new Promise<void>((_resolve, reject) => {
            rejectFirst = reject;
          }),
          sendAudio: vi.fn(() => true),
          finish: vi.fn().mockResolvedValue('closed'),
          abort: vi.fn(),
        };
        mocks.streams.push(stream);
        return stream;
      },
    );
    const snapshots: VoiceRunSnapshot[] = [];
    const run = makeRun((snapshot) => snapshots.push(snapshot), false, undefined, {
      cooldownOwner: 'owner',
    });
    await run.start();
    await readySocket();
    rejectFirst(new Error('unavailable'));
    await readySocket(1);

    expect(snapshots.at(-1)?.serverRunId).toBe('run-2');
    expect(snapshots.some((snapshot) => snapshot.speechFallback)).toBe(false);

    expect(mocks.createVoiceRun).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      'soniox',
      false,
      undefined,
      true,
      true,
      undefined,
    );
    expect(mocks.connectSpeech).toHaveBeenCalledTimes(2);

    await run.cancel();

    await expect(run.result).rejects.toBeInstanceOf(VoiceRunCancelledError);
    const next = makeRun(undefined, false, undefined, { cooldownOwner: 'owner' });
    await next.start();
    await readySocket(2);
    expect(mocks.createVoiceRun.mock.calls[2]?.[1]).toBe('soniox');
    expect(mocks.createVoiceRun.mock.calls[2]?.[5]).toBe(false);
    await next.cancel();
    await expect(next.result).rejects.toBeInstanceOf(VoiceRunCancelledError);
  });

  it('Pressay 通道 ready 前拒绝会立即失败，不误切 ASR 供应商', async () => {
    const run = makeRun();
    await run.start();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'error',
        reason: 'upstream_unavailable',
        message: '语音服务暂时不可用，请重试',
        retryable: true,
      }),
    });

    await expect(run.result).rejects.toThrow('语音服务暂时不可用，请重试');
    expect(mocks.createVoiceRun).toHaveBeenCalledOnce();
    expect(mocks.connectSpeech).toHaveBeenCalledOnce();
  });

  it.each(['disconnect', 'reject'])(
    '仅 Pressay 通道在就绪前失败（%s），同账号下次领票不避开健康的识别供应商',
    async (reason) => {
      const options = { cooldownOwner: 'owner' };
      const run = makeRun(undefined, false, undefined, options);
      await run.start();
      await flushPromises();
      const socket = FakeWebSocket.instances[0]!;
      socket.open();
      if (reason === 'disconnect') socket.onerror?.();
      else
        socket.onmessage?.({
          data: JSON.stringify({
            type: 'error',
            reason: 'upstream_unavailable',
            message: 'unavailable',
            retryable: true,
          }),
        });
      await expect(run.result).rejects.toBeInstanceOf(
        reason === 'disconnect' ? NetworkUnavailableError : ApiError,
      );
      const next = makeRun(undefined, false, undefined, options);
      await next.start();
      await readySocket(1);
      expect(mocks.createVoiceRun.mock.calls[1]?.[1]).toBeUndefined();
      await next.cancel();
    },
  );

  it('网络断开保留独立语义且不误切 ASR 供应商', async () => {
    const snapshots: VoiceRunSnapshot[] = [];
    const run = makeRun((snapshot) => snapshots.push(snapshot));
    await run.start();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    FakeWebSocket.instances[0]?.onerror?.();

    await expect(run.result).rejects.toBeInstanceOf(NetworkUnavailableError);
    await expect(run.result).rejects.toMatchObject({ reason: 'network_unavailable' });
    expect(mocks.createVoiceRun).toHaveBeenCalledOnce();
    expect(snapshots.at(-1)).toMatchObject({
      phase: 'failed',
      outcome: 'failed',
      error: 'mobile.voice.error.network_unavailable',
    });
  });

  it('票据 API 未得到服务端回应（超时或被系统拦下）仍归为网络断开', async () => {
    mocks.createVoiceRun.mockRejectedValueOnce(
      new NoResponseError('网络请求超时，请检查连接后重试'),
    );
    const run = makeRun();
    await run.start();

    await expect(run.result).rejects.toBeInstanceOf(NetworkUnavailableError);
  });

  it('票据 API 的结构化额度错误不被归一成服务故障', async () => {
    const quota = new ApiError('server diagnostic', 429, 'quota_exhausted');
    mocks.createVoiceRun.mockRejectedValueOnce(quota);
    const snapshots: VoiceRunSnapshot[] = [];
    const run = makeRun((snapshot) => snapshots.push(snapshot));
    await run.start();

    await expect(run.result).rejects.toBe(quota);
    expect(snapshots.at(-1)).toMatchObject({
      phase: 'failed',
      outcome: 'failed',
      error: '语音服务暂时不可用，请重试',
    });
  });

  it('停止早于双连接 ready 时保留全部帧，排空后才 finish', async () => {
    let resolveSpeech!: () => void;
    mocks.connectSpeech.mockImplementationOnce(
      (options: { handlers: SpeechClientPackage.SpeechStreamHandlers }) => {
        const stream: SpeechClientPackage.SpeechStream = {
          supportsAudioProgress: false,
          ready: new Promise<void>((resolve) => {
            resolveSpeech = resolve;
          }),
          sendAudio: vi.fn(() => true),
          finish: vi.fn().mockResolvedValue('finalized'),
          abort: vi.fn(),
        };
        mocks.handlers.push(options.handlers);
        mocks.streams.push(stream);
        return stream;
      },
    );
    const run = makeRun();
    await run.start();
    const socket = await readySocket();
    mocks.audioListener?.({ base64: Buffer.alloc(640, 1).toString('base64') });

    await run.stop();

    expect(mocks.streams[0]?.finish).not.toHaveBeenCalled();
    expect(mocks.streams[0]?.sendAudio).not.toHaveBeenCalled();

    resolveSpeech();
    await vi.waitFor(() => expect(mocks.streams[0]?.finish).toHaveBeenCalledOnce());
    const sendAudio = mocks.streams[0]?.sendAudio as ReturnType<typeof vi.fn>;
    const finish = mocks.streams[0]?.finish as ReturnType<typeof vi.fn>;

    expect(sendAudio).toHaveBeenCalledTimes(4);
    expect(sendAudio.mock.calls.at(-1)).toEqual([new Uint8Array(), 420]);
    expect(sendAudio.mock.invocationCallOrder.at(-1)).toBeLessThan(
      finish.mock.invocationCallOrder[0]!,
    );
    expect(socket.sent.map((value) => JSON.parse(String(value))).at(-1)).toEqual({
      type: 'stop',
    });

    await run.cancel();

    await expect(run.result).rejects.toBeInstanceOf(VoiceRunCancelledError);
  });

  it('Speech Package 拒收任一帧时立即失败，禁止残缺 finish', async () => {
    const run = makeRun();
    await run.start();
    await readySocket();
    await vi.waitFor(() => expect(mocks.streams[0]).toBeDefined());
    const sendAudio = mocks.streams[0]?.sendAudio as ReturnType<typeof vi.fn>;
    sendAudio.mockReturnValueOnce(true).mockReturnValueOnce(false);

    mocks.audioListener?.({ base64: Buffer.alloc(640, 1).toString('base64') });

    await expect(run.result).rejects.toThrow('语音服务暂时不可用，请重试');
    expect(mocks.streams[0]?.finish).not.toHaveBeenCalled();
    expect(mocks.stopAudioCapture).toHaveBeenCalled();
  });

  it.each([
    { label: '轻声短句', amplitude: 100, text: '你好' },
    { label: '正常短句', amplitude: 8_000, text: '你好' },
    { label: '静音', amplitude: 0, text: '' },
    { label: '响声但完整 ASR 无文字', amplitude: 8_000, text: '' },
  ])('[pressay-rf-2026-11-02] $label 快速结束后按完整 ASR 结算', async ({ amplitude, text }) => {
    const recording = recordingForRun();
    const snapshots: VoiceRunSnapshot[] = [];
    const run = makeRun((snapshot) => snapshots.push(snapshot), false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    await run.start();
    const socket = await readySocket();
    let finalize!: (value: 'finalized') => void;
    const stream = mocks.streams[0]!;
    vi.mocked(stream.finish).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finalize = resolve;
        }),
    );
    const pcm = Buffer.alloc(3_200 * 2);
    for (let i = 0; i < 3_200; i++) pcm.writeInt16LE(amplitude, i * 2);
    mocks.audioListener?.({ base64: pcm.toString('base64') });
    const stopped = run.stop();
    await flushPromises();

    expect(stream.finish).toHaveBeenCalledOnce();
    expect(snapshots.at(-1)?.phase).toBe('refining');
    expect(socket.sent.map((item) => JSON.parse(String(item)).type)).not.toContain('stop');
    expect(recording.recover).not.toHaveBeenCalled();
    if (text) mocks.handlers[0]?.onFinal?.({ text, language: 'zh' });
    finalize('finalized');
    await stopped;
    await flushPromises();

    expect(
      socket.sent.map((item) => JSON.parse(String(item)).type).filter((type) => type === 'stop'),
    ).toHaveLength(1);
    expect(recording.recover).not.toHaveBeenCalled();
    if (text) {
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'refined',
          refinedText: '你好。',
          wordCount: 2,
          detectedLanguage: 'zh',
          quality: 'formatted',
        }),
      });
      await expect(run.result).resolves.toMatchObject({ refinedText: '你好。' });
    } else {
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'error',
          reason: 'no_speech_detected',
          message: 'diagnostic only',
          retryable: false,
        }),
      });
      await expect(run.result).resolves.toMatchObject({ outcome: 'no-speech' });
    }

    expect(snapshots.some((snapshot) => snapshot.phase === 'failed')).toBe(false);
  });

  it.each([false, true])(
    '停录后连接在封存期间就绪，等待封存后补齐尾帧并只结束一次，不触发文件恢复（允许恢复 %s）',
    async (fileRecoveryEnabled) => {
      const recording = recordingForRun();
      let releaseSeal!: () => void;
      vi.mocked(recording.seal).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseSeal = () => resolve(null);
          }),
      );
      const run = makeRun(() => undefined, false, undefined, { recording, fileRecoveryEnabled });
      await run.start();
      mocks.audioListener?.({ base64: Buffer.alloc(960, 1).toString('base64') });
      mocks.stopAudioCapture.mockResolvedValueOnce(480);
      const stopped = run.stop();
      await flushPromises();
      expect(recording.seal).toHaveBeenCalledOnce();
      await readySocket();
      const stream = mocks.streams[0]!;
      expect(stream.finish).not.toHaveBeenCalled();
      expect(stream.abort).not.toHaveBeenCalled();
      expect(recording.recover).not.toHaveBeenCalled();
      releaseSeal();
      await stopped;
      await flushPromises();
      const frames = vi
        .mocked(stream.sendAudio)
        .mock.calls.filter(([frame]) => frame.byteLength === 640);
      expect(frames).toHaveLength(2);
      const tail = frames[1]?.[0];
      expect(tail).toEqual(new Uint8Array(640).fill(1, 0, 320));
      expect(stream.finish).toHaveBeenCalledOnce();
      expect(recording.recover).not.toHaveBeenCalled();
      await run.cancel();
    },
  );

  it('[pressay-rf-2026-11-02] 停采回执后才到的在途尾块仍进入实时识别，到齐后才收尾', async () => {
    const run = makeRun(() => undefined);
    await run.start();
    await readySocket();
    const stream = mocks.streams[0]!;
    mocks.audioListener?.({ base64: Buffer.alloc(640, 1).toString('base64') });
    const sentBeforeStop = vi.mocked(stream.sendAudio).mock.calls.length;
    // Native has sent 640 samples, while JS has received only 320: The tail block is still in the event queue.
    mocks.stopAudioCapture.mockResolvedValueOnce(640);
    const stopped = run.stop();
    await flushPromises();

    expect(stream.finish).not.toHaveBeenCalled();
    mocks.audioListener?.({ base64: Buffer.alloc(640, 2).toString('base64') });
    await stopped;
    await flushPromises();
    const sent = vi
      .mocked(stream.sendAudio)
      .mock.calls.slice(sentBeforeStop)
      .map(([frame]) => frame);

    expect(sent.some((frame) => frame.byteLength === 640 && frame[0] === 2)).toBe(true);
    expect(stream.finish).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    '[pressay-rf-2026-11-02] 在途尾块超时未到按采音失败收口，不当作完整输入收尾（文件恢复 %s）',
    async (fileRecoveryEnabled) => {
      vi.useFakeTimers();
      try {
        const recording = recordingForRun();
        const run = makeRun(() => undefined, false, undefined, { recording, fileRecoveryEnabled });
        await run.start();
        await readySocket();
        mocks.audioListener?.({ base64: Buffer.alloc(640, 1).toString('base64') });
        mocks.stopAudioCapture.mockResolvedValueOnce(640);
        const stopped = run.stop();
        await vi.advanceTimersByTimeAsync(1_000);
        await stopped;

        await expect(run.result).rejects.toThrow('语音服务暂时不可用，请重试');
        expect(mocks.streams[0]?.finish).not.toHaveBeenCalled();
        expect(recording.recover).not.toHaveBeenCalled();
        expect(recording.seal).toHaveBeenCalledWith(false);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('no_speech_detected 是静默空结果：refining 回 idle，不进入 failed，录音按无声收尾', async () => {
    const snapshots: VoiceRunSnapshot[] = [];
    const recording = recordingForRun();
    const run = makeRun((snapshot) => snapshots.push(snapshot), false, undefined, { recording });
    await run.start();
    const socket = await readySocket();
    mocks.audioListener?.({ base64: Buffer.alloc(640, 0).toString('base64') });
    await run.stop();

    socket.onmessage?.({
      data: JSON.stringify({
        type: 'error',
        reason: 'no_speech_detected',
        message: 'diagnostic only',
        retryable: false,
      }),
    });

    await expect(run.result).resolves.toMatchObject({ outcome: 'no-speech' });
    expect(snapshots.at(-1)).toMatchObject({ phase: 'idle', outcome: 'no-speech', error: null });
    expect(snapshots.some((snapshot) => snapshot.phase === 'failed')).toBe(false);
    // The silent ending drops the recording (RecordingSession.finish(true)), so nothing reaches History.
    await vi.waitFor(() => expect(recording.finish).toHaveBeenCalledWith(true));
  });

  it('已有转录后收到空白 refined 走协议失败，并保留本地 live recovery', async () => {
    const snapshots: VoiceRunSnapshot[] = [];
    const run = makeRun((snapshot) => snapshots.push(snapshot));
    await run.start();
    const socket = await readySocket();
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'transcript',
        committedText: '这段正文必须保留。',
        pendingText: '',
      }),
    });
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: ' \n ',
        detectedLanguage: 'zh',
        wordCount: 0,
        quality: 'formatted',
      }),
    });

    await expect(run.result).rejects.toThrow('语音服务暂时不可用，请重试');
    expect(snapshots.at(-1)).toMatchObject({ phase: 'failed', outcome: 'failed' });
    expect(`${snapshots.at(-1)?.liveText}${snapshots.at(-1)?.partialText}`).toBe(
      '这段正文必须保留。',
    );
    expect(snapshots.some((snapshot) => snapshot.phase === 'succeeded')).toBe(false);
  });

  it('取消只作为控制流回 idle，不产生失败快照', async () => {
    const snapshots: VoiceRunSnapshot[] = [];
    const run = makeRun((snapshot) => snapshots.push(snapshot));
    await run.prepare();
    await run.cancel();

    await expect(run.result).rejects.toBeInstanceOf(VoiceRunCancelledError);
    expect(snapshots.at(-1)).toMatchObject({ phase: 'idle', outcome: 'cancelled', error: null });
    expect(snapshots.some((snapshot) => snapshot.phase === 'failed')).toBe(false);
  });

  it('原生麦克风争用立即结束并保留 structured reason', async () => {
    const snapshots: VoiceRunSnapshot[] = [];
    const run = makeRun((snapshot) => snapshots.push(snapshot));
    await run.prepare();

    mocks.captureTerminalListener?.({ reason: 'microphone_busy' });

    await expect(run.result).rejects.toBeInstanceOf(MicrophoneBusyError);
    await expect(run.result).rejects.toMatchObject({
      name: 'MicrophoneBusyError',
      reason: 'microphone_busy',
    });
    expect(snapshots.at(-1)).toMatchObject({ phase: 'failed', outcome: 'failed' });
    expect(mocks.stopAudioCapture).toHaveBeenCalled();
  });

  it('原生系统停止入口走正常 stop/refine，不伪装取消或错误', async () => {
    const snapshots: VoiceRunSnapshot[] = [];
    const run = makeRun((snapshot) => snapshots.push(snapshot));
    await run.start();
    await readySocket();
    mocks.audioListener?.({ base64: Buffer.alloc(640, 1).toString('base64') });

    mocks.captureTerminalListener?.({ reason: 'user_stopped' });

    await vi.waitFor(() => expect(mocks.stopAudioCapture).toHaveBeenCalled());
    await vi.waitFor(() => expect(mocks.streams[0]?.finish).toHaveBeenCalled());

    expect(snapshots.some((snapshot) => snapshot.phase === 'failed')).toBe(false);
    expect(snapshots.some((snapshot) => snapshot.outcome === 'cancelled')).toBe(false);
    expect(snapshots.at(-1)?.phase).toBe('refining');

    await run.cancel();

    await expect(run.result).rejects.toBeInstanceOf(VoiceRunCancelledError);
  });
});

const FRAME = Buffer.alloc(640, 1).toString('base64');
const sentJson = (socket: FakeWebSocket) =>
  socket.sent.map((message) => JSON.parse(String(message)) as Record<string, unknown>);

describe('口述接续', () => {
  it('文本通道 ready 后断开：音频照常送供应商，冷换票后按序重放原话再继续转发', async () => {
    const claim = vi.spyOn(voiceTicketWarmSlot, 'claim');
    const run = makeRun();
    await run.start();
    const first = await readySocket();
    mocks.audioListener?.({ base64: FRAME });
    const annotated = { text: '第一句。', language: 'zh', startMs: 0, endMs: 900, sequence: 1 };
    mocks.handlers[0]!.onFinal?.(annotated);
    expect(sentJson(first).at(-1)).toEqual({
      type: 'transcript_final',
      text: '第一句。',
      language: 'zh',
      startMs: 0,
      endMs: 900,
    });
    mocks.handlers[0]!.onPartial?.({ text: '第二' });
    first.close();
    first.onclose?.();

    const sentToProvider = vi.mocked(mocks.streams[0]!.sendAudio).mock.calls.length;
    mocks.audioListener?.({ base64: FRAME });
    mocks.handlers[0]!.onPartial?.({ text: '第二句' });
    mocks.handlers[0]!.onFinal?.({ text: '第二句。', startMs: 1_000, endMs: 1_800 });

    expect(mocks.streams[0]!.sendAudio).toHaveBeenCalledTimes(sentToProvider + 1);

    const second = await readySocket(1);

    expect(claim).toHaveBeenCalledOnce();
    expect(mocks.createVoiceRun).toHaveBeenCalledTimes(2);
    expect(mocks.connectSpeech).toHaveBeenCalledOnce();
    expect(sentJson(second)).toEqual([
      expect.objectContaining({ type: 'start' }),
      { type: 'transcript_final', text: '第一句。', language: 'zh', startMs: 0, endMs: 900 },
      { type: 'transcript_final', text: '第二句。', startMs: 1_000, endMs: 1_800 },
    ]);
    const partial = { text: '第三', sequence: 5, language: 'zh' };
    mocks.handlers[0]!.onPartial?.(partial);

    expect(sentJson(second).at(-1)).toEqual({ type: 'transcript_partial', text: '第三' });
    await run.cancel();
    claim.mockRestore();
  });

  it('可重试 error 只结束这条连接，口述换票接续', async () => {
    const run = makeRun();
    await run.start();
    const first = await readySocket();
    first.onmessage?.({
      data: JSON.stringify({
        type: 'error',
        reason: 'upstream_unavailable',
        message: 'x',
        retryable: true,
      }),
    });
    await readySocket(1);

    expect(mocks.createVoiceRun).toHaveBeenCalledTimes(2);
    await run.cancel();
  });

  it('停止后 refined 前断开：重放后补发 stop，终稿以最后一条连接为准', async () => {
    const run = makeRun();
    await run.start();
    const first = await readySocket();
    mocks.audioListener?.({ base64: FRAME });
    mocks.handlers[0]!.onFinal?.({ text: '停止前的话。' });
    await run.stop();
    await vi.waitFor(() => expect(sentJson(first).at(-1)).toEqual({ type: 'stop' }));
    first.close();
    first.onclose?.();

    const second = await readySocket(1);

    expect(sentJson(second).slice(1)).toEqual([
      { type: 'transcript_final', text: '停止前的话。' },
      { type: 'stop' },
    ]);
    second.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '停止前的话。',
        wordCount: 5,
        detectedLanguage: 'zh',
        quality: 'formatted',
      }),
    });

    await expect(run.result).resolves.toMatchObject({
      outcome: 'succeeded',
      runId: 'run-2',
      refinedText: '停止前的话。',
    });
  });

  it('停止后接续预算耗尽：本机以原话交付，不等网络回来', async () => {
    const snapshots: VoiceRunSnapshot[] = [];
    const run = makeRun((snapshot) => snapshots.push(snapshot));
    await run.start();
    const first = await readySocket();
    mocks.audioListener?.({ base64: FRAME });
    mocks.handlers[0]!.onFinal?.({ text: '第一句。', language: 'zh' });
    mocks.handlers[0]!.onFinal?.({ text: '第二句。' });
    mocks.createVoiceRun.mockRejectedValue(new NoResponseError('网络请求超时，请检查连接后重试'));
    vi.useFakeTimers();
    try {
      first.close();
      first.onclose?.();
      await run.stop();
      await vi.advanceTimersByTimeAsync(SPEECH_FLOW_RECONNECT_AFTER_STOP_BUDGET_MS - 1);

      expect(snapshots.some((snapshot) => snapshot.outcome !== null)).toBe(false);

      await vi.advanceTimersByTimeAsync(1);

      await expect(run.result).resolves.toMatchObject({
        outcome: 'succeeded',
        refinedText: '第一句。第二句。',
        detectedLanguage: 'zh',
        wordCount: 3,
        sentences: [{ rawText: '第一句。第二句。', polished: false }],
        // The final version of the delivery is the original text spoken or written.
        transcript: '第一句。第二句。',
      });
      expect(mocks.countWords).toHaveBeenCalledWith('第一句。第二句。');
    } finally {
      vi.useRealTimers();
    }
  });

  it('停止后接续预算耗尽且没有任何稳定文字：按失败收口', async () => {
    const run = makeRun();
    await run.start();
    const first = await readySocket();
    mocks.createVoiceRun.mockRejectedValue(new NoResponseError('网络请求超时，请检查连接后重试'));
    vi.useFakeTimers();
    try {
      first.close();
      first.onclose?.();
      await run.stop();
      await vi.advanceTimersByTimeAsync(SPEECH_FLOW_RECONNECT_AFTER_STOP_BUDGET_MS);

      await expect(run.result).rejects.toBeInstanceOf(NetworkUnavailableError);
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves the local transcript without another grant after throttling', async () => {
    const run = makeRun();
    await run.start();
    const first = await readySocket();
    mocks.audioListener?.({ base64: FRAME });
    mocks.handlers[0]!.onFinal?.({ text: '第一句。', language: 'zh' });
    mocks.createVoiceRun.mockRejectedValueOnce(new ApiError('busy', 429, 'rate_limited'));
    first.close();
    first.onclose?.();
    await run.stop();
    await expect(run.result).resolves.toMatchObject({ refinedText: '第一句。' });
    expect(mocks.createVoiceRun).toHaveBeenCalledTimes(2);
  });

  it('换票遇业务拒绝不接续，当场按对应失败收口', async () => {
    const run = makeRun();
    await run.start();
    const first = await readySocket();
    const expired = new ApiError('expired', 401, 'unauthorized');
    mocks.createVoiceRun.mockRejectedValueOnce(expired);
    first.close();
    first.onclose?.();

    await expect(run.result).rejects.toBe(expired);
    expect(mocks.createVoiceRun).toHaveBeenCalledTimes(2);
  });

  it('录音中供应商流断开：避开失败供应商开新流，先补边界再排空队列，时间戳续接', async () => {
    const run = makeRun();
    await run.start();
    const socket = await readySocket();
    mocks.audioListener?.({ base64: FRAME });
    mocks.handlers[0]!.onFinal?.({ text: '断开前。', startMs: 0, endMs: 600 });
    mocks.handlers[0]!.onError?.(new SpeechError('unavailable', 'closed', true));

    expect(mocks.streams[0]!.abort).toHaveBeenCalled();
    mocks.audioListener?.({ base64: FRAME });

    await vi.waitFor(() => expect(mocks.streams[1]?.sendAudio).toHaveBeenCalledTimes(2));

    expect(mocks.createVoiceRun.mock.calls[1]?.[1]).toBe('soniox');
    const resent = vi
      .mocked(mocks.streams[1]!.sendAudio)
      .mock.calls.map(([frame]) => frame.byteLength);

    expect(resent).toEqual([6_400, 640]);
    // Old stream submitted, 200ms boundary + 20ms audio: New stream timestamp shifted back by 220ms.
    mocks.handlers[1]!.onFinal?.({ text: '接上后。', startMs: 300, endMs: 900 });

    expect(sentJson(socket).at(-1)).toEqual({
      type: 'transcript_final',
      text: '接上后。',
      startMs: 520,
      endMs: 1_120,
    });
    expect(FakeWebSocket.instances).toHaveLength(1);
    await run.cancel();
  });

  it('供应商流接续期间未发送音频超过队列上限：禁止提交残句', async () => {
    const snapshots: VoiceRunSnapshot[] = [];
    mocks.createVoiceRun.mockImplementation(async () => {
      if (mocks.createVoiceRun.mock.calls.length > 1) return new Promise(() => undefined);
      return {
        runId: 'run-1',
        ticket: 'ticket',
        channelPath: '/ws/speech/runs/run-1',
        providerGrant: grant(),
      };
    });
    const run = makeRun((snapshot) => snapshots.push(snapshot));
    await run.start();
    const socket = await readySocket();
    mocks.audioListener?.({ base64: FRAME });
    mocks.handlers[0]!.onFinal?.({ text: '已经识别。' });
    mocks.handlers[0]!.onError?.(new SpeechError('unavailable', 'closed', true));
    mocks.audioListener?.({
      base64: Buffer.alloc(SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS * 32 + 640).toString('base64'),
    });

    expect(mocks.stopAudioCapture).toHaveBeenCalled();
    expect(sentJson(socket).at(-1)).not.toEqual({ type: 'stop' });
    expect(snapshots.at(-1)).toMatchObject({ phase: 'failed' });
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '已经识别。',
        wordCount: 4,
        detectedLanguage: null,
        quality: 'formatted',
      }),
    });

    await expect(run.result).rejects.toThrow();
  });

  it('停止后供应商收尾失败：有稳定文字提示核对，无文字失败', async () => {
    const run = makeRun();
    await run.start();
    const socket = await readySocket();
    vi.mocked(mocks.streams[0]!.finish).mockResolvedValueOnce('timeout');
    mocks.audioListener?.({ base64: FRAME });
    mocks.handlers[0]!.onFinal?.({ text: '收尾前。' });
    await run.stop();
    await vi.waitFor(() => expect(sentJson(socket).at(-1)).not.toEqual({ type: 'stop' }));
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '收尾前。',
        wordCount: 3,
        detectedLanguage: null,
        quality: 'formatted',
      }),
    });

    await expect(run.result).resolves.toMatchObject({ partialAsr: true, refinedText: '收尾前。' });

    const empty = makeRun();
    await empty.start();
    await readySocket(1);
    vi.mocked(mocks.streams[1]!.finish).mockResolvedValueOnce('timeout');
    mocks.audioListener?.({ base64: FRAME });
    await empty.stop();

    await expect(empty.result).rejects.toThrow('语音服务暂时不可用，请重试');
  });
});

/** Next step: Establishing a controllable provider flow. The case study determines when readiness fails; when aborted, it is rejected with a closed response according to the Speech Package semantics. */
function controlledStream(): (error: Error) => void {
  const ready = deferred<void>();
  void ready.promise.catch(() => undefined);
  mocks.connectSpeech.mockImplementationOnce(
    (options: { handlers: SpeechClientPackage.SpeechStreamHandlers }) => {
      const stream: SpeechClientPackage.SpeechStream = {
        supportsAudioProgress: false,
        ready: ready.promise,
        sendAudio: vi.fn(() => true),
        finish: vi.fn().mockResolvedValue('closed'),
        abort: vi.fn(() => ready.reject(new SpeechError('closed', '语音流已结束', false))),
      };
      mocks.handlers.push(options.handlers);
      mocks.streams.push(stream);
      return stream;
    },
  );
  return ready.reject;
}
const reportedBodies = () =>
  mocks.reportClientEvent.mock.calls.map(([, body]) => body as Record<string, unknown>);

describe('实时连接失败回报', () => {
  it('首选建连超时后备用完整识别，单次超时独立上报且整段成功', async () => {
    const rejectFirst = controlledStream();
    const run = makeRun();
    await run.start();
    await readySocket();
    rejectFirst(new SpeechError('connect_timeout', '语音供应商连接超时', true));
    const socket = await readySocket(1);
    mocks.handlers[1]!.onFinal?.({ text: '你好' });
    await run.stop();
    await vi.waitFor(() =>
      expect(socket.sent.map((value) => JSON.parse(String(value)).type)).toContain('stop'),
    );
    socket.onmessage?.({ data: refined('你好') });
    await run.result;
    expect(reportedBodies()).toContainEqual(expect.objectContaining({ reason: 'timeout' }));
    expect(run.asrDiagnostics).toMatchObject({
      realtimeAsrResult: 'succeeded',
      realtimeAsrFailureStep: null,
    });
  });
  it('首条结果前每次建连失败各报一条：供应商取自 grant，原因从错误码映射，幂等键逐次新生成', async () => {
    const rejectFirst = controlledStream();
    const rejectSecond = controlledStream();
    const run = makeRun();
    await run.start();
    await vi.waitFor(() => expect(mocks.connectSpeech).toHaveBeenCalledOnce());
    rejectFirst(new SpeechError('connect_timeout', '语音供应商连接超时', true));
    await vi.waitFor(() => expect(mocks.connectSpeech).toHaveBeenCalledTimes(2));
    rejectSecond(new SpeechError('invalid_grant', '语音供应商拒绝当前凭据', false));

    await expect(run.result).rejects.toThrow('语音服务暂时不可用，请重试');

    await flushPromises();

    expect(mocks.reportClientEvent).toHaveBeenCalledTimes(2);
    for (const [accessToken, body] of mocks.reportClientEvent.mock.calls) {
      expect(accessToken).toBe('a'.repeat(32));
      expect(CLIENT_EVENT_SPEECH_CONNECT_FAILED_BODY_SCHEMA.safeParse(body).success).toBe(true);
    }
    const envelope = {
      name: 'speech_connect_failed',
      platform: 'ios',
      clientVersion: '1.2.1',
      speechProvider: 'soniox',
    };

    expect(reportedBodies()).toEqual([
      { eventId: expect.any(String), ...envelope, reason: 'timeout' },
      {
        eventId: expect.any(String),
        ...envelope,
        speechProvider: 'bailian',
        reason: 'authentication_failed',
      },
    ]);
    expect(reportedBodies()[0]!.eventId).not.toBe(reportedBodies()[1]!.eventId);
  });

  it.each([
    ['connect_timeout', 'timeout'],
    ['invalid_grant', 'authentication_failed'],
    ['unauthorized', 'authentication_failed'],
    ['rate_limited', 'service_unavailable'],
    ['unavailable', 'service_unavailable'],
    ['closed', 'service_unavailable'],
    ['grant_unsupported', 'unknown'],
    ['invalid_config', 'unknown'],
    [null, 'unknown'],
  ] as const)('建连拒绝 %s 映射为 %s', async (code, reason) => {
    const reject = controlledStream();
    const run = makeRun();
    await run.start();
    await vi.waitFor(() => expect(mocks.connectSpeech).toHaveBeenCalledOnce());
    reject(code ? new SpeechError(code, 'diagnostic only', true) : new Error('socket failed'));
    await vi.waitFor(() => expect(mocks.reportClientEvent).toHaveBeenCalledOnce());

    expect(reportedBodies()[0]).toMatchObject({ speechProvider: 'soniox', reason });
    await run.cancel();
    await flushPromises();

    expect(mocks.reportClientEvent).toHaveBeenCalledOnce();
  });

  it.each([
    { scenario: '没有发出音频帧', audioSent: false },
    { scenario: '已经发出音频帧', audioSent: true },
  ])(
    'ready 后任何结果前被拒（$scenario）：Soniox 开 socket 即 ready，凭据被拒晚于首帧才到，报 authentication_failed',
    async ({ audioSent }) => {
      const run = makeRun();
      await run.start();
      await readySocket();
      if (audioSent) {
        mocks.audioListener?.({ base64: FRAME });
        expect(mocks.streams[0]!.sendAudio).toHaveBeenCalled();
      }
      mocks.handlers[0]!.onError?.(
        new SpeechError('invalid_grant', '语音供应商拒绝当前凭据', false),
      );
      await vi.waitFor(() => expect(mocks.reportClientEvent).toHaveBeenCalledOnce());

      expect(reportedBodies()[0]).toMatchObject({
        speechProvider: 'soniox',
        reason: 'authentication_failed',
      });
      await run.cancel();
      await flushPromises();

      expect(mocks.reportClientEvent).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ['partial', () => mocks.handlers[0]!.onPartial?.({ text: '你' })],
    ['final', () => mocks.handlers[0]!.onFinal?.({ text: '你好。' })],
    ['progress', () => mocks.handlers[0]!.onAudioProgress?.({ processedAudioMs: 20 })],
  ] as const)(
    '收到首条 %s 后断流不回报；接续开的新流在任何结果前失败则按新尝试各报一条',
    async (_signal, respond) => {
      const run = makeRun();
      await run.start();
      await readySocket();
      mocks.audioListener?.({ base64: FRAME });
      respond();
      const rejectReconnect = controlledStream();
      mocks.handlers[0]!.onError?.(new SpeechError('unavailable', 'closed', true));
      await vi.waitFor(() => expect(mocks.connectSpeech).toHaveBeenCalledTimes(2));
      await flushPromises();

      expect(mocks.reportClientEvent).not.toHaveBeenCalled();

      rejectReconnect(new SpeechError('connect_timeout', '语音供应商连接超时', true));
      await vi.waitFor(() => expect(mocks.reportClientEvent).toHaveBeenCalledOnce());

      expect(reportedBodies()[0]).toMatchObject({ speechProvider: 'soniox', reason: 'timeout' });
      await run.cancel();
    },
  );

  it.each([
    {
      label: 'Pressay 文本通道 ready 前断开',
      recording: false,
      act: async (_reject: (error: Error) => void, run: VoiceRun) => {
        FakeWebSocket.instances[0]!.onerror?.();
        await expect(run.result).rejects.toBeInstanceOf(NetworkUnavailableError);
      },
    },
    // When transitioning to file preservation, the run did not complete, and the flow in the construction link was simply terminated: Unsettled does not equal this current flow.
    {
      label: 'Pressay 文本通道 ready 前断开、录音转入文件保全',
      recording: true,
      act: async (_reject: (error: Error) => void, run: VoiceRun) => {
        FakeWebSocket.instances[0]!.onerror?.();
        await flushPromises();
        expect(mocks.streams[0]!.abort).toHaveBeenCalled();
        await run.cancel();
      },
    },
    {
      label: '用户取消建连中的流',
      recording: false,
      act: async (_reject: (error: Error) => void, run: VoiceRun) => {
        await run.cancel();
        await expect(run.result).rejects.toBeInstanceOf(VoiceRunCancelledError);
      },
    },
    {
      label: '首条结果前编码故障',
      recording: false,
      act: async (reject: (error: Error) => void, run: VoiceRun) => {
        reject(new SpeechError('audio_encoding_failed', '音频编码失败', false));
        await expect(run.result).rejects.toBeInstanceOf(AudioEncodingError);
      },
    },
  ])('$label 不回报', async ({ recording, act }) => {
    const reject = controlledStream();
    const run = makeRun(
      undefined,
      false,
      undefined,
      recording ? { recording: recordingForRun(), fileRecoveryEnabled: true } : {},
    );
    await run.start();
    await vi.waitFor(() => expect(mocks.connectSpeech).toHaveBeenCalledOnce());
    await act(reject, run);
    await flushPromises();

    expect(mocks.reportClientEvent).not.toHaveBeenCalled();
    expect(mocks.connectSpeech).toHaveBeenCalledOnce();
  });

  it.each([
    { label: '回报请求被拒', report: () => Promise.reject(new Error('offline')) },
    {
      label: '回报同步抛错',
      report: () => {
        throw new Error('boom');
      },
    },
    { label: '回报永不返回', report: () => new Promise<void>(() => undefined) },
  ])('$label：失败被吞掉，备用换发照常且不等它', async ({ report }) => {
    mocks.reportClientEvent.mockImplementation(report);
    const reject = controlledStream();
    const snapshots: VoiceRunSnapshot[] = [];
    const run = makeRun((snapshot) => snapshots.push(snapshot));
    await run.start();
    await vi.waitFor(() => expect(mocks.connectSpeech).toHaveBeenCalledOnce());
    reject(new SpeechError('unavailable', '语音供应商连接失败', true));
    await readySocket(1);

    expect(mocks.reportClientEvent).toHaveBeenCalledOnce();
    expect(mocks.createVoiceRun).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      'soniox',
      false,
      undefined,
      true,
      true,
      undefined,
    );
    expect(snapshots.at(-1)?.serverRunId).toBe('run-2');
    expect(snapshots.some((snapshot) => snapshot.phase === 'failed')).toBe(false);

    await run.cancel();

    await expect(run.result).rejects.toBeInstanceOf(VoiceRunCancelledError);
  });
});

function recordingForRun() {
  const recording = new RecordingSession(
    { token: 'token', current: () => true, hints: [] },
    'dictation',
  );
  vi.spyOn(recording, 'begin').mockImplementation(async () => {
    recording.enabled = true;
  });
  vi.spyOn(recording, 'seal').mockResolvedValue({
    version: 1,
    id: recording.id,
    createdAt: new Date().toISOString(),
    mode: 'dictation',
    state: 'sealed',
    sampleCount: 16000,
  });
  vi.spyOn(recording, 'recover').mockResolvedValue({
    version: 1,
    id: recording.id,
    createdAt: new Date().toISOString(),
    mode: 'dictation',
    state: 'recovered',
    sampleCount: 16000,
    taskId: '22222222-2222-4222-8222-222222222222',
    recoveredText: '完整文件原文',
  });
  vi.spyOn(recording, 'cancelRecovery').mockResolvedValue();
  vi.spyOn(recording, 'cancel').mockResolvedValue();
  vi.spyOn(recording, 'abort').mockResolvedValue();
  vi.spyOn(recording, 'finish').mockResolvedValue();
  return recording;
}
describe('移动端完整录音恢复', () => {
  it('uses the completed file result without opening another socket', async () => {
    const recording = recordingForRun();
    mocks.createVoiceRun.mockRejectedValueOnce(
      new ApiError('quota exhausted', 429, 'quota_exhausted'),
    );
    mocks.createFileVoiceRun.mockResolvedValue({
      runId: 'file-run',
      providerGrant: null,
      fileResult: {
        type: 'refined',
        refinedText: '不要转账五千。',
        wordCount: 6,
        detectedLanguage: 'zh',
        quality: 'formatted',
      },
    });
    const run = makeRun(() => {}, false, undefined, { recording, fileRecoveryEnabled: true });
    await run.start();
    await run.stop();
    await expect(run.result).resolves.toMatchObject({
      runId: 'file-run',
      refinedText: '不要转账五千。',
    });
    expect(mocks.createFileVoiceRun.mock.calls[0]?.[4]).toMatchObject({ mode: 'dictation' });
    expect(FakeWebSocket.instances).toHaveLength(0);
  });
  it('额度备用停录后直接识别，再进入文字通道，终态撤销提示', async () => {
    const snapshots: VoiceRunSnapshot[] = [];
    const recording = recordingForRun();
    mocks.createVoiceRun.mockRejectedValueOnce(
      new ApiError('quota exhausted', 429, 'quota_exhausted'),
    );
    mocks.createFileVoiceRun.mockResolvedValue({
      runId: 'file-run',
      channelPath: '/ws/speech/runs/file-run',
      ticket: 'ticket',
      providerGrant: null,
    });
    const run = makeRun((snapshot) => snapshots.push(snapshot), false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    await run.start();

    expect(snapshots.at(-1)?.speechFallback).toBeUndefined();
    expect(mocks.connectSpeech).not.toHaveBeenCalled();
    expect(recording.recover).not.toHaveBeenCalled();
    expect(snapshots.at(-1)?.deliveryWait).toBeUndefined();
    const beforeStop = Date.now();
    await run.stop();
    const wait = snapshots.at(-1)?.deliveryWait;
    expect(wait?.quota).toBe(true);
    expect(wait?.deadlineMs).toBeGreaterThanOrEqual(beforeStop + 3000);
    expect(wait?.deadlineMs).toBeLessThanOrEqual(Date.now() + 3000);
    const socket = await readySocket();

    expect(snapshots.at(-1)?.speechFallback).toBeFalsy();
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '成稿',
        wordCount: 2,
        detectedLanguage: 'zh',
        quality: 'formatted',
      }),
    });

    await expect(run.result).resolves.toMatchObject({ runId: 'file-run', refinedText: '成稿' });
    expect(snapshots.at(-1)?.speechFallback).toBeUndefined();
    expect(snapshots.at(-1)?.deliveryWait).toEqual(wait);
    expect(snapshots.at(-1)?.quotaBackup).toBeUndefined();
  });
  it('实时令牌被拒后，确认可备用便继续录音，无需再次领票', async () => {
    const snapshots: VoiceRunSnapshot[] = [];
    const recording = recordingForRun();
    mocks.createVoiceRun.mockRejectedValueOnce(
      new ApiError('quota exhausted', 429, 'quota_exhausted'),
    );
    mocks.getMe.mockResolvedValueOnce({ speechFileCapabilities: { enabled: true } });
    const run = makeRun((snapshot) => snapshots.push(snapshot), false, undefined, { recording });
    await run.start();
    await vi.waitFor(() => expect(mocks.getMe).toHaveBeenCalledOnce());

    expect(mocks.createVoiceRun).toHaveBeenCalledOnce();

    await run.stop();

    expect(snapshots.some((snapshot) => snapshot.speechFallback && snapshot.quotaBackup)).toBe(
      false,
    );
    expect(mocks.connectSpeech).not.toHaveBeenCalled();
    await run.cancel();
  });

  it('本机录音创建失败立即停麦并结束，不留下没有停止计时的采音', async () => {
    const recording = recordingForRun();
    vi.mocked(recording.begin).mockRejectedValueOnce(new Error('disk full'));
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });

    await expect(run.start()).rejects.toThrow('disk full');
    await expect(run.result).rejects.toThrow();
    expect(mocks.stopAudioCapture).toHaveBeenCalled();
    expect(mocks.createFileVoiceRun).not.toHaveBeenCalled();
  });
  it('断流丢失指令否定词且不能文件恢复时，重连后禁止把剩余部分当作完整指令交付', async () => {
    const run = makeRun(undefined, false, undefined, {
      mode: 'command',
      fileRecoveryEnabled: false,
    });
    await run.start();
    const socket = await readySocket();
    for (let i = 0; i < 50; ++i) mocks.audioListener?.({ base64: FRAME });
    mocks.handlers[0]!.onPartial?.({ text: '不要' });
    mocks.handlers[0]!.onError?.(new SpeechError('unavailable', 'closed', true));
    for (let i = 0; i < 50; ++i) mocks.audioListener?.({ base64: FRAME });
    await vi.waitFor(() => expect(mocks.streams[1]?.sendAudio).toHaveBeenCalled());
    mocks.handlers[1]!.onFinal?.({ text: '删除价格' });
    await run.stop();
    await expect(run.result).rejects.toThrow();
    expect(sentJson(socket).some((frame) => frame.type === 'stop')).toBe(false);
    expect(mocks.streams[1]!.finish).not.toHaveBeenCalled();
  });

  it('接续回执丢失后换节点得到不可回放的 403，放弃接续并仅在封口后整段恢复', async () => {
    const recording = recordingForRun();
    mocks.createFileVoiceRun.mockResolvedValue({
      runId: 'file-run',
      channelPath: '/ws/speech/runs/file-run',
      ticket: 'ticket',
      providerGrant: null,
    });
    const run = makeRun(undefined, false, undefined, { recording, fileRecoveryEnabled: true });
    await run.start();
    const socket = await readySocket();
    mocks.audioListener?.({ base64: FRAME });
    mocks.createVoiceRun.mockRejectedValueOnce(new ApiError('no replay', 403, 'forbidden'));
    socket.close();
    socket.onclose?.();
    await vi.waitFor(() => expect(mocks.createVoiceRun).toHaveBeenCalledTimes(2));
    await flushPromises();
    expect(recording.recover).not.toHaveBeenCalled();
    await run.stop();
    const file = await readySocket(1);
    file.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '完整文件原文',
        wordCount: 3,
        detectedLanguage: null,
        quality: 'formatted',
      }),
    });
    await expect(run.result).resolves.toMatchObject({
      runId: 'file-run',
      refinedText: '完整文件原文',
    });
    expect(vi.mocked(recording.recover).mock.calls.map(([deferred]) => deferred)).toEqual([
      true,
      undefined,
    ]);
    expect(mocks.createFileVoiceRun).toHaveBeenCalledOnce();
    expect(mocks.createVoiceRun).toHaveBeenCalledTimes(2);
  });

  it('换票收到强制升级时立即失败，即使有录音也不进入文件恢复', async () => {
    const recording = recordingForRun();
    const run = makeRun(undefined, false, undefined, { recording, fileRecoveryEnabled: true });
    await run.start();
    const socket = await readySocket();
    const denied = new ApiError('upgrade', 403, 'client_unsupported', false);
    mocks.createVoiceRun.mockRejectedValueOnce(denied);
    socket.close();
    socket.onclose?.();
    await expect(run.result).rejects.toBe(denied);
    expect(recording.recover).not.toHaveBeenCalled();
  });

  it('录音中供应商流断开且可文件恢复：先换票重连保住实时预览，停止后因已知缺口整段文件恢复', async () => {
    const recording = recordingForRun();
    mocks.createFileVoiceRun.mockResolvedValue({
      runId: 'file-run',
      channelPath: '/ws/speech/runs/file-run',
      ticket: 'ticket',
      providerGrant: null,
    });
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    await run.start();
    const old = await readySocket();
    mocks.audioListener?.({ base64: FRAME });
    mocks.handlers[0]!.onFinal?.({ text: '断开前。' });
    mocks.handlers[0]!.onError?.(new SpeechError('unavailable', 'offline', true));

    // The run keeps listening and reconnects instead of withdrawing to the file right away.
    expect(recording.recover).not.toHaveBeenCalled();
    expect(mocks.stopAudioCapture).not.toHaveBeenCalled();
    mocks.audioListener?.({ base64: FRAME });
    await vi.waitFor(() => expect(mocks.connectSpeech).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(mocks.streams[1]?.sendAudio).toHaveBeenCalled());
    mocks.handlers[1]!.onFinal?.({ text: '接上后。' });
    expect(sentJson(old).at(-1)).toMatchObject({ type: 'transcript_final', text: '接上后。' });

    await run.stop();
    // The old stream lost audio it never finalized: the whole recording is transcribed instead.
    expect(mocks.streams[1]!.finish).not.toHaveBeenCalled();
    const file = await readySocket(1);
    file.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '完整文件原文',
        wordCount: 3,
        detectedLanguage: null,
        quality: 'formatted',
      }),
    });

    await expect(run.result).resolves.toMatchObject({
      runId: 'file-run',
      refinedText: '完整文件原文',
    });
    expect(recording.recover).toHaveBeenCalled();
  });

  it('可文件恢复时断网超过实时队列上限：不停录也不失败，停止后整段文件恢复', async () => {
    const recording = recordingForRun();
    mocks.createVoiceRun.mockImplementation(async () => {
      if (mocks.createVoiceRun.mock.calls.length > 1) return new Promise(() => undefined);
      return {
        runId: 'run-1',
        ticket: 'ticket',
        channelPath: '/ws/speech/runs/run-1',
        providerGrant: grant(),
      };
    });
    mocks.createFileVoiceRun.mockResolvedValue({
      runId: 'file-run',
      channelPath: '/ws/speech/runs/file-run',
      ticket: 'ticket',
      providerGrant: null,
    });
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    await run.start();
    await readySocket();
    mocks.audioListener?.({ base64: FRAME });
    mocks.handlers[0]!.onFinal?.({ text: '断开前。' });
    mocks.handlers[0]!.onError?.(new SpeechError('unavailable', 'offline', true));
    mocks.audioListener?.({
      base64: Buffer.alloc(SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS * 32 + 640).toString('base64'),
    });
    mocks.audioListener?.({ base64: FRAME });

    // Offline longer than the realtime queue holds: capture keeps going, like Typeless.
    expect(mocks.stopAudioCapture).not.toHaveBeenCalled();
    expect(recording.recover).not.toHaveBeenCalled();

    await run.stop();
    const file = await readySocket(1);
    file.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '完整文件原文',
        wordCount: 3,
        detectedLanguage: null,
        quality: 'formatted',
      }),
    });

    await expect(run.result).resolves.toMatchObject({
      runId: 'file-run',
      refinedText: '完整文件原文',
    });
    expect(recording.recover).toHaveBeenCalled();
  });

  it('首帧前供应商流断开且可文件恢复：重连后没有缺口，停止照常由实时收尾，不启动文件', async () => {
    const recording = recordingForRun();
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    await run.start();
    const socket = await readySocket();
    mocks.handlers[0]!.onError?.(new SpeechError('unavailable', 'offline', true));
    mocks.audioListener?.({ base64: FRAME });
    await vi.waitFor(() => expect(mocks.streams[1]?.sendAudio).toHaveBeenCalled());
    mocks.handlers[1]!.onFinal?.({ text: '完整实时。' });

    await run.stop();
    await vi.waitFor(() => expect(mocks.streams[1]!.finish).toHaveBeenCalled());
    await vi.waitFor(() => expect(sentJson(socket).at(-1)).toEqual({ type: 'stop' }));
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '完整实时。',
        wordCount: 2,
        detectedLanguage: null,
        quality: 'formatted',
      }),
    });

    await expect(run.result).resolves.toMatchObject({ refinedText: '完整实时。' });
    expect(recording.recover).not.toHaveBeenCalled();
  });

  it.each(['audio_encoding_failed'] as const)(
    '%s 后继续保全，停止后整段恢复；旧通道迟到终态不能交付',
    async (code) => {
      const recording = recordingForRun();
      mocks.createFileVoiceRun.mockResolvedValue({
        runId: 'file-run',
        channelPath: '/ws/speech/runs/file-run',
        ticket: 'ticket',
        providerGrant: null,
      });
      const run = makeRun(() => undefined, false, undefined, {
        recording,
        fileRecoveryEnabled: true,
      });
      await run.start();
      const old = await readySocket();
      mocks.handlers[0]!.onError?.(new SpeechError(code, 'offline', true));

      expect(recording.recover).not.toHaveBeenCalled();
      expect(mocks.stopAudioCapture).not.toHaveBeenCalled();
      await run.stop();
      const file = await readySocket(1);
      old.onmessage?.({
        data: JSON.stringify({
          type: 'refined',
          refinedText: '旧的局部文字',
          wordCount: 1,
          detectedLanguage: null,
          quality: 'formatted',
        }),
      });
      file.onmessage?.({
        data: JSON.stringify({
          type: 'refined',
          refinedText: '完整文件原文',
          wordCount: 3,
          detectedLanguage: null,
          quality: 'formatted',
        }),
      });

      await expect(run.result).resolves.toMatchObject({
        runId: 'file-run',
        refinedText: '完整文件原文',
      });
      expect(recording.recover).toHaveBeenCalledTimes(2);
      expect(mocks.connectSpeech).toHaveBeenCalledTimes(1);
    },
  );
  it.each([
    new Error('file recovery failed'),
    new ApiError('upstream failed', 503, 'upstream_unavailable'),
  ])('编码失败后的文件恢复仍失败时保留编码根因：%s', async (failure) => {
    const recording = recordingForRun();
    vi.mocked(recording.recover).mockRejectedValueOnce(failure);
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    await run.start();
    await readySocket();
    mocks.handlers[0]!.onError?.(new SpeechError('audio_encoding_failed', '音频编码失败', false));
    await run.stop();

    await expect(run.result).rejects.toBeInstanceOf(AudioEncodingError);
    expect(recording.recover).toHaveBeenCalledOnce();
  });
  it('成功实时识别只保存录音，不启动文件上传', async () => {
    const recording = recordingForRun();
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    await run.start();
    const socket = await readySocket();
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '正常文字',
        wordCount: 2,
        detectedLanguage: null,
        quality: 'formatted',
      }),
    });

    await expect(run.result).resolves.toMatchObject({ refinedText: '正常文字' });
    expect(recording.recover).not.toHaveBeenCalled();
    expect(recording.finish).toHaveBeenCalledOnce();
  });
  it('文件文字已保存也不能吞掉明确的会话失效', async () => {
    const recording = recordingForRun();
    mocks.createFileVoiceRun.mockRejectedValueOnce(new ApiError('expired', 401, 'unauthorized'));
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    await run.start();
    await readySocket();
    mocks.audioListener?.({ base64: FRAME });
    mocks.handlers[0]!.onError?.(new SpeechError('unavailable', 'offline', true));
    await run.stop();

    await expect(run.result).rejects.toMatchObject({ action: 'reauth' });
  });
  it('完整文字已保全但整理换票失败，口述沿全文原文退路交付', async () => {
    const recording = recordingForRun();
    mocks.createFileVoiceRun.mockRejectedValueOnce(new Error('ticket offline'));
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    await run.start();
    await readySocket();
    mocks.audioListener?.({ base64: FRAME });
    mocks.handlers[0]!.onError?.(new SpeechError('unavailable', 'offline', true));
    await run.stop();
    // Whole file recognition wins: The spoken text is the entire file, not a half-final version left by the real-time branch.
    await expect(run.result).resolves.toMatchObject({
      refinedText: '完整文件原文',
      transcript: '完整文件原文',
    });
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
async function flushPromises() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}

describe('移动端网络降级竞速', () => {
  it('分段文件恢复失败时保留临时尾部并标记核对', async () => {
    const recording = recordingForRun();
    vi.mocked(recording.recover).mockRejectedValue(new Error('network lost'));
    mocks.createVoiceRun.mockResolvedValueOnce({
      runId: 'segmented-run',
      ticket: 'new-ticket',
      channelPath: '/ws/speech/runs/segmented-run',
      providerGrant: grant(),
      flow: 'segmented',
    });
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    const outcome = expect(run.result).resolves.toMatchObject({
      refinedText: '稳定原文临时尾部',
      partialAsr: true,
    });
    await run.start();
    await readySocket();
    await vi.waitFor(() => expect(mocks.streams).toHaveLength(1));
    mocks.handlers[0]?.onPartial?.({ text: '旧临时结果' });
    mocks.handlers[0]?.onFinal?.({ text: '稳定原文' });
    mocks.handlers[0]?.onPartial?.({ text: '临时尾部' });
    Object.assign(mocks.streams[0]!, { supportsAudioProgress: true });
    mocks.audioListener?.({ base64: Buffer.alloc(640 * 450).toString('base64') });
    mocks.handlers[0]?.onAudioProgress?.({ processedAudioMs: 200 });
    vi.mocked(mocks.streams[0]!.finish).mockResolvedValueOnce('timeout');
    await run.stop();
    await outcome;
  });

  it('waits three seconds, then offers a single cancellable retry at the common deadline', async () => {
    const recording = recordingForRun();
    const snapshots: VoiceRunSnapshot[] = [];
    vi.spyOn(recording, 'prepareRetry').mockResolvedValue(true);
    vi.mocked(recording.recover).mockImplementation(() => new Promise(() => {}));
    const run = makeRun((snapshot) => snapshots.push(snapshot), false, undefined, {
      recording,
      fileRecoveryEnabled: true,
      inPlaceRetry: true,
    });
    const outcome = expect(run.result).rejects.toThrow();
    await run.start();
    await readySocket();
    mocks.audioListener?.({ base64: FRAME });
    vi.mocked(mocks.streams[0]!.finish).mockReturnValue(new Promise(() => {}));
    vi.useFakeTimers();
    try {
      await run.stop();
      await vi.advanceTimersByTimeAsync(2999);
      expect(recording.recover).toHaveBeenCalledOnce();
      expect(snapshots.some((item) => item.speechFallback)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(snapshots.at(-1)?.speechFallback).toBe(true);
      await vi.advanceTimersByTimeAsync(12000);
      expect(snapshots.at(-1)?.retryState).toBe('ready');
      expect(recording.cancelRecovery).toHaveBeenCalledOnce();
      void run.retryFile();
      void run.retryFile();
      await vi.advanceTimersByTimeAsync(180000);
      expect(recording.recover).toHaveBeenCalledTimes(2);
      expect(snapshots.at(-1)?.retryState).toBe('running');
      expect(mocks.connectSpeech).toHaveBeenCalledOnce();
      await run.cancel();
      await outcome;
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([0, 1, 2, 3])('停止时落后 %i × 3000ms', async (gap) => {
    const recording = recordingForRun();
    const snapshots: VoiceRunSnapshot[] = [];
    const run = makeRun((snapshot) => snapshots.push(snapshot), false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    await run.start();
    await readySocket();
    const stream = mocks.streams[0]!;
    Object.assign(stream, { supportsAudioProgress: true });
    mocks.audioListener?.({ base64: Buffer.alloc(640 * 450).toString('base64') });
    mocks.handlers[0]?.onAudioProgress?.({ processedAudioMs: 200 + (3 - gap) * 3_000 });
    await run.stop();
    await flushPromises();

    expect(recording.recover).toHaveBeenCalledTimes(0);
    expect(stream.finish).toHaveBeenCalledTimes(1);
    expect(snapshots.some((snapshot) => snapshot.speechFallback)).toBe(false);
    expect(snapshots.some((snapshot) => snapshot.quotaBackup)).toBe(false);

    await run.cancel();

    expect(snapshots.at(-1)?.speechFallback).toBeUndefined();
  });

  it.each([
    [3_200, 0],
    [64_000, 2_000 - 1 / 16],
    [64_000, 2_000],
    [32_320, 2_000 - 1 / 16],
    [32_320, 2_000],
    [32_320, 2_020],
    [65_536, 3_800],
    [38_080, 1_960],
    [98_880, 5_920],
    [96_000, 2_000 + 1 / 16],
    [96_000, 2_000],
    [96_000, 2_000 - 1 / 16],
    [144_000, 3_000 + 1 / 16],
    [144_000, 3_000],
    [144_000, 3_000 - 1 / 16],
  ])('%i 个样本、进度 %f ms 不提前切换', async (samples, processedMs) => {
    const recording = recordingForRun();
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    await run.start();
    await readySocket();
    const stream = mocks.streams[0]!;
    Object.assign(stream, { supportsAudioProgress: true });
    mocks.audioListener?.({ base64: Buffer.alloc(samples * 2).toString('base64') });
    mocks.handlers[0]?.onAudioProgress?.({ processedAudioMs: 200 + processedMs });
    await run.stop();
    await flushPromises();

    expect(recording.recover).toHaveBeenCalledTimes(0);
    expect(stream.finish).toHaveBeenCalledTimes(1);
    await run.cancel();
  });

  it.each(['realtime', 'file', 'file-error', 'realtime-error', 'empty-file'] as const)(
    '到达阈值后并行等待：%s',
    async (outcome) => {
      const recording = recordingForRun();
      const final = deferred<'finalized'>();
      const file = deferred<Awaited<ReturnType<RecordingSession['recover']>>>();
      vi.mocked(recording.recover).mockImplementationOnce(() => file.promise);
      const run = makeRun(() => undefined, false, undefined, {
        recording,
        fileRecoveryEnabled: true,
      });
      await run.start();
      const old = await readySocket();
      vi.mocked(mocks.streams[0]!.finish).mockReturnValue(final.promise);
      vi.useFakeTimers();
      try {
        await run.stop();

        expect(mocks.streams[0]!.finish).toHaveBeenCalledWith(15_000);

        await vi.advanceTimersByTimeAsync(999);

        expect(recording.recover).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(1);

        expect(recording.recover).toHaveBeenCalledOnce();
        expect(mocks.streams[0]!.abort).not.toHaveBeenCalled();
        if (outcome === 'realtime-error') {
          mocks.handlers[0]!.onError?.(new SpeechError('unavailable', 'offline', true));
          expect(recording.recover).toHaveBeenCalledOnce();
        }
        if (outcome === 'file-error') {
          file.reject(new Error('offline'));
          await flushPromises();
        }
        if (outcome === 'empty-file') {
          file.resolve({
            version: 1,
            id: recording.id,
            createdAt: '',
            mode: 'dictation',
            state: 'recovered',
            sampleCount: 16000,
            noSpeech: true,
          });
          await flushPromises();
          expect(mocks.streams[0]!.abort).not.toHaveBeenCalled();
        }
        if (['realtime', 'file-error', 'empty-file'].includes(outcome)) {
          mocks.handlers[0]!.onFinal?.({ text: '实时全文' });
          final.resolve('finalized');
          await flushPromises();
          expect(recording.cancelRecovery).toHaveBeenCalledOnce();
          old.onmessage?.({
            data: JSON.stringify({
              type: 'refined',
              refinedText: '实时全文',
              wordCount: 2,
              detectedLanguage: null,
              quality: 'formatted',
            }),
          });
          await expect(run.result).resolves.toMatchObject({ refinedText: '实时全文' });
          file.resolve({
            version: 1,
            id: recording.id,
            createdAt: '',
            mode: 'dictation',
            state: 'recovered',
            sampleCount: 16000,
            taskId: 'task',
            recoveredText: '迟到文件',
          });
          await flushPromises();
          expect(mocks.createFileVoiceRun).not.toHaveBeenCalled();
        } else {
          mocks.createFileVoiceRun.mockResolvedValue({
            runId: 'file-run',
            channelPath: '/ws/speech/runs/file-run',
            ticket: 'ticket',
          });
          file.resolve({
            version: 1,
            id: recording.id,
            createdAt: '',
            mode: 'dictation',
            state: 'recovered',
            sampleCount: 16000,
            taskId: 'task',
            recoveredText: '文件全文',
          });
          await flushPromises();
          expect(mocks.streams[0]!.abort).toHaveBeenCalledOnce();
          final.resolve('finalized');
          await flushPromises();
          const socket = await readySocket(1);
          socket.onmessage?.({
            data: JSON.stringify({
              type: 'refined',
              refinedText: '文件全文',
              wordCount: 2,
              detectedLanguage: null,
              quality: 'formatted',
            }),
          });
          await expect(run.result).resolves.toMatchObject({ refinedText: '文件全文' });
          expect(recording.recover).toHaveBeenCalledTimes(2);
        }
      } finally {
        await run.cancel();
        vi.useRealTimers();
      }
    },
  );
});

describe('文件文字整理的独立入口（历史页主动重试）', () => {
  const TASK_ID = '55555555-5555-4555-8555-555555555555';
  const config = {
    mode: 'dictation' as const,
    outputLanguage: 'auto' as const,
    displayLocale: 'zh-CN' as const,
    spokenLanguages: ['zh', 'en'],
    vocabulary: [],
  };
  const input = (extra: Partial<Parameters<typeof refineFileTranscript>[0]> = {}) => ({
    token: 'a'.repeat(32),
    requestId: `${TASK_ID}-text`,
    fileTaskId: TASK_ID,
    fileTranscript: '嗯明天下午三点开会',
    config,
    current: () => true,
    ...extra,
  });
  const ticket = () =>
    mocks.createFileVoiceRun.mockResolvedValue({
      runId: 'run-file',
      ticket: 'ticket',
      channelPath: '/ws/speech/runs/run-file',
      providerGrant: null,
    });
  const socketOf = async () => {
    await vi.waitFor(() => expect(FakeWebSocket.instances.length).toBe(1));
    return FakeWebSocket.instances[0]!;
  };
  const receive = (socket: FakeWebSocket, message: unknown) =>
    socket.onmessage?.({ data: JSON.stringify(message) });

  it('只领取文字整理通道：带 fileTaskId 与整段识别文字领票，连上后 start、就绪即 stop，取回成稿与字数；不申请实时 ASR、不采音', async () => {
    ticket();
    const pending = refineFileTranscript(input());
    const socket = await socketOf();

    expect(mocks.createFileVoiceRun).toHaveBeenCalledExactlyOnceWith(
      'a'.repeat(32),
      `${TASK_ID}-text`,
      TASK_ID,
      '嗯明天下午三点开会',
    );
    expect(socket.url).toBe('wss://pressay.test/ws/speech/runs/run-file');
    expect(socket.options?.headers).toEqual({ 'X-DF-Client': 'pressay-ios/1.2.1' });
    socket.open();

    expect(socket.sent.map((value) => JSON.parse(String(value)))).toEqual([
      { type: 'start', config },
    ]);
    receive(socket, { type: 'ready' });

    expect(JSON.parse(String(socket.sent.at(-1)))).toEqual({ type: 'stop' });
    receive(socket, { type: 'refining' });
    receive(socket, {
      type: 'refined',
      refinedText: '明天下午三点开会。',
      wordCount: 8,
      detectedLanguage: 'zh',
      quality: 'formatted',
    });

    await expect(pending).resolves.toEqual({
      refinedText: '明天下午三点开会。',
      wordCount: 8,
      detectedLanguage: 'zh',
    });
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    expect(mocks.createVoiceRun).not.toHaveBeenCalled();
    expect(mocks.connectSpeech).not.toHaveBeenCalled();
    expect(mocks.startAudioCapture).not.toHaveBeenCalled();
  });

  it('领票失败保留结构化错误（额度、会话等照常映射）；没有回应归为网络断开', async () => {
    mocks.createFileVoiceRun.mockRejectedValueOnce(new ApiError('quota', 403, 'quota_exhausted'));

    await expect(refineFileTranscript(input())).rejects.toMatchObject({ code: 'quota_exhausted' });
    mocks.createFileVoiceRun.mockRejectedValueOnce(
      new NoResponseError('网络请求超时，请检查连接后重试'),
    );

    await expect(refineFileTranscript(input())).rejects.toBeInstanceOf(NetworkUnavailableError);
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it.each([
    [
      '通道报错',
      (socket: FakeWebSocket) =>
        receive(socket, {
          type: 'error',
          reason: 'upstream_unavailable',
          message: 'x',
          retryable: false,
        }),
    ],
    [
      '模型硬失败后的原话恢复（等于没有整理）',
      (socket: FakeWebSocket) =>
        receive(socket, {
          type: 'refined',
          refinedText: '嗯明天下午三点开会',
          wordCount: 8,
          detectedLanguage: null,
          quality: 'raw_recovery',
        }),
    ],
    ['通道在成稿前断开', (socket: FakeWebSocket) => socket.onclose?.()],
  ] as const)('整理失败即抛错，不给出成稿：%s', async (_name, break_) => {
    ticket();
    const pending = refineFileTranscript(input());
    const socket = await socketOf();
    socket.open();
    receive(socket, { type: 'ready' });
    break_(socket);

    await expect(pending).rejects.toBeInstanceOf(Error);
  });

  it('整理超时按服务故障收口', async () => {
    ticket();
    vi.useFakeTimers();
    try {
      const pending = refineFileTranscript(input());
      const rejected = expect(pending).rejects.toThrow('语音服务暂时不可用，请重试');
      await vi.advanceTimersByTimeAsync(0);
      const socket = FakeWebSocket.instances[0]!;
      socket.open();
      receive(socket, { type: 'ready' });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      await rejected;

      expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    } finally {
      vi.useRealTimers();
    }
  });

  it('中止或账户换代即收口：发 cancel、关通道，迟到的成稿不再交回', async () => {
    ticket();
    const abort = new AbortController();
    const pending = refineFileTranscript(input({ signal: abort.signal }));
    const rejected = expect(pending).rejects.toBeInstanceOf(VoiceRunCancelledError);
    const socket = await socketOf();
    socket.open();
    receive(socket, { type: 'ready' });
    abort.abort();
    await rejected;

    expect(JSON.parse(String(socket.sent.at(-1)))).toEqual({ type: 'cancel' });
    receive(socket, {
      type: 'refined',
      refinedText: '迟到',
      wordCount: 1,
      detectedLanguage: null,
      quality: 'formatted',
    });

    FakeWebSocket.instances = [];
    let current = true;
    const stale = refineFileTranscript(input({ current: () => current }));
    const staleRejected = expect(stale).rejects.toBeInstanceOf(VoiceRunCancelledError);
    const second = await socketOf();
    second.open();
    current = false;
    receive(second, { type: 'ready' });
    await staleRejected;

    // Pre-replacement before ticket collection: no requests issued.
    mocks.createFileVoiceRun.mockClear();

    await expect(refineFileTranscript(input({ current: () => false }))).rejects.toBeInstanceOf(
      VoiceRunCancelledError,
    );
    expect(mocks.createFileVoiceRun).not.toHaveBeenCalled();
  });
});

/** `recordingForRun` seals 16 000 samples: one second of audio. */
const SPEECH_FALLBACK_DELAY_MS = speechFallbackDelayMs(1_000);
const refined = (refinedText: string) =>
  JSON.stringify({
    type: 'refined',
    refinedText,
    wordCount: 2,
    detectedLanguage: null,
    quality: 'formatted',
  });

describe('实时 / 文件 ASR 诊断（run 终态事件信封）', () => {
  it('实时完整收尾：succeeded，收尾等待记 finalized，文件字段缺省', async () => {
    const run = makeRun();
    await run.start();
    const socket = await readySocket();
    mocks.handlers[0]!.onFinal?.({ text: '你好' });
    await run.stop();
    await vi.waitFor(() =>
      expect(socket.sent.map((value) => JSON.parse(String(value)).type)).toContain('stop'),
    );
    socket.onmessage?.({ data: refined('你好') });
    await run.result;

    expect(run.asrDiagnostics).toEqual({
      runDiagnostics: expect.objectContaining({ schemaVersion: 1, winner: 'realtime' }),
      realtimeAsrResult: 'succeeded',
      realtimeAsrFailureStep: null,
      asrFinishWaitMs: expect.any(Number),
      asrFinishResult: 'finalized',
    });
  });

  it('额度票据被拒、整段文件接管：grant 处 rejected 当场记录，文件 succeeded', async () => {
    const recording = recordingForRun();
    mocks.createVoiceRun.mockRejectedValueOnce(
      new ApiError('quota exhausted', 429, 'quota_exhausted'),
    );
    mocks.createFileVoiceRun.mockResolvedValue({
      runId: 'file-run',
      channelPath: '/ws/speech/runs/file-run',
      ticket: 'ticket',
      providerGrant: null,
    });
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    await run.start();
    await run.stop();
    const socket = await readySocket();
    socket.onmessage?.({ data: refined('成稿') });
    await run.result;

    expect(run.asrDiagnostics).toEqual({
      runDiagnostics: expect.objectContaining({ schemaVersion: 1, winner: 'file' }),
      realtimeAsrResult: 'rejected',
      realtimeAsrFailureStep: 'grant',
      fileAsrWaitMs: expect.any(Number),
      fileAsrResult: 'succeeded',
      fileAsrFailureStep: null,
    });
  });

  it('[pressay-rf-2026-11-02] 票据未到就停止：不立即上传文件；兜底到时文件胜出记为 grant 处 timeout 而非 superseded', async () => {
    const recording = recordingForRun();
    const ticket = deferred<never>();
    mocks.createVoiceRun.mockReturnValueOnce(ticket.promise);
    mocks.createFileVoiceRun.mockResolvedValue({
      runId: 'file-run',
      channelPath: '/ws/speech/runs/file-run',
      ticket: 'ticket',
      providerGrant: null,
    });
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    await run.start();
    vi.useFakeTimers();
    try {
      await run.stop();
      await flushPromises();

      expect(recording.recover).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(SPEECH_FALLBACK_DELAY_MS);

      expect(recording.recover).toHaveBeenCalled();
      const socket = await readySocket();
      socket.onmessage?.({ data: refined('完整文件原文') });
      await run.result;

      expect(run.asrDiagnostics).toMatchObject({
        realtimeAsrResult: 'timeout',
        realtimeAsrFailureStep: 'grant',
        fileAsrResult: 'succeeded',
        fileAsrFailureStep: null,
      });
      expect(run.asrDiagnostics?.asrFinishResult).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['before-stop', 'after-stop'] as const)(
    '票据请求已确定失败（对冲全部无回应，%s）：停止后立即转文件，不等兜底延时',
    async (when) => {
      const recording = recordingForRun();
      const ticket = deferred<never>();
      mocks.createVoiceRun.mockReturnValueOnce(ticket.promise);
      const run = makeRun(() => undefined, false, undefined, {
        recording,
        fileRecoveryEnabled: true,
      });
      void run.result.catch(() => undefined);
      await run.start();
      vi.useFakeTimers();
      try {
        const timedOut = new NoResponseError('网络请求超时，请检查连接后重试', true);
        if (when === 'before-stop') {
          ticket.reject(timedOut);
          await flushPromises();
          expect(recording.recover).not.toHaveBeenCalled();
          await run.stop();
        } else {
          await run.stop();
          await flushPromises();
          expect(recording.recover).not.toHaveBeenCalled();
          ticket.reject(timedOut);
        }
        await flushPromises();

        expect(recording.recover).toHaveBeenCalled();
        expect(mocks.connectSpeech).not.toHaveBeenCalled();
        await run.cancel();
        expect(run.asrDiagnostics).toMatchObject({
          realtimeAsrResult: 'timeout',
          realtimeAsrFailureStep: 'grant',
        });
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('文件与实时竞速、实时先完整收尾：文件恢复记为 cancelled', async () => {
    const recording = recordingForRun();
    const final = deferred<'finalized'>();
    vi.mocked(recording.recover).mockImplementationOnce(() => new Promise(() => undefined));
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    await run.start();
    const socket = await readySocket();
    mocks.handlers[0]!.onFinal?.({ text: '实时全文' });
    vi.mocked(mocks.streams[0]!.finish).mockReturnValue(final.promise);
    vi.useFakeTimers();
    try {
      await run.stop();
      await vi.advanceTimersByTimeAsync(SPEECH_FALLBACK_DELAY_MS);
      expect(recording.recover).toHaveBeenCalledOnce();
      final.resolve('finalized');
      await flushPromises();
      socket.onmessage?.({ data: refined('实时全文') });
      await run.result;

      expect(run.asrDiagnostics).toMatchObject({
        realtimeAsrResult: 'succeeded',
        realtimeAsrFailureStep: null,
        asrFinishResult: 'finalized',
        fileAsrResult: 'cancelled',
        fileAsrFailureStep: 'prepare',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('录音中取消：进行中的实时步骤记为 cancelled', async () => {
    const run = makeRun();
    await run.start();
    await readySocket();
    await run.cancel();

    expect(run.asrDiagnostics).toEqual({
      runDiagnostics: expect.objectContaining({ schemaVersion: 1, winner: 'none' }),
      realtimeAsrResult: 'cancelled',
      realtimeAsrFailureStep: 'stream',
    });
  });
});

it.each(['audio', 'final', 'valid'])(
  'checks the stream receipt before claiming realtime: %s',
  async (kind) => {
    const recording = recordingForRun();
    vi.mocked(recording.recover).mockImplementation(() => new Promise(() => {}));
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    void run.result.catch(() => undefined);
    await run.start();
    const socket = await readySocket();
    await vi.waitFor(() => expect(mocks.streams).toHaveLength(1));
    const stream = mocks.streams[0]!;
    mocks.audioListener?.({ base64: FRAME });
    mocks.handlers[0]?.onFinal?.({ text: '不要' });
    vi.mocked(stream.finish).mockImplementationOnce(async () => {
      mocks.handlers[0]?.onFinal?.({ text: '转账。' });
      const bytes = vi
        .mocked(stream.sendAudio)
        .mock.calls.reduce((n, [pcm]) => n + pcm.byteLength, 0);
      mocks.handlers[0]?.onEnd?.({
        reason: 'finalized',
        audioBytes: bytes - (kind === 'audio' ? 2 : 0),
        durationMs: 100,
        finalCount: kind === 'final' ? 3 : 2,
      });
      return 'finalized';
    });
    await run.stop();
    const sent = () => socket.sent.map((m) => JSON.parse(String(m)));
    if (kind === 'valid') {
      await vi.waitFor(() => expect(sent().filter((m) => m.type === 'stop')).toHaveLength(1));
      expect(
        sent()
          .filter((m) => m.type === 'transcript_final')
          .map((m) => m.text)
          .join(''),
      ).toBe('不要转账。');
      expect(recording.recover).not.toHaveBeenCalled();
    } else {
      await vi.waitFor(() => expect(recording.recover).toHaveBeenCalledOnce());
      expect(sent().some((m) => m.type === 'stop')).toBe(false);
    }
    await run.cancel();
  },
);

it.each(['尾部未决', '前段提前稳定', '分段截止空尾'] as const)(
  '移动端%s时仅在缺失结束信号时切换文件',
  async (kind) => {
    if (kind === '分段截止空尾')
      mocks.createVoiceRun.mockResolvedValueOnce({
        runId: 'segmented-run',
        ticket: 'new-ticket',
        channelPath: '/ws/speech/runs/segmented-run',
        providerGrant: grant(),
        flow: 'segmented',
      });
    const recording = recordingForRun();
    const run = makeRun(() => undefined, false, undefined, {
      recording,
      fileRecoveryEnabled: true,
    });
    void run.result.catch(() => undefined);
    await run.start();
    const socket = await readySocket();
    await vi.waitFor(() => expect(mocks.streams).toHaveLength(1));
    mocks.audioListener?.({ base64: Buffer.alloc(32000).toString('base64') });
    if (kind === '分段截止空尾')
      vi.mocked(mocks.streams[0]!.finish).mockResolvedValueOnce('timeout');
    if (kind === '前段提前稳定')
      mocks.handlers[0]?.onPartial?.({ text: 'Mac mini 的时候', endMs: 1200 });
    mocks.handlers[0]?.onFinal?.({ text: 'Mac', endMs: 500 });
    if (kind === '尾部未决') mocks.handlers[0]?.onPartial?.({ text: 'mini 的时候', endMs: 1200 });
    await run.stop();
    if (kind !== '分段截止空尾') {
      await vi.waitFor(() =>
        expect(socket.sent.map((m) => JSON.parse(String(m)).type)).toContain('stop'),
      );
      expect(recording.recover).not.toHaveBeenCalled();
      await run.cancel();
      return;
    }
    await vi.waitFor(() => expect(recording.recover).toHaveBeenLastCalledWith());
    expect(recording.recover).toHaveBeenCalledTimes(2);
    expect(recording.recover).toHaveBeenNthCalledWith(1, true, expect.any(Function), false);
    expect(socket.sent.map((m) => JSON.parse(String(m)).type)).not.toContain('stop');
    await run.cancel();
  },
);

it('offers retry before the deadline when realtime fails at finish and the file request fails', async () => {
  const recording = recordingForRun();
  const snapshots: VoiceRunSnapshot[] = [];
  vi.mocked(recording.recover).mockImplementationOnce(async (_, onStep) => {
    onStep?.('request');
    await new Promise((resolve) => setTimeout(resolve, 3022));
    throw new Error('mobile.recording.unavailable');
  });
  const run = makeRun((snapshot) => snapshots.push(snapshot), false, undefined, {
    recording,
    fileRecoveryEnabled: true,
    inPlaceRetry: true,
  });
  const outcome = expect(run.result).rejects.toThrow();
  await run.start();
  await readySocket();
  mocks.audioListener?.({ base64: FRAME });
  vi.mocked(mocks.streams[0]!.finish).mockResolvedValueOnce('timeout');
  vi.useFakeTimers();
  try {
    await run.stop();
    await vi.advanceTimersByTimeAsync(3000);
    expect(snapshots.at(-1)?.speechFallback).toBe(true);
    await vi.advanceTimersByTimeAsync(22);
    expect(snapshots.at(-1)?.retryState).toBe('ready');
    expect(snapshots.at(-1)?.deliveryWait).toBeUndefined();
    expect(snapshots.at(-1)?.speechFallback).toBeFalsy();
    expect(recording.recover).toHaveBeenCalledOnce();
    await run.cancel();
    await outcome;
    expect(run.asrDiagnostics).toMatchObject({
      fileAsrResult: 'error',
      fileAsrFailureStep: 'request',
    });
  } finally {
    vi.useRealTimers();
  }
});

describe('keyboard terminal failure reporting', () => {
  it('preserves structured reasons, including through connection normalization', () => {
    for (const [error, expected] of [
      [new ApiError('private', 401, 'unauthorized'), 'authentication_failed'],
      [new ApiError('private', 429, 'quota_exhausted'), 'quota_exhausted'],
      [new ApiError('private', 503, 'upstream_unavailable'), 'service_unavailable'],
      [new ApiError('private', 504, 'upstream_unavailable'), 'timeout'],
      [new AudioEncodingError(), 'audio_encoding_failed'],
      [new MicrophoneBusyError(), 'microphone_unavailable'],
      [new NoResponseError('private'), 'network_unavailable'],
      [new NoResponseError('private', true), 'timeout'],
      [new VoiceTimeoutError(), 'timeout'],
    ] as const) {
      expect(keyboardFailureReason(error, true)).toBe(expected);
      expect(keyboardFailureReason(normalizeServiceFailure(error), false)).toBe(expected);
    }
  });

  it('only attributes unclassified failures to a command during rewriting', () => {
    expect(keyboardFailureReason({ code: 'audio_drain_timeout' }, false)).toBe('timeout');
    expect(keyboardFailureReason({ code: 'audio_start_failed' }, false)).toBe('capture_failed');
    const error = new Error('private timeout text');
    expect(keyboardFailureReason(error, false)).toBe('unknown');
    expect(keyboardFailureReason(error, true)).toBe('command_failed');
    expect(
      keyboardFailureReason(new ApiError('private', 400, 'command_instruction_unclear'), true),
    ).toBe('command_failed');
  });
});
