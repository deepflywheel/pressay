import { describe, expect, it, vi } from 'vitest';
import {
  SPEECH_FLOW_RECONNECT_AFTER_STOP_BUDGET_MS,
  SPEECH_RECORDING_MAX_SAMPLES,
  speechFallbackDelayMs,
  speechRealtimeDeadlineMs,
} from '@pressay/contracts';
import {
  AudioChannel,
  type AudioChannelCallbacks,
} from '../../../src/renderer/audio/audio-channel.js';
import { MicrophoneCapture } from '../../../src/renderer/audio/microphone-capture.js';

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

describe('桌面完整录音与文件恢复', () => {
  const frame = emitPcmFrame;
  function recordingCallbacks() {
    return {
      ...callbacks(),
      onRecordingFrame: vi.fn<NonNullable<AudioChannelCallbacks['onRecordingFrame']>>(
        async () => undefined,
      ),
      onRecordingSeal: vi.fn(async () => undefined),
      onFileRecovery: vi.fn(async () => ({
        text: '整段完整转录。',
        ticket: { ...ticket(), serverRunId: 'file-text-run', speechProvider: null },
      })),
    };
  }
  it.each(['covered', 'missing tail', 'missing event', 'empty', 'late end'] as const)(
    'segmented timeout with %s checks the receipt before choosing one path',
    async (kind) => {
      const events = recordingCallbacks();
      events.onFileRecovery.mockImplementation(() => new Promise(() => {}));
      const channel = new AudioChannel(null, events as AudioChannelCallbacks);
      channel.confirmRecording();
      const t = ticket('bailian');
      t.config.flow = 'segmented';
      const connected = channel.connect(t);
      const socket = await establish();
      await connected;
      for (let i = 0; i < 50; i++) frame(channel);
      const finalCount = kind === 'empty' ? 0 : 1;
      if (finalCount)
        speech.emit({
          runId: 'run-1',
          type: 'final',
          sequence: 1,
          text: '完整',
          startMs: 200,
          endMs: kind === 'missing tail' ? 500 : 1200,
        });
      const audioBytes = 50 * 640 + 12800;
      const end = () =>
        speech.emit({
          runId: 'run-1',
          type: 'end',
          summary: {
            event: 'speech_end',
            reason: 'finish_timeout',
            durationMs: 1500,
            audioBytes,
            finalCount,
          },
        });
      let finishBudget = 0;
      window.pressay.voice.finishSpeech = async (_, budget) => {
        finishBudget = budget;
        if (kind !== 'late end') end();
        return {
          result: 'timeout' as const,
          audioBytes,
          finalCount,
          partialCount: kind === 'missing event' ? 1 : 0,
        };
      };
      channel.stop();
      await vi.advanceTimersByTimeAsync(0);
      expect(finishBudget).toBe(15_000);
      if (kind === 'late end') end();
      expect(events.onFileRecovery).toHaveBeenCalledOnce();
      expect(
        socket.sent.map((v) => JSON.parse(String(v))).filter((v) => v.type === 'stop'),
      ).toHaveLength(0);
      expect(events.onResult).not.toHaveBeenCalled();
      channel.dispose();
    },
  );
  it.each([
    '缺尾',
    '静音',
    '补齐',
    '未决',
    '竞速',
    '截止',
    '事件乱序',
    '漏事件',
    '字节不符',
    '回执完整',
  ] as const)('8.102 秒录音在%s场景核对实时胜出、文件恢复与唯一停止', async (kind) => {
    const events = recordingCallbacks();
    events.onFileRecovery.mockImplementation(() => new Promise(() => {}));
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    const t = ticket();
    if (kind === '截止') t.config.flow = 'segmented';
    speech.open.mockResolvedValueOnce({ supportsAudioProgress: true });
    const connected = channel.connect(t);
    const socket = await establish();
    await connected;
    for (let i = 0; i < 406; i++) {
      const count = i === 405 ? 32 : 320;
      const level =
        (kind === '静音' || ['事件乱序', '漏事件', '字节不符', '回执完整'].includes(kind)) &&
        i > 154
          ? 0
          : i % 2
            ? 0.2
            : 0.03;
      pushPcmSamples(
        channel,
        Float32Array.from({ length: count }, (_, j) => (j % 2 ? level : -level)),
        16000,
      );
      await events.onRecordingFrame.mock.results.at(-1)?.value;
    }
    speech.emit({ runId: 'run-1', type: 'audio_progress', processedAudioMs: 8302 });
    speech.emit({
      runId: 'run-1',
      type: 'final',
      sequence: kind === '事件乱序' ? 2 : 1,
      text: '就是这个同事他去设置 Mac',
      endMs: 3302,
    });
    if (kind === '未决' || kind === '竞速' || kind === '补齐')
      speech.emit({
        runId: 'run-1',
        type: 'partial',
        text: 'mini 的时候有什么重要准备工作',
        endMs: 8302,
      });
    const delay = kind === '竞速' ? 6600 : kind === '截止' ? 500 : 816;
    speech.finish.mockImplementationOnce(
      () =>
        new Promise((resolve) =>
          setTimeout(() => {
            if (kind === '补齐' || kind === '漏事件')
              speech.emit({
                runId: 'run-1',
                type: 'final',
                text: 'mini 的时候有什么重要准备工作没有完成吗？',
                endMs: 8302,
              });
            resolve(kind === '截止' ? 'timeout' : 'finalized');
          }, delay),
        ),
    );
    if (['事件乱序', '漏事件', '字节不符', '回执完整'].includes(kind))
      window.pressay.voice.finishSpeech = async () => ({
        result: 'finalized',
        audioBytes: 406 * 640 + 12800 - (kind === '字节不符' ? 640 : 0),
        finalCount: kind === '漏事件' ? 2 : 1,
        partialCount: 0,
      });
    channel.stop();
    await vi.advanceTimersByTimeAsync(delay);
    const safe = !['截止', '事件乱序', '漏事件', '字节不符'].includes(kind);
    expect(events.onRecordingFrame).toHaveBeenCalledTimes(406);
    expect(events.onFileRecovery).toHaveBeenCalledTimes(safe && kind !== '竞速' ? 0 : 1);
    expect(socket.sent.filter((v) => JSON.parse(String(v)).type === 'stop')).toHaveLength(
      safe ? 1 : 0,
    );
    expect(events.onResult).not.toHaveBeenCalled();
    if (safe) {
      const text = socket.sent
        .map((v) => JSON.parse(String(v)))
        .filter((m) => m.type === 'transcript_final')
        .map((m) => m.text)
        .join('');
      expect(text).toBe(
        '就是这个同事他去设置 Mac' +
          (kind === '补齐' ? 'mini 的时候有什么重要准备工作没有完成吗？' : ''),
      );
    }
    if (!safe)
      expect(events.onRuntime).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'realtime_asr_attempt',
          result: kind === '截止' ? 'timeout' : 'incomplete',
        }),
      );
    channel.dispose();
  });
  it('文件恢复失败时保留实时尾部并标记部分交付', async () => {
    const events = recordingCallbacks();
    events.onFileRecovery.mockRejectedValueOnce(new Error('offline'));
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    const connected = channel.connect(ticket());
    await establish();
    await connected;
    frame(channel);
    speech.emit({ runId: 'run-1', type: 'final', text: '前半段' });
    speech.emit({ runId: 'run-1', type: 'partial', text: '后半段' });
    speech.finish.mockResolvedValueOnce('timeout');
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(events.onError).not.toHaveBeenCalled();
    expect(events.onResult).toHaveBeenCalledWith(
      expect.objectContaining({ refinedText: '前半段后半段' }),
    );
    expect(events.onRuntime).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'result_ready', coverage: 'partial' }),
    );
    channel.dispose();
  });
  it('预录占用样本额度，硬停送达前超出的帧不落盘也不上传，照常封口', async () => {
    const events = recordingCallbacks();
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    const samples = 320;
    const frames = SPEECH_RECORDING_MAX_SAMPLES / samples;
    for (let i = 0; i < 15; i++) frame(channel);
    channel.confirmRecording();
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    for (let i = 15; i < frames; i++) {
      frame(channel);
      if (i % 100 === 0) {
        await Promise.resolve();
        await Promise.resolve();
      }
    }
    const sent = speech.send.mock.calls.length;
    expect(sent).toBeGreaterThanOrEqual(frames);
    for (let i = 0; i < 16; i++) frame(channel);
    expect(speech.send).toHaveBeenCalledTimes(sent);
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);
    expect(events.onRecordingFrame).toHaveBeenCalledTimes(frames);
    expect(events.onRecordingSeal).toHaveBeenCalledWith(true, frames, SPEECH_RECORDING_MAX_SAMPLES);
    expect(events.onError).not.toHaveBeenCalled();
    channel.dispose();
  });

  async function failRealtimeBeforeRecording(channel: AudioChannel): Promise<void> {
    speech.open.mockRejectedValueOnce(new Error('provider unavailable'));
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
  }

  it('额度备用只录音，停止后直接走文件识别且不建立实时供应商连接', async () => {
    const events = recordingCallbacks();
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    channel.startQuotaBackup();
    frame(channel);

    expect(events.onRecordingFrame).toHaveBeenCalledOnce();
    expect(events.onFileRecovery).not.toHaveBeenCalled();
    expect(speech.open).not.toHaveBeenCalled();
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onFileRecovery).toHaveBeenCalledOnce();
    expect(speech.open).not.toHaveBeenCalled();
    channel.dispose();
  });

  it('录音中断流先重连保住实时预览，不报告 fallback；停止后因已知缺口整段文件恢复，只报告一次', async () => {
    const events = recordingCallbacks();
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    frame(channel);
    speech.emit({ runId: 'run-1', type: 'error', code: 'closed', retryable: true });

    expect(
      events.onRuntime.mock.calls.filter(([event]) => event.event === 'file_asr_started'),
    ).toHaveLength(0);
    expect(
      events.onRuntime.mock.calls.filter(
        ([event]) => event.event === 'speech_stream_lost' && event.reason === 'error',
      ),
    ).toHaveLength(1);
    expect(events.onFileRecovery).not.toHaveBeenCalled();
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onFileRecovery).toHaveBeenCalledOnce();
    expect(
      events.onRuntime.mock.calls.filter(([event]) => event.event === 'file_asr_started'),
    ).toHaveLength(1);
    channel.dispose();
  });

  it('票据禁用文件恢复且实时建连失败时直接失败，不启动文件识别', async () => {
    const events = recordingCallbacks();
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    speech.open.mockRejectedValueOnce(new Error('unavailable'));
    const connecting = channel.connect({ ...ticket(), fileRecoveryEnabled: false });
    await establish();
    await expect(connecting).rejects.toThrow();
    expect(events.onError).toHaveBeenCalledOnce();
    expect(events.onFileRecovery).not.toHaveBeenCalled();
    expect(events.onRuntime).not.toHaveBeenCalledWith({ event: 'file_asr_started' });
    channel.dispose();
  });

  it('[pressay-rf-2026-11-02] 票据尚未返回就按停，保留短句等待建连，不立即上传文件', async () => {
    const events = recordingCallbacks();
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    frame(channel);
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onFileRecovery).not.toHaveBeenCalled();
    expect(speech.finish).not.toHaveBeenCalled();
    expect(events.onError).not.toHaveBeenCalled();
    const connecting = channel.connect({ ...ticket(), fileRecoveryEnabled: false });
    await vi.advanceTimersByTimeAsync(speechFallbackDelayMs(20));

    expect(events.onFileRecovery).not.toHaveBeenCalled();
    const socket = await establish();
    await connecting;
    await vi.advanceTimersByTimeAsync(0);

    expect(speech.finish).toHaveBeenCalledOnce();
    expect(events.onAsrFinished).toHaveBeenCalledOnce();
    expect(events.onFileRecovery).not.toHaveBeenCalled();
    expect(socket.sent.map((item) => JSON.parse(String(item)).type)).toContain('stop');
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '你好。',
        detectedLanguage: 'zh',
        wordCount: 2,
        quality: 'formatted',
      }),
    });

    expect(events.onResult).toHaveBeenCalledOnce();
    channel.dispose();
  });

  it('[pressay-rf-2026-11-02] 等票据期间文件 ASR 已胜出，迟到票据不能复活实时分支', async () => {
    let selected!: (value: { text: string; ticket: null }) => void;
    const events = {
      ...recordingCallbacks(),
      onFileRecovery: vi.fn(async () => ({ text: '你好', ticket: null })),
      onFileRecoverySelected: vi.fn<NonNullable<AudioChannelCallbacks['onFileRecoverySelected']>>(
        () =>
          new Promise((resolve) => {
            selected = resolve;
          }),
      ),
    };
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    frame(channel);
    channel.stop();
    await vi.advanceTimersByTimeAsync(speechFallbackDelayMs(20));

    expect(events.onAsrFinished).toHaveBeenCalledOnce();
    expect(events.onResult).not.toHaveBeenCalled();

    await channel.connect(ticket());

    expect(speech.open).not.toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(0);
    selected({ text: '你好', ticket: null });
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onResult).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ refinedText: '你好' }),
    );
    channel.dispose();
  });

  it.each([
    { label: '轻声', amplitude: 0.005, text: '你好' },
    { label: '低增益', amplitude: 0.03, text: '你好' },
    { label: '正常音量', amplitude: 0.2, text: '你好' },
    { label: '完全静音', amplitude: 0, text: '' },
    { label: '响声但 ASR 无文字', amplitude: 0.2, text: '' },
  ])(
    '[pressay-rf-2026-11-02] $label 短口述快速结束，完整排空并等待 ASR 后才结算',
    async ({ amplitude, text }) => {
      const opened: MicrophoneCapture[] = [];
      let seal!: () => void;
      let finalize!: (value: 'finalized') => void;
      vi.spyOn(MicrophoneCapture.prototype, 'open').mockImplementation(async function (
        this: MicrophoneCapture,
      ) {
        opened.push(this);
      });
      vi.spyOn(MicrophoneCapture.prototype, 'seal').mockImplementation(
        () =>
          new Promise((resolve) => {
            seal = resolve;
          }),
      );
      speech.finish.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finalize = resolve;
          }),
      );
      const events = recordingCallbacks();
      const channel = new AudioChannel(null, events as AudioChannelCallbacks);
      channel.confirmRecording();
      await channel.prepare(null);
      const input = opened[0] as unknown as {
        onSamples(samples: Float32Array, sampleRate: number): void;
      };
      // A short oral statement arrives within 200ms before the handshake, and the volume does not affect whether it is retained or submitted.
      input.onSamples(new Float32Array(3_200).fill(amplitude), 16_000);
      // Speaking will bypass the microphone check; if the entire device is silent during recording, T_speak will not be activated. In cases of silence, the entire segment will be retained for a follow-up report.
      if (amplitude > 0) expect(events.onCapturing).toHaveBeenCalledOnce();
      else expect(events.onCapturing).not.toHaveBeenCalled();
      const connecting = channel.connect(ticket());
      channel.stop();
      channel.stop();

      expect(speech.finish).not.toHaveBeenCalled();
      expect(events.onRecordingSeal).not.toHaveBeenCalled();
      expect(events.onResult).not.toHaveBeenCalled();
      expect(events.onError).not.toHaveBeenCalled();

      // 73 tail samples have been collected within the authorized range, still present on the message port when stopped.
      input.onSamples(new Float32Array(73).fill(amplitude / 2), 16_000);
      seal();
      await vi.advanceTimersByTimeAsync(0);

      expect(events.onCapturing).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          liveReason: amplitude > 0 ? 'immediate' : 'stopped',
          trimmedMs: 0,
        }),
      );
      expect(speech.finish).not.toHaveBeenCalled();
      const socket = await establish();
      await connecting;
      await vi.advanceTimersByTimeAsync(0);

      expect(events.onRecordingSeal).toHaveBeenCalledWith(true, 11, 3_273);
      expect(
        events.onRecordingFrame.mock.calls.reduce((sum, [, bytes]) => sum + bytes.byteLength, 0),
      ).toBe(3_273 * 2);
      const sent = speech.send.mock.calls.map(([, bytes]) => bytes as Uint8Array);

      expect(sent.map((bytes) => bytes.byteLength)).toEqual([
        6_400,
        ...new Array(11).fill(640),
        6_400,
      ]);
      const first = new DataView(sent[1]!.buffer, sent[1]!.byteOffset, sent[1]!.byteLength);
      const tail = new DataView(sent[11]!.buffer, sent[11]!.byteOffset, sent[11]!.byteLength);

      expect(first.getInt16(0, true)).toBe(Math.trunc(Math.fround(amplitude) * 0x7fff));
      expect(tail.getInt16(72 * 2, true)).toBe(Math.trunc(Math.fround(amplitude / 2) * 0x7fff));
      expect(tail.getInt16(73 * 2, true)).toBe(0);
      expect(speech.finish).toHaveBeenCalledOnce();
      expect(socket.sent.map((item) => JSON.parse(String(item)).type)).not.toContain('stop');
      expect(events.onAsrFinished).not.toHaveBeenCalled();
      expect(events.onResult).not.toHaveBeenCalled();

      if (text) speech.emit({ runId: 'run-1', type: 'final', text, language: 'zh' });
      finalize('finalized');
      await vi.advanceTimersByTimeAsync(0);

      expect(events.onAsrFinished).toHaveBeenCalledOnce();
      expect(
        socket.sent.map((item) => JSON.parse(String(item)).type).filter((type) => type === 'stop'),
      ).toHaveLength(1);
      expect(events.onFileRecovery).not.toHaveBeenCalled();
      if (text) {
        const types = socket.sent.map((item) => JSON.parse(String(item)).type);
        expect(types.indexOf('transcript_final')).toBeLessThan(types.indexOf('stop'));
        socket.onmessage?.({
          data: JSON.stringify({
            type: 'refined',
            refinedText: '你好。',
            detectedLanguage: 'zh',
            wordCount: 2,
            quality: 'formatted',
          }),
        });
        expect(events.onResult).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ refinedText: '你好。' }),
        );
        expect(events.onError).not.toHaveBeenCalled();
      } else {
        socket.onmessage?.({
          data: JSON.stringify({
            type: 'error',
            reason: 'no_speech_detected',
            message: 'No speech detected',
            retryable: false,
          }),
        });
        expect(events.onError).toHaveBeenCalledExactlyOnceWith(
          expect.any(String),
          false,
          'no_speech_detected',
        );
        expect(events.onResult).not.toHaveBeenCalled();
      }
      channel.dispose();
    },
  );

  it('内置麦克风冷启动的爆音与设备静音窗不进录音和 ASR，真实开麦点（T_speak）才报开始录音', async () => {
    const opened: MicrophoneCapture[] = [];
    let seal!: () => void;
    vi.spyOn(MicrophoneCapture.prototype, 'open').mockImplementation(async function (
      this: MicrophoneCapture,
    ) {
      opened.push(this);
    });
    vi.spyOn(MicrophoneCapture.prototype, 'seal').mockImplementation(
      () =>
        new Promise((resolve) => {
          seal = resolve;
        }),
    );
    const events = recordingCallbacks();
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    await channel.prepare(null);
    const input = opened[0] as unknown as {
      onSamples(samples: Float32Array, sampleRate: number): void;
    };
    // 640 rendering zero + 1760 decaying boom sound + 800 tails below -100 dBFS = 200 ms device startup sample, followed by 3200 real samples.
    const startup = new Float32Array(3_200);
    for (let index = 640; index < 2_400; index += 1)
      startup[index] = 3e-3 * 0.3 ** ((index - 640) / 160);
    for (let index = 2_400; index < 3_200; index += 1) startup[index] = 5e-9;
    for (let start = 0; start < startup.length; start += 128)
      input.onSamples(startup.subarray(start, start + 128), 16_000);
    // The first piece of audio has been collected, but no sound can be heard through the microphone: No start recording notification, neither the capsule sound nor the readiness sound appear.
    expect(events.onCapturing).not.toHaveBeenCalled();
    for (let start = 0; start < 3_200; start += 128)
      input.onSamples(new Float32Array(128).fill(0.2), 16_000);

    expect(events.onCapturing).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ liveReason: 'startup_mute', trimmedMs: 200 }),
    );
    const timing = events.onCapturing.mock.calls[0]![0] as {
      firstSampleMs: number;
      deviceLiveMs: number;
    };

    expect(timing.deviceLiveMs).toBe(timing.firstSampleMs + 200);
    const connecting = channel.connect(ticket());
    channel.stop();
    seal();
    await vi.advanceTimersByTimeAsync(0);
    await establish();
    await connecting;
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onRecordingSeal).toHaveBeenCalledWith(true, 10, 3_200);
    const first = events.onRecordingFrame.mock.calls[0]![1] as Uint8Array;

    expect(new DataView(first.buffer, first.byteOffset, first.byteLength).getInt16(0, true)).toBe(
      Math.trunc(Math.fround(0.2) * 0x7fff),
    );
    expect(events.onCapturing).toHaveBeenCalledOnce();
    channel.dispose();
  });

  it('[pressay-rf-2026-11-02] 首个 PCM 前正常停止也封口并等待 ASR，不能直接取消', async () => {
    vi.spyOn(MicrophoneCapture.prototype, 'open').mockResolvedValue();
    vi.spyOn(MicrophoneCapture.prototype, 'seal').mockResolvedValue();
    let finalize!: (value: 'finalized') => void;
    speech.finish.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finalize = resolve;
        }),
    );
    const events = recordingCallbacks();
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    await channel.prepare(null);
    const connecting = channel.connect(ticket());
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onCapturing).not.toHaveBeenCalled();
    expect(speech.finish).not.toHaveBeenCalled();
    expect(events.onError).not.toHaveBeenCalled();
    const socket = await establish();
    await connecting;
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onRecordingSeal).toHaveBeenCalledWith(true, 0, 0);
    expect(speech.finish).toHaveBeenCalledOnce();
    expect(events.onAsrFinished).not.toHaveBeenCalled();
    finalize('finalized');
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onAsrFinished).toHaveBeenCalledOnce();
    expect(socket.sent.map((item) => JSON.parse(String(item)).type)).toEqual(['start', 'stop']);
    expect(events.onFileRecovery).not.toHaveBeenCalled();
    channel.dispose();
  });

  it.each([
    { scenario: '先确认再停止', confirmed: true },
    { scenario: '先停止再确认', confirmed: false },
  ])(
    'pressay-rf-2026-10-30-2：$scenario，等待 worklet 尾样本后才封口和结束 ASR',
    async ({ confirmed }) => {
      const opened: MicrophoneCapture[] = [];
      let sealed!: () => void;
      vi.spyOn(MicrophoneCapture.prototype, 'open').mockImplementation(async function (
        this: MicrophoneCapture,
      ) {
        opened.push(this);
      });
      vi.spyOn(MicrophoneCapture.prototype, 'seal').mockImplementation(
        () =>
          new Promise((resolve) => {
            sealed = resolve;
          }),
      );
      const events = recordingCallbacks();
      const channel = new AudioChannel(null, events as AudioChannelCallbacks);
      if (confirmed) channel.confirmRecording();
      await channel.prepare(null);
      const connecting = channel.connect(ticket());
      await establish();
      await connecting;
      const input = opened[0] as unknown as {
        onSamples(samples: Float32Array, sampleRate: number): void;
      };
      input.onSamples(new Float32Array(128).fill(0.25), 16_000);
      channel.stop();
      channel.stop();
      if (!confirmed) channel.confirmRecording();

      expect(speech.finish).not.toHaveBeenCalled();
      expect(events.onRecordingSeal).not.toHaveBeenCalled();
      // This is the last quantum that is collected before stopping, still in the message port.
      input.onSamples(new Float32Array(73).fill(0.5), 16_000);
      sealed();
      await vi.advanceTimersByTimeAsync(0);

      expect(events.onRecordingFrame).toHaveBeenCalledOnce();
      const bytes = events.onRecordingFrame.mock.calls[0]![1] as Uint8Array;

      expect(bytes.byteLength).toBe(201 * 2);
      const pcm = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

      expect(pcm.getInt16(0, true)).toBe(8191);
      expect(pcm.getInt16(128 * 2, true)).toBe(16383);
      expect(events.onRecordingSeal).toHaveBeenCalledWith(true, 1, 201);
      expect(speech.finish).toHaveBeenCalledOnce();
      input.onSamples(new Float32Array(320), 16_000);

      expect(events.onRecordingFrame).toHaveBeenCalledOnce();
      channel.dispose();
    },
  );

  it('采音封口失败不交付缺音录音，也不结束 ASR 为成功', async () => {
    vi.spyOn(MicrophoneCapture.prototype, 'open').mockResolvedValue();
    vi.spyOn(MicrophoneCapture.prototype, 'seal').mockRejectedValue(new Error('failed'));
    const events = recordingCallbacks();
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    await channel.prepare(null);
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onError).toHaveBeenCalledWith(
      '语音服务暂时不可用，请重试',
      false,
      'capture_failed',
    );
    expect(events.onRecordingSeal).toHaveBeenCalledWith(false, 0, 0);
    expect(events.onFileRecovery).not.toHaveBeenCalled();
    expect(speech.finish).not.toHaveBeenCalled();
    channel.dispose();
  });
  it.each([
    { scenario: '文件恢复成功', recovered: true },
    { scenario: '文件恢复失败', recovered: false },
  ])('编码故障后$scenario时，最终结果只交付或归因编码失败一次', async ({ recovered }) => {
    const events = {
      ...recordingCallbacks(),
      onFileRecovery: vi.fn(async () => (recovered ? { text: '完整原话', ticket: null } : null)),
    };
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    const connected = channel.connect(ticket());
    await establish();
    await connected;
    frame(channel);
    speech.emit({ runId: 'run-1', type: 'error', code: 'audio_encoding_failed', retryable: false });
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onFileRecovery).toHaveBeenCalledOnce();
    if (recovered) {
      expect(events.onResult).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ refinedText: '完整原话', quality: 'raw_recovery' }),
      );
      expect(events.onError).not.toHaveBeenCalled();
    } else {
      expect(events.onResult).not.toHaveBeenCalled();
      expect(events.onError).toHaveBeenCalledExactlyOnceWith(
        '语音服务暂时不可用，请重试',
        false,
        'audio_encoding_failed',
      );
    }
    channel.dispose();
  });
  it.each([0, 1, 2, 3])('停止时落后 %i × 3000ms，仅在 1 秒后发起竞速', async (gap) => {
    const events = recordingCallbacks();
    events.onFileRecovery.mockImplementation(() => new Promise(() => {}));
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    speech.open.mockResolvedValueOnce({ supportsAudioProgress: true });
    speech.finish.mockImplementationOnce(() => new Promise(() => {}));
    channel.confirmRecording();
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    for (let i = 0; i < 450; i++) {
      // 450 audio frames of 20ms each form 3 virtual blocks.
      frame(channel);
      // Wait for the preservation callback to complete to avoid synchronizing the filling of the write queue with the 9-second audio trigger capacity limit.
      await events.onRecordingFrame.mock.results.at(-1)?.value;
    }
    speech.emit({
      runId: 'run-1',
      type: 'audio_progress',
      processedAudioMs: 200 + (3 - gap) * 3_000,
    });
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(speech.finish).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(999);
    expect(events.onFileRecovery).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(events.onFileRecovery).toHaveBeenCalledOnce();
    expect(speech.abort).not.toHaveBeenCalled();
    channel.dispose();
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
    const events = recordingCallbacks();
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    speech.open.mockResolvedValueOnce({ supportsAudioProgress: true });
    speech.finish.mockImplementationOnce(() => new Promise(() => {}));
    channel.confirmRecording();
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    for (let remaining = samples; remaining > 0; remaining -= 320) {
      frame(channel, Math.min(remaining, 320));
      await events.onRecordingFrame.mock.results.at(-1)?.value;
    }
    speech.emit({ runId: 'run-1', type: 'audio_progress', processedAudioMs: 200 + processedMs });
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onFileRecovery).toHaveBeenCalledTimes(0);
    expect(speech.finish).toHaveBeenCalledTimes(1);
    channel.dispose();
  });
  it.each(['文件', '实时'] as const)(
    '文件竞速期间文字通道断开且接续超时，仍等待%s识别成功并只交付一次',
    async (winner) => {
      let recover!: (value: { text: string; ticket: null }) => void;
      let finish!: (value: 'finalized') => void;
      const recovery = new Promise<{ text: string; ticket: null }>((resolve) => {
        recover = resolve;
      });
      const events = {
        ...recordingCallbacks(),
        onFileRecovery: vi.fn(() => recovery),
        onFileRecoveryCancelled: vi.fn(),
      };
      speech.finish.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        }),
      );
      const channel = new AudioChannel(null, events as AudioChannelCallbacks);
      channel.confirmRecording();
      const connecting = channel.connect(ticket());
      const socket = await establish();
      await connecting;
      frame(channel);
      channel.stop();
      const delay = speechFallbackDelayMs(20);
      await vi.advanceTimersByTimeAsync(delay);
      expect(events.onFileRecovery).toHaveBeenCalledOnce();
      socket.close();
      socket.onclose?.();
      await vi.advanceTimersByTimeAsync(SPEECH_FLOW_RECONNECT_AFTER_STOP_BUDGET_MS - delay + 1);
      expect(events.onError).not.toHaveBeenCalled();
      expect(events.onResult).not.toHaveBeenCalled();
      expect(events.onFileRecoveryCancelled).not.toHaveBeenCalled();
      if (winner === '实时') {
        speech.emit({ runId: 'run-1', type: 'final', text: '实时全文' });
        finish('finalized');
        await vi.advanceTimersByTimeAsync(0);
      }
      recover({ text: '文件全文', ticket: null });
      await vi.advanceTimersByTimeAsync(0);
      finish('finalized');
      await vi.advanceTimersByTimeAsync(0);
      expect(events.onResult).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ refinedText: winner + '全文', quality: 'raw_recovery' }),
      );
      expect(events.onError).not.toHaveBeenCalled();
      expect(events.onFileRecoveryCancelled).toHaveBeenCalledTimes(winner === '实时' ? 1 : 0);
      channel.dispose();
    },
  );

  it.each(['realtime', 'file', 'file-failure', 'realtime-failure', 'empty-file'] as const)(
    '延迟竞速 %s，只认领完整 ASR 且取消败者',
    async (scenario) => {
      let finish!: (value: 'finalized' | 'closed') => void;
      let recover!: (value: { text: string; ticket: null } | null) => void;
      const events = {
        ...recordingCallbacks(),
        onFileRecoveryCancelled: vi.fn(),
        onFileRecoverySelected: vi.fn(async () => null),
        onFileRecovery: vi.fn(
          () =>
            new Promise<{ text: string; ticket: null } | null>((resolve) => {
              recover = resolve;
            }),
        ),
      };
      speech.open.mockResolvedValueOnce({ supportsAudioProgress: true });
      speech.finish.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const channel = new AudioChannel(null, events as AudioChannelCallbacks);
      channel.confirmRecording();
      const connecting = channel.connect(ticket());
      const original = await establish();
      await connecting;
      frame(channel);
      speech.emit({ runId: 'run-1', type: 'audio_progress', processedAudioMs: 220 });
      speech.emit({ runId: 'run-1', type: 'final', text: '实时完整文字' });
      channel.stop();
      await vi.advanceTimersByTimeAsync(0);

      expect(speech.finish).toHaveBeenCalledWith('run-1', speechRealtimeDeadlineMs(20));

      await vi.advanceTimersByTimeAsync(speechFallbackDelayMs(20) - 1);

      expect(events.onFileRecovery).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);

      expect(events.onFileRecovery).toHaveBeenCalledOnce();
      expect(speech.abort).not.toHaveBeenCalled();
      expect(
        events.onRuntime.mock.calls.filter(([event]) => event.event === 'file_asr_started'),
      ).toHaveLength(1);
      if (scenario === 'file' || scenario === 'realtime-failure') {
        if (scenario === 'realtime-failure') {
          finish('closed');
          await vi.advanceTimersByTimeAsync(0);
        }
        recover({ text: '文件完整文字', ticket: null });
        await vi.advanceTimersByTimeAsync(0);
        expect(speech.abort).toHaveBeenCalled();
        expect(events.onFileRecoverySelected).toHaveBeenCalledOnce();
        expect(events.onStableTranscript).toHaveBeenLastCalledWith('文件完整文字');
        finish('finalized');
        await vi.advanceTimersByTimeAsync(0);
        expect(events.onAsrFinished).toHaveBeenCalledOnce();
      } else {
        if (scenario === 'file-failure') recover(null);
        if (scenario === 'empty-file') recover({ text: '', ticket: null });
        await vi.advanceTimersByTimeAsync(0);
        expect(speech.abort).not.toHaveBeenCalled();
        expect(events.onError).not.toHaveBeenCalled();
        finish('finalized');
        await vi.advanceTimersByTimeAsync(0);
        expect(events.onFileRecoveryCancelled).toHaveBeenCalledOnce();
        expect(
          original.sent
            .map((item) => JSON.parse(String(item)).type)
            .filter((type) => type === 'stop'),
        ).toHaveLength(1);
        if (scenario === 'realtime') {
          recover({ text: '迟到文件', ticket: null });
          await vi.advanceTimersByTimeAsync(0);
        }
        expect(events.onFileRecoverySelected).not.toHaveBeenCalled();
        expect(events.onStableTranscript).not.toHaveBeenLastCalledWith('迟到文件');
      }
      channel.dispose();
    },
  );
  it('确认前仅内存，封口只写真实采样，人工ASR首尾静音不进入文件', async () => {
    const events = recordingCallbacks();
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    frame(channel);

    expect(events.onRecordingFrame).not.toHaveBeenCalled();
    channel.confirmRecording();
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    pushPcmSamples(channel, new Float32Array(11).fill(0.25), 16_000);
    speech.emit({ runId: 'run-1', type: 'final', text: '完整', language: 'zh' });
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(
      events.onRecordingFrame.mock.calls.map(
        (call) => (call as unknown as [number, Uint8Array])[1].byteLength,
      ),
    ).toEqual([640, 22]);
    expect(events.onRecordingSeal).toHaveBeenCalledWith(true, 2, 331);
    expect(events.onFileRecovery).not.toHaveBeenCalled();
    channel.dispose();
  });
  it('ASR 完成立即上报，不等待录音封口或文字终稿', async () => {
    const events = recordingCallbacks();
    let sealed!: () => void;
    events.onRecordingSeal.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          sealed = () => resolve(undefined);
        }),
    );
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    speech.emit({ runId: 'run-1', type: 'final', text: '完整', language: 'zh' });
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onRecordingSeal).toHaveBeenCalledOnce();
    expect(events.onAsrFinished).toHaveBeenCalledOnce();
    expect(events.onResult).not.toHaveBeenCalled();
    sealed();
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onAsrFinished).toHaveBeenCalledOnce();
    channel.dispose();
  });
  it('实时队列溢出仍继续本地录音，直到用户停止才上传', async () => {
    const events = recordingCallbacks();
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    const stopMic = vi.fn();
    (channel as unknown as { capture: { microphone: unknown } }).capture.microphone = {
      seal: async () => undefined,
      dispose: stopMic,
    };
    for (let index = 0; index < 1600; index += 1) {
      frame(channel);
      if (index % 50 === 0) await vi.advanceTimersByTimeAsync(0);
    }

    expect(events.onError).not.toHaveBeenCalled();
    expect(events.onForcedStop).not.toHaveBeenCalled();
    expect(events.onFileRecovery).not.toHaveBeenCalled();
    expect(stopMic).not.toHaveBeenCalled();
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(stopMic).toHaveBeenCalledOnce();
    expect(events.onFileRecovery).toHaveBeenCalledOnce();
    expect(events.onRecordingSeal).toHaveBeenCalledWith(true, 1600, 512000);
    channel.dispose();
  });
  it.each([true, false])(
    'inline file result survives stale realtime events and respects cancellation (%s)',
    async (cancel) => {
      const events = recordingCallbacks();
      const result = {
        type: 'refined',
        refinedText: '不要转账五千。',
        detectedLanguage: 'zh',
        wordCount: 6,
        quality: 'formatted',
      } as const;
      let release = () => {};
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const channel = new AudioChannel(null, {
        ...events,
        onFileRecoverySelected: async () => {
          await pending;
          return {
            text: '不要转账五千',
            ticket: { ...ticket(), speechProvider: null, fileResult: result },
          };
        },
      } as AudioChannelCallbacks);
      channel.confirmRecording();
      const connected = channel.connect(ticket());
      const original = await establish();
      await connected;
      frame(channel);
      speech.finish.mockResolvedValueOnce('timeout');
      channel.stop();
      await vi.advanceTimersByTimeAsync(0);
      if (cancel) channel.cancel();
      release();
      await vi.advanceTimersByTimeAsync(0);
      original.onmessage?.({ data: JSON.stringify({ ...result, refinedText: 'stale' }) });
      expect(events.onResult).toHaveBeenCalledTimes(cancel ? 0 : 1);
      if (!cancel)
        expect(events.onResult).toHaveBeenCalledWith(
          expect.objectContaining({ refinedText: result.refinedText }),
        );
      channel.dispose();
    },
  );
  it('失败收尾用整段文件重建纯文字通道，旧文字和迟到终稿不重复交付', async () => {
    const events = recordingCallbacks();
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    const connecting = channel.connect(ticket());
    const original = await establish();
    await connecting;
    frame(channel);
    speech.emit({ runId: 'run-1', type: 'final', text: '旧片段' });
    speech.finish.mockResolvedValueOnce('timeout');
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onFileRecovery).toHaveBeenCalledOnce();
    const textSocket = await establish(1);
    await vi.advanceTimersByTimeAsync(0);

    expect(textSocket.sent.map((item) => JSON.parse(String(item)).type)).toEqual(['start', 'stop']);
    expect(speech.open).toHaveBeenCalledOnce();
    expect(events.onStableTranscript).toHaveBeenLastCalledWith('整段完整转录。');
    const result = {
      type: 'refined',
      refinedText: '整段整理结果。',
      detectedLanguage: 'zh',
      wordCount: 7,
      quality: 'formatted',
    };
    original.onmessage?.({ data: JSON.stringify(result) });

    expect(events.onResult).not.toHaveBeenCalled();
    textSocket.onmessage?.({ data: JSON.stringify(result) });
    textSocket.onmessage?.({ data: JSON.stringify(result) });

    expect(events.onResult).toHaveBeenCalledOnce();
  });
  it('keeps retry scoped to a sealed recording and ignores stale results after cancellation', async () => {
    let accept!: (value: boolean) => void;
    let finish!: (value: { text: string; ticket: null }) => void;
    const events = {
      ...recordingCallbacks(),
      onFileRetry: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            accept = resolve;
          }),
      ),
      onFileRecovery: vi
        .fn<NonNullable<AudioChannelCallbacks['onFileRecovery']>>()
        .mockResolvedValueOnce(null)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        ),
    };
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    await failRealtimeBeforeRecording(channel);
    frame(channel);
    channel.stop();
    await vi.advanceTimersByTimeAsync(15001);
    expect(events.onFileRetry).toHaveBeenCalledOnce();
    expect(events.onFileRecovery).toHaveBeenCalledOnce();
    accept(true);
    await vi.advanceTimersByTimeAsync(180000);
    expect(events.onFileRecovery).toHaveBeenCalledTimes(2);
    expect(events.onRecordingSeal).toHaveBeenCalledOnce();
    expect(events.onError).not.toHaveBeenCalled();
    channel.cancel();
    finish({ text: 'late', ticket: null });
    await vi.advanceTimersByTimeAsync(1);
    expect(events.onResult).not.toHaveBeenCalled();
  });

  it('文件恢复等待中取消，迟到结果不能创建通道或自动交付', async () => {
    const events = recordingCallbacks();
    let resolve!: (value: Awaited<ReturnType<typeof events.onFileRecovery>>) => void;
    events.onFileRecovery.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    await failRealtimeBeforeRecording(channel);
    frame(channel);
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);
    channel.cancel();
    resolve({ text: '迟到结果', ticket: { ...ticket(), speechProvider: null } });
    await vi.advanceTimersByTimeAsync(0);

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(events.onResult).not.toHaveBeenCalled();
    expect(events.onAsrFinished).not.toHaveBeenCalled();
  });
  it('文件成功但没有单词时按无单词结算，不显示上游恢复故障或新建文字通道', async () => {
    const events = {
      ...recordingCallbacks(),
      onFileRecovery: vi.fn(async () => ({ text: '', ticket: null })),
    };
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    await failRealtimeBeforeRecording(channel);
    frame(channel);
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onAsrFinished).toHaveBeenCalledOnce();
    expect(events.onAsrFinished.mock.invocationCallOrder[0]).toBeLessThan(
      events.onError.mock.invocationCallOrder[0]!,
    );
    expect(events.onError).toHaveBeenCalledExactlyOnceWith(
      'No speech detected',
      false,
      'no_speech_detected',
    );
    expect(events.onResult).not.toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(1);
    channel.dispose();
  });
  it('文件全文已取回但整理票据失败，交付完整原话而不是旧片段', async () => {
    const events = {
      ...recordingCallbacks(),
      onFileRecovery: vi.fn(async () => ({ text: '已经完整恢复的全文。', ticket: null })),
    };
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    await failRealtimeBeforeRecording(channel);
    frame(channel);
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onStableTranscript).toHaveBeenLastCalledWith('已经完整恢复的全文。');
    expect(events.onResult).toHaveBeenCalledWith(
      expect.objectContaining({ refinedText: '已经完整恢复的全文。', quality: 'raw_recovery' }),
    );
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
  it('百炼实时票据也可恢复到百炼文件模型，由服务端能力决定授权', async () => {
    const events = recordingCallbacks();
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    const connecting = channel.connect(ticket('bailian'));
    await establish();
    await connecting;
    frame(channel);
    speech.finish.mockResolvedValueOnce('timeout');
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onFileRecovery).toHaveBeenCalledOnce();
    expect(events.onRecordingSeal).toHaveBeenCalledWith(true, 1, 320);
    channel.dispose();
  });
});

it('文件封口失败先报告 prepare 诊断，再触发任务失败收口', async () => {
  const events = {
    ...callbacks(),
    onRecordingSeal: vi.fn(async () => {
      throw new Error('disk failure');
    }),
    onFileRecovery: vi.fn(),
  };
  const channel = new AudioChannel(null, events as AudioChannelCallbacks);
  channel.confirmRecording();
  const internal = channel as unknown as {
    stopRequested: boolean;
    recoverCompleteFile(): Promise<void>;
  };
  internal.stopRequested = true;
  await internal.recoverCompleteFile();

  expect(events.onFileRecovery).not.toHaveBeenCalled();
  const index = events.onRuntime.mock.calls.findIndex(
    ([diagnostic]) => diagnostic.event === 'file_asr_prepare_failed',
  );

  expect(index).toBeGreaterThanOrEqual(0);
  expect(events.onRuntime.mock.invocationCallOrder[index]).toBeLessThan(
    events.onError.mock.invocationCallOrder[0]!,
  );
});

it.each(['closed', 'audio_encoding_failed'] as const)(
  '收尾期间 %s 保留真实故障，切换文件恢复不覆盖结果',
  async (code) => {
    const events = {
      ...callbacks(),
      onRecordingSeal: vi.fn(async () => undefined),
      onFileRecovery: vi.fn(() => new Promise(() => {})),
    };
    const channel = new AudioChannel(null, events as AudioChannelCallbacks);
    channel.confirmRecording();
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    speech.finish.mockImplementationOnce(() => new Promise(() => {}));
    channel.stop();
    await vi.waitFor(() => expect(speech.finish).toHaveBeenCalledOnce());
    speech.emit({ runId: 'run-1', type: 'error', code, retryable: true });
    const result = events.onRuntime.mock.calls
      .filter(([event]) => event.event === 'asr_finish_attempt')
      .at(-1)?.[0];

    expect(result).toMatchObject({ result: code === 'closed' ? 'closed' : 'error' });
    channel.cancel();

    expect(
      events.onRuntime.mock.calls.filter(([event]) => event.event === 'asr_finish_attempt'),
    ).toHaveLength(1);
  },
);
