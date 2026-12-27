import { describe, expect, it, vi } from 'vitest';
import {
  SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA,
  SPEECH_FLOW_CONNECT_TIMEOUT_MS,
  SPEECH_FLOW_SEGMENTED_REFINE_TIMEOUT_MS,
  speechFallbackDelayMs,
} from '@pressay/contracts';
import {
  AudioChannel,
  type AudioChannelCallbacks,
} from '../../../src/renderer/audio/audio-channel.js';

import {
  emitPcmFrame,
  pushPcmSamples,
  FakeWebSocket,
  callbacks,
  establish,
  speech,
  ticket,
  setupAudioChannelTest,
} from './audio-channel.fixture.js';

setupAudioChannelTest();

describe('AudioChannel Provider-Direct', () => {
  it('已协商分段时发送停止通知，ASR 超时尾部只随最终信号发送', async () => {
    speech.finish.mockResolvedValueOnce('timeout');
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    channel.confirmRecording();
    const segmented = ticket();
    segmented.config.flow = 'segmented';
    const connecting = channel.connect(segmented);
    const socket = await establish();
    await connecting;
    speech.emit({ runId: 'run-1', type: 'final', sequence: 1, text: '稳定原文' });
    speech.emit({ runId: 'run-1', type: 'partial', sequence: 2, text: '临时尾部' });
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);
    const eventsSent = socket.sent.map((value) => JSON.parse(String(value)));

    for (const message of eventsSent) SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.parse(message);
    expect(eventsSent.map((event) => event.type)).not.toContain('transcript_partial');
    expect(eventsSent.slice(-2)).toEqual([
      { type: 'recording_stopped' },
      { type: 'stop', completion: 'deadline', pendingText: '临时尾部' },
    ]);
    channel.dispose();
  });

  it('分段口述停止后终态看门狗 8 秒到期以本机原文保全', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const segmented = ticket();
    segmented.config.flow = 'segmented';
    const connecting = channel.connect(segmented);
    await establish();
    await connecting;
    speech.emit({ runId: 'run-1', type: 'final', text: '稳定原文' });
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(SPEECH_FLOW_SEGMENTED_REFINE_TIMEOUT_MS - 1);

    expect(events.onResult).not.toHaveBeenCalled();
    expect(events.onError).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);

    expect(events.onResult).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ refinedText: '稳定原文', quality: 'raw_recovery' }),
    );
    channel.dispose();
  });

  it('分段 ASR 超时且本机没有任何文字时，不发截止停止，转交文件恢复', async () => {
    speech.finish.mockResolvedValueOnce('timeout');
    const events = callbacks();
    events.onFileRecovery = vi.fn().mockResolvedValue({ text: '完整文件转录', ticket: null });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    channel.confirmRecording();
    const segmented = ticket();
    segmented.config.flow = 'segmented';
    const connecting = channel.connect(segmented);
    const socket = await establish();
    await connecting;
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);
    const eventsSent = socket.sent.map((value) => JSON.parse(String(value)));

    expect(eventsSent.map((event) => event.type)).not.toContain('stop');
    expect(events.onFileRecovery).toHaveBeenCalledOnce();
    expect(events.onError).not.toHaveBeenCalled();
    channel.dispose();
  });

  it.each([
    ['connect_timeout', 'timeout'],
    ['invalid_grant', 'rejected'],
    ['unauthorized', 'rejected'],
    ['rate_limited', 'rejected'],
    ['unavailable', 'error'],
  ] as const)('供应商启动的结构化错误 %s 保留为 %s', async (errorCode, result) => {
    speech.open.mockResolvedValueOnce({ errorCode });
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket()).catch((error: unknown) => error);
    await establish();

    expect(await connecting).toBeInstanceOf(Error);
    expect(events.onRuntime).toHaveBeenCalledWith({
      event: 'realtime_asr_attempt',
      step: 'connect',
      result,
    });
    channel.dispose();
  });

  it.each([
    { scenario: '有识别文字', hasText: true },
    { scenario: '无识别文字', hasText: false },
  ])('实时终态$scenario时，后续文本故障和清理保留识别结果', async ({ hasText }) => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    channel.confirmRecording();
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;
    if (hasText) speech.emit({ runId: 'run-1', type: 'final', text: '完整原文' });
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);
    const result = hasText ? 'succeeded' : 'empty';

    expect(events.onRuntime).toHaveBeenCalledWith({
      event: 'realtime_asr_attempt',
      step: 'finish',
      result,
    });
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'error',
        reason: 'internal_error',
        message: 'text failed',
        retryable: false,
      }),
    });
    channel.dispose();
    const terminals = events.onRuntime.mock.calls
      .map(([event]) => event)
      .filter((event) => event.event === 'realtime_asr_attempt' && event.result);

    expect(terminals).toEqual([{ event: 'realtime_asr_attempt', step: 'finish', result }]);
  });

  it('供应商建连超时与文本通道超时分开诊断', async () => {
    speech.open.mockImplementationOnce(() => new Promise(() => {}));
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket()).catch((error: unknown) => error);
    await establish();
    await vi.advanceTimersByTimeAsync(SPEECH_FLOW_CONNECT_TIMEOUT_MS);

    expect(await connecting).toBeInstanceOf(Error);
    expect(events.onRuntime).toHaveBeenCalledWith({
      event: 'realtime_asr_attempt',
      step: 'connect',
      result: 'timeout',
    });
    channel.dispose();
  });

  it('文本通道失败时供应商仍健康，诊断不记录供应商建连错误', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket()).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    FakeWebSocket.instances[0]!.onerror?.();
    await connecting;

    expect(
      events.onRuntime.mock.calls
        .map(([event]) => event)
        .filter((event) => event.event === 'realtime_asr_attempt' && event.result),
    ).toEqual([]);
    channel.dispose();
  });

  it.each(['error', 'timeout'] as const)(
    '录音中断流或收尾超时记录 %s，并保留到文件恢复',
    async (result) => {
      const events = callbacks();
      events.onFileRecovery = vi.fn().mockResolvedValue(null);
      const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
      channel.confirmRecording();
      const connecting = channel.connect(ticket());
      await establish();
      await connecting;
      if (result === 'error')
        speech.emit({ runId: 'run-1', type: 'error', code: 'closed', retryable: true });
      else {
        speech.finish.mockResolvedValueOnce('timeout');
        channel.stop();
        await vi.advanceTimersByTimeAsync(0);
      }

      expect(events.onRuntime).toHaveBeenCalledWith({
        event: 'realtime_asr_attempt',
        step: result === 'error' ? 'stream' : 'finish',
        result,
      });
      channel.dispose();
    },
  );

  it('文件竞速胜出时只把未完成的实时分支记为 superseded', async () => {
    speech.finish.mockImplementationOnce(() => new Promise(() => {}));
    const events = callbacks();
    events.onFileRecovery = vi.fn().mockResolvedValue({ text: '完整文件转录', ticket: null });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    channel.confirmRecording();
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    channel.stop();
    await vi.advanceTimersByTimeAsync(speechFallbackDelayMs(0));

    expect(events.onRuntime).toHaveBeenCalledWith({
      event: 'realtime_asr_attempt',
      step: 'finish',
      result: 'superseded',
    });
    channel.dispose();
  });

  it('已知音频缺口即使最后一条流 finalized 也保留 incomplete', async () => {
    let finalize!: (value: 'finalized') => void;
    speech.finish.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finalize = resolve;
        }),
    );
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    channel.confirmRecording();
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    speech.emit({ runId: 'run-1', type: 'final', text: '只有部分原文' });
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);
    (channel as unknown as { knownAudioGap: boolean }).knownAudioGap = true;
    finalize('finalized');
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onRuntime).toHaveBeenCalledWith({
      event: 'realtime_asr_attempt',
      step: 'stream',
      result: 'incomplete',
    });
    expect(events.onRuntime).not.toHaveBeenCalledWith(
      expect.objectContaining({ event: 'realtime_asr_attempt', result: 'succeeded' }),
    );
    channel.dispose();
  });

  it('Main 的结构化编码失败回复无需等待异步 end，且不换备用供应商', async () => {
    speech.open.mockResolvedValueOnce({ errorCode: 'audio_encoding_failed' });
    const events = callbacks(ticket('bailian'));
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connected = channel.connect(ticket());
    await establish();

    await expect(connected).rejects.toThrow();
    expect(events.onError).toHaveBeenCalledWith(
      '语音服务暂时不可用，请重试',
      false,
      'audio_encoding_failed',
    );
    expect(events.onAlternateGrant).not.toHaveBeenCalled();
    expect(events.onRuntime).toHaveBeenCalledWith({
      event: 'realtime_asr_attempt',
      step: 'prepare',
      result: 'error',
    });
    channel.dispose();
  });

  it('分别连接 Pressay 文本通道与供应商音频通道', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;

    // The run identity has been incorporated into the path, while start only declares the configuration: neither with a runId nor with a protocol version number.
    const startMessage = JSON.parse(String(socket.sent[0])) as Record<string, unknown>;

    expect(startMessage).toMatchObject({ type: 'start' });
    expect(startMessage).not.toHaveProperty('runId');
    expect(startMessage).not.toHaveProperty('protocolVersion');
    expect(speech.open).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 'run-1',
        languageHints: ['zh', 'en'],
        terms: ['DeepFlywheel'],
      }),
    );

    speech.emit({ runId: 'run-1', type: 'partial', sequence: 1, text: '你好 Pressay' });
    speech.emit({
      runId: 'run-1',
      type: 'final',
      sequence: 2,
      text: '你好 Pressay。',
      language: 'zh',
    });

    const wire = socket.sent.slice(1).map((value) => JSON.parse(String(value)));
    for (const message of wire) SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.parse(message);
    expect(wire).toEqual([
      { type: 'transcript_partial', text: '你好 Pressay' },
      { type: 'transcript_final', text: '你好 Pressay。', language: 'zh' },
    ]);
  });

  it('首帧前连接失败只换发一次备用供应商 grant，确认后仍不提示文件识别', async () => {
    let rejectFirst!: (error: Error) => void;
    speech.open.mockImplementationOnce(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );
    const events = callbacks(ticket('bailian'));
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const first = FakeWebSocket.instances[0]!;
    first.open();
    first.onmessage?.({ data: JSON.stringify({ type: 'ready', runId: 'run-1' }) });
    rejectFirst(new Error('unavailable'));
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    await establish(1);
    await connecting;

    expect(events.onAlternateGrant).toHaveBeenCalledOnce();
    expect(events.onAlternateGrant).toHaveBeenCalledWith('soniox');
    expect(speech.open).toHaveBeenCalledTimes(2);
    expect(events.onError).not.toHaveBeenCalled();
    expect(events.onRuntime).not.toHaveBeenCalledWith({ event: 'file_asr_started' });
    channel.confirmRecording();
    channel.confirmRecording();

    expect(
      events.onRuntime.mock.calls.filter(([event]) => event.event === 'file_asr_started'),
    ).toHaveLength(0);
    channel.dispose();
  });

  it.each([
    ['soniox', 'bailian', 2_000],
    ['bailian', 'soniox', 5_000],
  ] as const)(
    '%s 超时后只让 %s 收到缓存开头，忽略迟到的首选',
    async (primary, backup, cutoffMs) => {
      let lateReady!: () => void;
      speech.open.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            lateReady = resolve;
          }),
      );
      const alternate = { ...ticket(backup), runId: 'run-alternate' };
      const events = callbacks(alternate);
      const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
      const connecting = channel.connect(ticket(primary));
      await establish();
      pushPcmSamples(channel, new Float32Array(320).fill(0.25), 16_000);
      expect(speech.send).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(cutoffMs - 1);
      expect(events.onAlternateGrant).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(speech.abort).toHaveBeenCalledOnce();
      expect(events.onAlternateGrant).toHaveBeenCalledExactlyOnceWith(primary);
      await establish(1);
      await connecting;
      expect(events.onRuntime).toHaveBeenCalledWith({
        event: 'realtime_asr_attempt',
        step: 'connect',
        result: 'timeout',
        attemptOnly: true,
      });
      expect(events.onRuntime).toHaveBeenCalledWith({
        event: 'realtime_asr_attempt',
        step: 'stream',
      });
      lateReady();
      await vi.advanceTimersByTimeAsync(0);
      expect(speech.send.mock.calls.map(([id]) => id)).toEqual(['run-alternate', 'run-alternate']);
      const frame = speech.send.mock.calls[1]![1] as Uint8Array;
      expect(new DataView(frame.buffer, frame.byteOffset).getInt16(0, true)).toBe(
        Math.trunc(0.25 * 32767),
      );
      expect(speech.open).toHaveBeenCalledTimes(2);
      speech.emit({ runId: 'run-alternate', type: 'final', text: '完整原文' });
      channel.stop();
      await vi.advanceTimersByTimeAsync(0);
      expect(events.onRuntime).toHaveBeenCalledWith({
        event: 'realtime_asr_attempt',
        step: 'finish',
        result: 'succeeded',
      });
      channel.dispose();
    },
  );

  it('Pressay 通道 ready 前拒绝会立即失败，不误切 ASR 供应商', async () => {
    const events = callbacks(ticket('bailian'));
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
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

    await expect(connecting).rejects.toThrow('语音服务暂时不可用，请重试');
    expect(events.onAlternateGrant).not.toHaveBeenCalled();
    expect(events.onError).toHaveBeenCalledWith(
      '语音服务暂时不可用，请重试',
      true,
      'upstream_unavailable',
    );
  });

  it('发送首帧后供应商失败：不切当前流、不走备用 grant，而是换票开新流接续', async () => {
    const events = callbacks(ticket('bailian'));
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    (channel as unknown as { sendSpeechFrame(frame: Uint8Array): void }).sendSpeechFrame(
      new Uint8Array(640),
    );

    expect(JSON.parse(String(FakeWebSocket.instances[0]?.sent.at(-1)))).toEqual({
      type: 'asr_started',
    });

    speech.emit({ runId: 'run-1', type: 'error', code: 'unavailable', retryable: true });

    expect(events.onAlternateGrant).not.toHaveBeenCalled();
    expect(events.onError).not.toHaveBeenCalled();
    expect(speech.abort).toHaveBeenCalledOnce();
    expect(events.onRuntime).toHaveBeenCalledWith({
      event: 'speech_stream_lost',
      reason: 'error',
      queuedFrames: 0,
    });

    await vi.advanceTimersByTimeAsync(500);

    expect(events.onReconnectTicket).toHaveBeenCalledOnce();
  });

  it('停止时先终结供应商，再向 Pressay 发送唯一的 stop', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;

    channel.stop();
    await vi.waitFor(() => expect(socket.sent).toHaveLength(2));

    expect(speech.finish).toHaveBeenCalledWith('run-1', 12_000);
    expect(socket.sent.slice(1).map((value) => JSON.parse(String(value)))).toEqual([
      { type: 'stop' },
    ]);
  });

  it('Pressay WebSocket 已 open 但双连接未 ready 时停止，先排空音频再 finish', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = FakeWebSocket.instances[0]!;
    socket.open();

    emitPcmFrame(channel);
    channel.stop();

    expect(speech.finish).not.toHaveBeenCalled();
    expect(speech.send).not.toHaveBeenCalled();

    socket.onmessage?.({ data: JSON.stringify({ type: 'ready', runId: 'run-1' }) });
    await connecting;
    await vi.waitFor(() => expect(speech.finish).toHaveBeenCalledOnce());

    expect(speech.send).toHaveBeenCalledTimes(3);
    expect(speech.send.mock.calls.map(([, frame]) => (frame as Uint8Array).byteLength)).toEqual([
      6_400, // 200ms leading boundary
      640, // queued 20ms speech frame
      6_400, // 200ms trailing boundary flushed by stop
    ]);
    expect(speech.send.mock.invocationCallOrder[1]).toBeLessThan(
      speech.finish.mock.invocationCallOrder[0]!,
    );
    expect(events.onRuntime).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'connections_ready',
        queuedFrames: 1,
        stopBeforeReady: true,
      }),
    );
    expect(events.onRuntime).toHaveBeenCalledWith({
      event: 'input_drained',
      capturedFrames: 1,
      acceptedFrames: 1,
    });
  });

  it('48kHz 重采样的 stop 尾块补静音到完整 20ms，绝不发送短 PCM frame', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    const input = new Float32Array(256).fill(0.25);
    for (let tick = 0; tick < 8; tick += 1) pushPcmSamples(channel, input, 48_000);

    channel.stop();
    await vi.waitFor(() => expect(speech.finish).toHaveBeenCalledOnce());

    const bytes = speech.send.mock.calls.map(([, frame]) => (frame as Uint8Array).byteLength);

    expect(bytes.at(0)).toBe(6_400);
    expect(bytes.at(-1)).toBe(6_400);
    const pcmFrames = bytes.slice(1, -1);

    expect(pcmFrames.length).toBeGreaterThan(0);
    expect(pcmFrames.every((length) => length === 640)).toBe(true);
  });

  it('Speech ready 迟于 Pressay ready 时停止，等待两者就绪且不交付残缺成功', async () => {
    let resolveSpeech!: () => void;
    speech.open.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveSpeech = resolve;
        }),
    );
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = FakeWebSocket.instances[0]!;
    socket.open();
    socket.onmessage?.({ data: JSON.stringify({ type: 'ready', runId: 'run-1' }) });
    emitPcmFrame(channel);
    channel.stop();

    expect(speech.finish).not.toHaveBeenCalled();
    resolveSpeech();
    await connecting;

    await vi.waitFor(() => expect(speech.finish).toHaveBeenCalledOnce());

    expect(events.onError).not.toHaveBeenCalled();
  });

  it('帧数不守恒时立即失败且禁止 finish', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    (channel as unknown as { capturedFrameCount: number }).capturedFrameCount = 1;

    channel.stop();

    expect(events.onError).toHaveBeenCalledWith(
      '语音服务暂时不可用，请重试',
      true,
      'connection_failed',
    );
    expect(speech.finish).not.toHaveBeenCalled();
  });

  it('Main Process 报告任一帧后的供应商错误：录音继续排队等新流，新流就绪前禁止残缺 finish', async () => {
    const events = callbacks();
    events.onReconnectTicket.mockResolvedValue({
      ticket: { ...ticket(), serverRunId: 'wire-run-2' },
    });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    emitPcmFrame(channel);
    speech.emit({ runId: 'run-1', type: 'error', code: 'closed', retryable: true });

    channel.stop();

    expect(events.onError).not.toHaveBeenCalled();
    expect(speech.finish).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(speech.finish).toHaveBeenCalledOnce());

    expect(speech.open).toHaveBeenCalledTimes(2);
  });
});

it('上下文只进入文本通道，补充晚于 start 且停止后拒绝发送', async () => {
  const events = callbacks();
  const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
  const initial = ticket();
  const encrypted = {
    _encrypted: true,
    _v: 1,
    _type: 'json',
    _key: 'a'.repeat(512),
    _data: 'b'.repeat(24),
  } as const;
  initial.config.context = encrypted;
  events.onContextReady!.mockImplementation(() => {
    const first = JSON.parse(String(FakeWebSocket.instances[0]!.sent[0]));
    expect(first).toMatchObject({ type: 'start', config: { context: initial.config.context } });
  });
  const connecting = channel.connect(initial);
  const socket = await establish();
  await connecting;

  expect(events.onContextReady).toHaveBeenCalledOnce();
  expect(speech.open).toHaveBeenCalledWith(
    expect.not.objectContaining({ context: expect.anything() }),
  );
  channel.updateContext(encrypted);

  expect(JSON.parse(String(socket.sent.at(-1)))).toEqual({
    type: 'context_update',
    revision: 2,
    context: encrypted,
  });
  channel.stop();
  channel.updateContext({ ...encrypted, _data: '结束后的无效正文' });

  expect(JSON.stringify(socket.sent)).not.toContain('结束后的无效正文');
  channel.dispose();

  expect(initial.config.context).toBeUndefined();
});

it('录音中连续切换以最后目标发出 stop，停止后切换不得改写本次目标', async () => {
  const events = callbacks();
  const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
  const initial = ticket();
  initial.config.outputLanguage = 'en-US';
  const connecting = channel.connect(initial);
  const socket = await establish();
  await connecting;
  channel.updateTranslationLanguage('zh-CN');
  channel.updateTranslationLanguage('ja');
  channel.stop();
  channel.updateTranslationLanguage('de');
  await vi.waitFor(() =>
    expect(socket.sent.map((value) => JSON.parse(String(value)))).toContainEqual({
      type: 'stop',
      outputLanguage: 'ja',
    }),
  );
  channel.dispose();
});

it('候选已建连仍不发音频，确认后使用最终模式并顺序排空全部预录', async () => {
  const channel = new AudioChannel(null, callbacks() as unknown as AudioChannelCallbacks);
  const frames = new Float32Array(320 * 30);
  for (let index = 0; index < 30; index += 1)
    frames.fill((index + 1) / 64, index * 320, (index + 1) * 320);
  const candidate = { ...ticket(), preparing: true };
  const connecting = channel.connect(candidate);
  await Promise.resolve();
  FakeWebSocket.instances[0]!.open();
  pushPcmSamples(channel, frames, 16_000);

  expect(speech.open).toHaveBeenCalledOnce();
  expect(speech.send).not.toHaveBeenCalled();
  expect(FakeWebSocket.instances[0]!.sent).toEqual([]);
  const confirmed = { ...ticket(), config: { ...ticket().config, mode: 'command' as const } };
  channel.confirmUpload(confirmed);

  expect(JSON.parse(FakeWebSocket.instances[0]!.sent[0] as string)).toMatchObject({
    type: 'start',
    config: { mode: 'command' },
  });
  FakeWebSocket.instances[0]!.onmessage?.({ data: JSON.stringify({ type: 'ready' }) });
  await connecting;

  expect(speech.send).toHaveBeenCalledTimes(31); // 200ms leading silence followed by 30 frames of original pre-recording.
  const pcm = speech.send.mock.calls.slice(1).map((call) => call[1] as Uint8Array);

  expect(pcm.reduce((sum, bytes) => sum + bytes.byteLength, 0)).toBe(19_200);
  expect(
    pcm.map((bytes) => new DataView(bytes.buffer, bytes.byteOffset).getInt16(0, true)),
  ).toEqual(Array.from({ length: 30 }, (_, index) => Math.trunc(((index + 1) / 64) * 32767)));
  expect(speech.open).toHaveBeenCalledOnce();
  channel.dispose();
});

it('未确认的候选取消后，迟到 ready 和确认均不能上传预录', async () => {
  const channel = new AudioChannel(null, callbacks() as unknown as AudioChannelCallbacks);
  const connecting = channel.connect({ ...ticket(), preparing: true }).catch(() => {});
  await Promise.resolve();
  const socket = FakeWebSocket.instances[0]!;
  socket.open();
  channel.cancel();
  socket.onmessage?.({ data: JSON.stringify({ type: 'ready' }) });
  channel.confirmUpload(ticket());

  expect(speech.send).not.toHaveBeenCalled();
  expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
  expect(speech.abort).toHaveBeenCalled();
  void connecting;
});

it('握手未完成即作废时不掐断连接：握手完成后立刻关闭，期间不发任何消息', async () => {
  const channel = new AudioChannel(null, callbacks() as AudioChannelCallbacks);
  const connecting = channel.connect({ ...ticket(), preparing: true });
  connecting.catch(() => undefined);
  const socket = FakeWebSocket.instances[0]!;
  channel.cancel();
  // Upgrade request is still pending: Closing now will prevent the ticket from being exchanged at all, resulting in wasted prequalification time during the validity period.
  expect(socket.readyState).toBe(FakeWebSocket.CONNECTING);
  socket.open();

  expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
  expect(socket.sent).toEqual([]);
  expect(socket.onmessage).toBeNull();
});

it('作废后握手迟迟不完成时到点放弃，不无限期留着连接', async () => {
  const channel = new AudioChannel(null, callbacks() as AudioChannelCallbacks);
  const connecting = channel.connect({ ...ticket(), preparing: true });
  connecting.catch(() => undefined);
  const socket = FakeWebSocket.instances[0]!;
  channel.cancel();
  await vi.advanceTimersByTimeAsync(4_999);

  expect(socket.readyState).toBe(FakeWebSocket.CONNECTING);

  await vi.advanceTimersByTimeAsync(1);

  expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
});
