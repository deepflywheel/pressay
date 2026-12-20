import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AudioChannelCallbacks } from '../../../src/renderer/audio/audio-channel.js';
import type { DesktopBridge, VoiceChannelTicket } from '../../../src/shared/ipc-contract.js';

interface ChannelDouble {
  readonly callbacks: AudioChannelCallbacks;
  serverRunId: string | null;
  readonly durationMs: number;
  readonly prepare: ReturnType<typeof vi.fn>;
  readonly connect: ReturnType<typeof vi.fn>;
  readonly dispose: ReturnType<typeof vi.fn>;
  readonly cancel: ReturnType<typeof vi.fn>;
  readonly stop: ReturnType<typeof vi.fn>;
  readonly updateContext: ReturnType<typeof vi.fn>;
  readonly updateTranslationLanguage: ReturnType<typeof vi.fn>;
  readonly confirmUpload: ReturnType<typeof vi.fn>;
  readonly confirmRecording: ReturnType<typeof vi.fn>;
}

const harness = vi.hoisted(() => ({
  channels: [] as ChannelDouble[],
  prepareGate: undefined as Promise<void> | undefined,
  voice: {
    onPrepareRequested: vi.fn<DesktopBridge['voice']['onPrepareRequested']>(),
    onTranslationLanguageUpdated: vi.fn<DesktopBridge['voice']['onTranslationLanguageUpdated']>(),
    onContextUpdated: vi.fn<DesktopBridge['voice']['onContextUpdated']>(),
    onStartRequested: vi.fn<DesktopBridge['voice']['onStartRequested']>(),
    onStopRequested: vi.fn<DesktopBridge['voice']['onStopRequested']>(),
    onCancelRequested: vi.fn<DesktopBridge['voice']['onCancelRequested']>(),
    onRecordingConfirmed: vi.fn<DesktopBridge['voice']['onRecordingConfirmed']>(),
    appendRecording: vi.fn<DesktopBridge['voice']['appendRecording']>(async () => undefined),
    sealRecording: vi.fn<DesktopBridge['voice']['sealRecording']>(async () => undefined),
    recoverFile: vi.fn<DesktopBridge['voice']['recoverFile']>(),
    reportRecovery: vi.fn<DesktopBridge['voice']['reportRecovery']>(),
    reportTranscript: vi.fn<DesktopBridge['voice']['reportTranscript']>(),
    reportSentence: vi.fn<DesktopBridge['voice']['reportSentence']>(),
    reportRefining: vi.fn<DesktopBridge['voice']['reportRefining']>(),
    reportCapturing: vi.fn<DesktopBridge['voice']['reportCapturing']>(),
    requestContextSupplement: vi.fn<DesktopBridge['voice']['requestContextSupplement']>(),
    reportRuntime: vi.fn<DesktopBridge['voice']['reportRuntime']>(),
    reportAsrFinished: vi.fn<DesktopBridge['voice']['reportAsrFinished']>(),
    reportResult: vi.fn<DesktopBridge['voice']['reportResult']>(),
    openChannel: vi.fn<DesktopBridge['voice']['openChannel']>(),
    reconnectChannel: vi.fn<DesktopBridge['voice']['reconnectChannel']>(),
    reportForcedStop: vi.fn<DesktopBridge['voice']['reportForcedStop']>(),
    reportFailure: vi.fn<DesktopBridge['voice']['reportFailure']>(),
  },
  capsule: { reportCapture: vi.fn() },
  feedback: { onSound: vi.fn() },
  playSound: vi.fn(),
  startInputReporting: vi.fn(),
}));

vi.mock('../../../src/renderer/shared/bridge.js', () => ({ bridge: () => harness }));
vi.mock('../../../src/renderer/audio/feedback-sound.js', () => ({
  getFeedbackSoundPlayer: () => ({ play: harness.playSound }),
}));
vi.mock('../../../src/renderer/audio/audio-input-report.js', () => ({
  startAudioInputReporting: harness.startInputReporting,
}));
vi.mock('../../../src/renderer/audio/audio-channel.js', () => ({
  AudioChannel: class implements ChannelDouble {
    serverRunId: string | null = null;
    readonly durationMs = 1_250;
    readonly prepare = vi.fn(() => harness.prepareGate ?? Promise.resolve());
    readonly connect = vi.fn((ticket: VoiceChannelTicket) => {
      this.serverRunId = ticket.serverRunId;
      return Promise.resolve();
    });
    readonly dispose = vi.fn();
    readonly cancel = vi.fn();
    readonly stop = vi.fn();
    readonly updateContext = vi.fn();
    readonly updateTranslationLanguage = vi.fn();
    readonly confirmUpload = vi.fn();
    readonly confirmRecording = vi.fn();

    constructor(
      _ticket: VoiceChannelTicket | null,
      readonly callbacks: AudioChannelCallbacks,
    ) {
      harness.channels.push(this);
    }
  },
}));

/** Actual execution of the renderer entry, only replacing audio capture and IPC boundaries, without turning on the microphone or audio devices. */
beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  harness.channels.length = 0;
  harness.prepareGate = undefined;
  await import('../../../src/renderer/audio/main.js');
});

async function start(runId = 'run-1'): Promise<ChannelDouble> {
  const listener = harness.voice.onStartRequested.mock.calls[0]![0];
  listener({
    runId,
    serverRunId: `wire-${runId}`,
    url: 'wss://pressay.invalid/speech',
    microphoneDeviceId: null,
    speechProvider: 'soniox',
    config: { mode: 'dictation', outputLanguage: 'auto', spokenLanguages: ['zh'], vocabulary: [] },
  });
  // "prepare" and "connect" are completed asynchronous dependencies; they wait for two continuations at the entrance."
  await Promise.resolve();
  await Promise.resolve();
  const channel = harness.channels.at(-1)!;
  expect(channel.connect).toHaveBeenCalledOnce();
  return channel;
}

function lastRecovery() {
  return harness.voice.reportRecovery.mock.calls.at(-1)?.[0];
}

describe('采音 renderer 的稳定文字恢复同步', () => {
  it('停止只传给绑定的当前任务一次，保留原生时钟证据', async () => {
    const channel = await start();
    const stop = harness.voice.onStopRequested.mock.calls[0]![0];
    const request = { runId: 'run-1', clockId: 'native', stopAtTicks: 123 };
    stop({ ...request, runId: 'stale' });
    expect(channel.stop).not.toHaveBeenCalled();
    stop(request);
    stop({ ...request, stopAtTicks: 456 });
    expect(channel.stop).toHaveBeenCalledExactlyOnceWith(request);
  });

  it('partial 只上报实时转录，尚无 stable final 时不冻结可恢复正文', async () => {
    const channel = await start();

    channel.callbacks.onTranscript('尚未确认的尾巴');

    expect(harness.voice.reportTranscript).toHaveBeenCalledExactlyOnceWith(
      'run-1',
      '尚未确认的尾巴',
    );
    expect(harness.voice.reportRecovery).not.toHaveBeenCalled();
  });

  it('stable final 无需等服务端回显，就立即冻结到 Main', async () => {
    const channel = await start();

    channel.callbacks.onStableTranscript('已经确认的原话。');

    expect(harness.voice.reportRecovery).toHaveBeenCalledExactlyOnceWith({
      runId: 'run-1',
      serverRunId: 'wire-run-1',
      rawText: '已经确认的原话。',
      runText: '已经确认的原话。',
      durationMs: 1_250,
      quality: 'raw_recovery',
    });
    expect(harness.voice.reportTranscript).not.toHaveBeenCalled();
  });

  it('stable 后的 partial 不污染失败前最后冻结的快照', async () => {
    const channel = await start();
    channel.callbacks.onStableTranscript('已经确认。');
    channel.callbacks.onTranscript('已经确认。仍在猜测');

    channel.callbacks.onError('upstream unavailable', true, 'upstream_unavailable');

    expect(lastRecovery()).toMatchObject({ rawText: '已经确认。', runText: '已经确认。' });
    expect(harness.voice.reportFailure).toHaveBeenCalledExactlyOnceWith(
      'run-1',
      'upstream unavailable',
      true,
      'upstream_unavailable',
    );
    expect(harness.voice.reportRecovery.mock.invocationCallOrder.at(-1)).toBeLessThan(
      harness.voice.reportFailure.mock.invocationCallOrder[0]!,
    );
    expect(channel.dispose).toHaveBeenCalledOnce();
  });

  it('取消保留先前的稳定快照，取消后的旧回调不能追加正文', async () => {
    const channel = await start();
    channel.callbacks.onStableTranscript('取消前已经确认。');
    channel.callbacks.onTranscript('取消前已经确认。未确认尾巴');
    const cancel = harness.voice.onCancelRequested.mock.calls[0]![0];

    cancel();
    channel.callbacks.onAsrFinished();

    expect(harness.voice.reportAsrFinished).not.toHaveBeenCalled();
    channel.callbacks.onStableTranscript('取消后迟到的内容');
    channel.callbacks.onError('late failure', true, 'internal_error');

    expect(channel.cancel).toHaveBeenCalledOnce();
    expect(channel.dispose).toHaveBeenCalledOnce();
    expect(harness.voice.reportRecovery).toHaveBeenCalledOnce();
    expect(lastRecovery()).toMatchObject({
      rawText: '取消前已经确认。',
      runText: '取消前已经确认。',
    });
    expect(harness.voice.reportFailure).not.toHaveBeenCalled();
  });

  it('空终稿随 IPC 携带的恢复快照只含稳定文字', async () => {
    const channel = await start();
    channel.callbacks.onStableTranscript('已经确认。');
    channel.callbacks.onTranscript('已经确认。尚未确认');

    channel.callbacks.onResult({
      refinedText: '',
      detectedLanguage: 'zh',
      wordCount: null,
      quality: 'formatted',
    });

    expect(harness.voice.reportResult).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        runId: 'run-1',
        refinedText: '',
        transcript: '已经确认。',
        recoverySnapshot: expect.objectContaining({ rawText: '已经确认。', runText: '已经确认。' }),
      }),
    );
    expect(lastRecovery()).toMatchObject({ rawText: '已经确认。', runText: '已经确认。' });
  });

  it('只有 partial 的空终稿不携带可恢复正文', async () => {
    const channel = await start();
    channel.callbacks.onTranscript('未确认的内容');

    channel.callbacks.onResult({
      refinedText: '',
      detectedLanguage: null,
      wordCount: null,
      quality: 'formatted',
    });

    expect(harness.voice.reportRecovery).not.toHaveBeenCalled();
    expect(harness.voice.reportResult.mock.calls[0]![0]).not.toHaveProperty('recoverySnapshot');
    expect(harness.voice.reportResult.mock.calls[0]![0].transcript).toBe('');
  });

  it('原话恢复终态的 transcript 不包含最后一条 partial', async () => {
    const channel = await start();
    channel.callbacks.onStableTranscript('稳定原话。');
    channel.callbacks.onTranscript('稳定原话。临时猜测');

    channel.callbacks.onResult({
      refinedText: '稳定原话。',
      detectedLanguage: 'zh',
      wordCount: null,
      quality: 'raw_recovery',
    });

    expect(harness.voice.reportResult).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        transcript: '稳定原话。',
        refinedText: '稳定原话。',
        quality: 'raw_recovery',
      }),
    );
  });

  it('整理快照保留稳定尾巴，重连丢弃旧 revision 后仍只保留 stable 原话', async () => {
    const channel = await start();
    channel.callbacks.onStableTranscript('第一句。第二句。');
    channel.callbacks.onTranscript('第一句。第二句。第三句尚未确认');
    channel.callbacks.onDraft({
      type: 'draft_snapshot',
      revision: 1,
      formattedText: '第一句！',
      acceptedRawChars: 4,
      quality: 'formatted',
    });

    expect(lastRecovery()).toMatchObject({
      rawText: '第一句。第二句。',
      runText: '第一句！第二句。',
    });

    channel.callbacks.onChannelReconnected();

    expect(lastRecovery()).toMatchObject({
      rawText: '第一句。第二句。',
      runText: '第一句。第二句。',
    });
  });

  it('下一条 run 开始后，旧 run 的文字、失败与终稿回调均被丢弃', async () => {
    const previous = await start('old-run');
    const current = await start('current-run');
    current.callbacks.onStableTranscript('当前原话。');
    harness.voice.reportRecovery.mockClear();

    previous.callbacks.onStableTranscript('旧稳定文字');
    previous.callbacks.onTranscript('旧 partial');
    previous.callbacks.onDraft({
      type: 'draft_snapshot',
      revision: 2,
      formattedText: '旧整理稿',
      acceptedRawChars: 5,
      quality: 'formatted',
    });
    previous.callbacks.onAsrFinished();

    expect(harness.voice.reportAsrFinished).not.toHaveBeenCalled();
    current.callbacks.onAsrFinished();

    expect(harness.voice.reportAsrFinished).toHaveBeenCalledExactlyOnceWith('current-run');
    previous.callbacks.onChannelReconnected();
    previous.callbacks.onError('old failure', true, 'internal_error');
    previous.callbacks.onResult({
      refinedText: '旧终稿',
      detectedLanguage: 'zh',
      wordCount: null,
      quality: 'formatted',
    });

    expect(harness.voice.reportRecovery).not.toHaveBeenCalled();
    expect(harness.voice.reportTranscript).not.toHaveBeenCalled();
    expect(harness.voice.reportSentence).not.toHaveBeenCalled();
    expect(harness.voice.reportFailure).not.toHaveBeenCalled();
    expect(harness.voice.reportResult).not.toHaveBeenCalled();
    current.callbacks.onError('current failure', true, 'internal_error');

    expect(lastRecovery()).toMatchObject({
      runId: 'current-run',
      rawText: '当前原话。',
      runText: '当前原话。',
    });
  });
});

it('整体强度经现有 IPC 原样传递，取消清空且旧 run 不得覆盖新反馈', async () => {
  const first = await start();
  first.callbacks.onCapturing({ micOpenMs: 1, firstSampleMs: 1 });
  first.callbacks.onLevel(0.5, 0.22);

  expect(harness.capsule.reportCapture).toHaveBeenLastCalledWith({
    level: 0.5,
    activity: 0.22,
    capturing: true,
  });
  const second = await start('run-2');
  const count = harness.capsule.reportCapture.mock.calls.length;
  first.callbacks.onLevel(1);

  expect(harness.capsule.reportCapture).toHaveBeenCalledTimes(count);
  second.callbacks.onCapturing({ micOpenMs: 1, firstSampleMs: 1 });
  second.callbacks.onLevel(0.4);
  harness.voice.onCancelRequested.mock.calls[0]![0]();

  expect(harness.capsule.reportCapture).toHaveBeenLastCalledWith({
    level: 0,
    activity: 0,
    capturing: false,
  });
});

it('预录开麦仍在途也立即建连，确认复用同一条连接', async () => {
  harness.prepareGate = new Promise(() => {});
  const listener = harness.voice.onStartRequested.mock.calls[0]![0];
  const candidate: VoiceChannelTicket = {
    runId: 'candidate',
    serverRunId: 'wire',
    url: 'wss://pressay.invalid',
    microphoneDeviceId: null,
    speechProvider: 'soniox',
    config: { mode: 'dictation', outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] },
    preparing: true,
  };
  listener(candidate);
  const channel = harness.channels.at(-1)!;

  expect(channel.connect).toHaveBeenCalledExactlyOnceWith(candidate);
  listener({ ...candidate, preparing: false });

  expect(channel.confirmUpload).toHaveBeenCalledOnce();
  expect(channel.connect).toHaveBeenCalledOnce();
});
