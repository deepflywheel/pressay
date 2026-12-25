import { describe, expect, it, vi } from 'vitest';
import { SPEECH_FLOW_REFINE_TIMEOUT_MS, speechRealtimeDeadlineMs } from '@pressay/contracts';
import {
  AudioChannel,
  type AudioChannelCallbacks,
} from '../../../src/renderer/audio/audio-channel.js';

import {
  emitPcmFrame,
  FakeWebSocket,
  callbacks,
  establish,
  network,
  speech,
  ticket,
  setupAudioChannelTest,
} from './audio-channel.fixture.js';

setupAudioChannelTest();

/**
 * Truncation: The provider stream has disappeared, but there is already a stable final on the local machine.
 * Force T_stop but still proceed as usual—identified content is delivered despite failures.
 */
describe('AudioChannel 截断', () => {
  const parse = (value: unknown): unknown => JSON.parse(String(value));
  const firstFinal = { text: '第一句。', language: 'zh', startMs: 0, endMs: 900 } as const;

  it('截断后到达的音频与迟到事件都不再进入：终稿照常从文本通道到达', async () => {
    speech.finish.mockResolvedValueOnce('closed');
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;
    emitPcmFrame(channel);
    speech.emit({ runId: 'run-1', type: 'final', ...firstFinal });

    channel.stop();
    await vi.waitFor(() =>
      expect(events.onForcedStop).toHaveBeenCalledExactlyOnceWith('speech_finish_failed'),
    );

    expect(events.onError).not.toHaveBeenCalled();
    expect(events.onRefining).toHaveBeenCalledOnce();
    expect(speech.abort).toHaveBeenCalledOnce();
    // Truncated and non-viable stream: Delayed audio and recognition events are no longer processed.
    emitPcmFrame(channel);
    speech.emit({ runId: 'run-1', type: 'final', text: '迟到。', language: 'zh' });

    expect(socket.sent.slice(1).map(parse)).toEqual([
      { type: 'asr_started' },
      { type: 'transcript_final', ...firstFinal },
      { type: 'stop' },
    ]);

    socket.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '第一句。',
        detectedLanguage: 'zh',
        wordCount: 3,
        quality: 'formatted',
      }),
    });

    expect(events.onResult).toHaveBeenCalledExactlyOnceWith({
      stopSentToFinalReceivedMs: expect.any(Number),
      stopSentAt: expect.any(Number),
      asrFinishedAt: null,
      finalReceivedAt: expect.any(Number),
      refinedText: '第一句。',
      detectedLanguage: 'zh',
      wordCount: 3,
      quality: 'formatted',
    });
  });

  it('停止后 finish 未交付 finalized 且已有 final：按截断补发终态，尾部可能丢失由回执说明', async () => {
    speech.finish.mockResolvedValueOnce('timeout');
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;
    speech.emit({ runId: 'run-1', type: 'final', ...firstFinal });

    channel.stop();
    await vi.waitFor(() => expect(socket.sent).toHaveLength(3));

    expect(events.onAsrFinished).not.toHaveBeenCalled();
    expect(events.onForcedStop).toHaveBeenCalledExactlyOnceWith('speech_finish_failed');
    expect(events.onError).not.toHaveBeenCalled();
    expect(socket.sent.slice(2).map(parse)).toEqual([{ type: 'stop' }]);
  });

  it('停止后 finish 失败且没有任何 final：仍按失败收口', async () => {
    speech.finish.mockResolvedValueOnce('closed');
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;

    channel.stop();
    await vi.waitFor(() => expect(events.onError).toHaveBeenCalledOnce());

    expect(events.onForcedStop).not.toHaveBeenCalled();
    expect(events.onAsrFinished).not.toHaveBeenCalled();
    expect(events.onError).toHaveBeenCalledWith(
      '语音服务暂时不可用，请重试',
      true,
      'connection_failed',
    );
  });

  it('两条通道都接不上：停止后预算耗尽，本机以 raw_recovery 交付原话', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const first = await establish();
    await connecting;
    emitPcmFrame(channel);
    speech.emit({ runId: 'run-1', type: 'final', ...firstFinal });
    first.onclose?.();
    speech.emit({ runId: 'run-1', type: 'error', code: 'closed', retryable: true });
    channel.stop();

    await vi.advanceTimersByTimeAsync(13_000);

    expect(events.onResult).toHaveBeenCalledExactlyOnceWith({
      refinedText: '第一句。',
      detectedLanguage: 'zh',
      wordCount: null,
      quality: 'raw_recovery',
    });
    expect(events.onForcedStop).not.toHaveBeenCalled();
    expect(events.onError).not.toHaveBeenCalled();
    expect(speech.finish).not.toHaveBeenCalled();
  });
});

describe('pressay-rf-2026-10-22-2 稳定文字恢复与终态裁决', () => {
  const sendFrame = (channel: AudioChannel) => {
    emitPcmFrame(channel);
  };
  const stops = (socket: FakeWebSocket) =>
    socket.sent.filter((value) => JSON.parse(String(value)).type === 'stop');
  const stable = () =>
    speech.emit({ runId: 'run-1', type: 'final', text: '完整原话。', language: 'zh' });

  it('临时文字已被稳定稿替代，整理超时恢复稳定原话且迟到终稿不再交付', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;
    for (const connection of ['pressay', 'asr']) {
      expect(events.onRuntime).toHaveBeenCalledWith({
        event: 'connection_ready',
        connection,
        elapsedMs: expect.any(Number),
      });
    }
    sendFrame(channel);
    speech.emit({ runId: 'run-1', type: 'partial', text: '未确认尾巴' });
    stable();

    expect(events.onStableTranscript).toHaveBeenCalledExactlyOnceWith('完整原话。');
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(SPEECH_FLOW_REFINE_TIMEOUT_MS - 1);

    expect(events.onResult).not.toHaveBeenCalled();
    const lateFinal = () =>
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'refined',
          refinedText: '迟到整理稿',
          detectedLanguage: 'zh',
          wordCount: 5,
          quality: 'formatted',
        }),
      });
    // In the synchronous delivery callback, reentrancy cannot reclaim the same final state.
    events.onResult.mockImplementation(lateFinal);
    await vi.advanceTimersByTimeAsync(1);
    lateFinal();

    expect(events.onResult).toHaveBeenCalledExactlyOnceWith({
      refinedText: '完整原话。',
      detectedLanguage: 'zh',
      wordCount: null,
      quality: 'raw_recovery',
    });
    expect(events.onError).not.toHaveBeenCalled();
    expect(events.onRuntime).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'recovery_decision',
        stage: 'refine',
        reason: 'refine_timeout',
        action: 'raw_recovery',
        provider: 'soniox',
        afterStop: true,
        stableChars: 5,
        capturedFrames: 1,
        acceptedFrames: 1,
      }),
    );
    expect(events.onRuntime).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'result_ready',
        source: 'local_raw',
        coverage: 'complete',
        quality: 'raw_recovery',
      }),
    );
  });

  it.each(['partial-only', 'command'] as const)(
    '%s 不以故障恢复伪造正文或执行指令',
    async (kind) => {
      const events = callbacks();
      const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
      const config = ticket();
      if (kind === 'command') config.config.mode = 'command';
      const connecting = channel.connect(config);
      await establish();
      await connecting;
      if (kind === 'command') stable();
      else speech.emit({ runId: 'run-1', type: 'partial', text: '尚未确认' });
      channel.stop();
      await vi.advanceTimersByTimeAsync(SPEECH_FLOW_REFINE_TIMEOUT_MS + 1);

      expect(events.onError).toHaveBeenCalledOnce();
      expect(events.onResult).not.toHaveBeenCalled();
      expect(events.onRuntime).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'recovery_decision',
          stage: kind === 'command' ? 'refine' : 'asr_finish',
          action: 'fail',
        }),
      );
    },
  );

  it('录音中发送被拒绝保留当前帧，接续成功后继续发送且只提交一次', async () => {
    const events = callbacks();
    events.onReconnectTicket.mockResolvedValue({ ticket: ticket(), retryable: true });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;
    speech.send.mockImplementationOnce(() => {
      throw new Error('ipc unavailable');
    });
    sendFrame(channel);

    expect(events.onError).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    stable();
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onRuntime).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'recovery_decision',
        reason: 'send_rejected',
        action: 'reconnect',
      }),
    );
    expect(events.onRuntime).toHaveBeenCalledWith({
      event: 'input_drained',
      capturedFrames: 1,
      acceptedFrames: 1,
    });
    expect(stops(socket)).toHaveLength(1);
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '完整原话。',
        detectedLanguage: 'zh',
        wordCount: 5,
        quality: 'formatted',
      }),
    });

    expect(events.onRuntime).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'result_ready', coverage: 'complete' }),
    );
  });

  it('尾边界发送被拒绝时截断保留文字，不走通用连接失败', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;
    stable();
    speech.send.mockImplementationOnce(() => {
      throw new Error('ipc unavailable');
    });
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onForcedStop).toHaveBeenCalledExactlyOnceWith('speech_finish_failed');
    expect(events.onError).not.toHaveBeenCalled();
    expect(stops(socket)).toHaveLength(1);
    expect(speech.finish).not.toHaveBeenCalled();
  });

  it('停止排空预备队列时发送拒绝，截断清空的帧不能重新塞回', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    sendFrame(channel);
    channel.stop();
    const socket = await establish();
    stable();
    speech.send.mockImplementationOnce(() => {
      throw new Error('ipc unavailable');
    });
    await connecting;

    expect(events.onForcedStop).toHaveBeenCalledOnce();
    expect(events.onError).not.toHaveBeenCalled();
    expect(channel.hasAudio).toBe(false);
    expect(stops(socket)).toHaveLength(1);
    expect(speech.finish).not.toHaveBeenCalled();
  });

  it('截断后旧 finish 迟到 finalized 不再发送 stop 或延长整理预算', async () => {
    let finish!: (result: 'finalized') => void;
    speech.finish.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;
    stable();
    channel.stop();
    speech.emit({ runId: 'run-1', type: 'error', code: 'closed', retryable: true });

    expect(stops(socket)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10_000);
    finish('finalized');
    await vi.advanceTimersByTimeAsync(10_000);

    expect(stops(socket)).toHaveLength(1);
    expect(events.onResult).toHaveBeenCalledOnce();
    expect(events.onAsrFinished).not.toHaveBeenCalled();
    expect(events.onRuntime).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'result_ready', coverage: 'partial' }),
    );
  });

  it('供应商认收字节不一致且无文件恢复时，保留稳定历史但禁止直写并忽略迟到结束', async () => {
    let finish!: (result: 'finalized') => void;
    speech.finish.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;
    sendFrame(channel);
    stable();
    channel.stop();
    speech.emit({
      runId: 'run-1',
      type: 'end',
      summary: {
        event: 'speech_end',
        reason: 'finalized',
        audioBytes: 0,
        durationMs: 20,
        finalCount: 1,
      },
    });
    finish('finalized');
    await vi.advanceTimersByTimeAsync(0);

    expect(events.onStableTranscript).toHaveBeenCalledWith('完整原话。');
    expect(events.onError).toHaveBeenCalledOnce();
    expect(events.onResult).not.toHaveBeenCalled();
    expect(stops(socket)).toHaveLength(0);
    expect(events.onRuntime).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'recovery_decision',
        reason: 'audio_mismatch',
        action: 'fail',
      }),
    );
  });

  it('取消撤销恢复定时器，旧结果与旧失败不能再次产生终态', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;
    stable();
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);
    channel.cancel();
    await vi.advanceTimersByTimeAsync(30_000);
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '迟到',
        detectedLanguage: 'zh',
        wordCount: 2,
        quality: 'formatted',
      }),
    });
    socket.onerror?.();

    expect(events.onResult).not.toHaveBeenCalled();
    expect(events.onError).not.toHaveBeenCalled();
  });

  it('整理通知同步触发取消时不再访问已撤销的供应商流', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    events.onRefining.mockImplementation(() => channel.cancel());
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);

    expect(speech.finish).not.toHaveBeenCalled();
    expect(events.onError).not.toHaveBeenCalled();
  });

  it('服务端终稿的消费方抛错也必须清理通道，不留下活跃采音与连接', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;
    events.onResult.mockImplementation(() => {
      throw new Error('consumer failed');
    });

    expect(() =>
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'refined',
          refinedText: '结果',
          detectedLanguage: 'zh',
          wordCount: 2,
          quality: 'formatted',
        }),
      }),
    ).toThrow('consumer failed');
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    expect(speech.abort).toHaveBeenCalledOnce();
    expect(network.count('offline')).toBe(0);
  });

  it('诊断 IPC 抛错不影响整理超时后的原话交付', async () => {
    const events = callbacks();
    events.onRuntime.mockImplementation(() => {
      throw new Error('diagnostics unavailable');
    });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    stable();
    channel.stop();
    await vi.advanceTimersByTimeAsync(SPEECH_FLOW_REFINE_TIMEOUT_MS + 1);

    expect(events.onResult).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        refinedText: '完整原话。',
        quality: 'raw_recovery',
      }),
    );
    expect(events.onError).not.toHaveBeenCalled();
  });

  it('指令断流后即使接续并收到终稿，也不能执行可能漏尾的指令', async () => {
    const config = ticket();
    config.config.mode = 'command';
    const events = callbacks();
    events.onReconnectTicket.mockResolvedValue({ ticket: config, retryable: true });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(config);
    const socket = await establish();
    await connecting;
    sendFrame(channel);
    stable();
    speech.emit({ runId: 'run-1', type: 'error', code: 'closed', retryable: true });
    await vi.advanceTimersByTimeAsync(500);
    channel.stop();
    await vi.advanceTimersByTimeAsync(0);
    socket.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '完整原话。',
        detectedLanguage: 'zh',
        wordCount: 5,
        quality: 'instruction',
      }),
    });

    expect(events.onResult).not.toHaveBeenCalled();
    expect(events.onError).toHaveBeenCalledOnce();
  });
});

it('同一连接重复 stop 不延长终稿预算或重置发送起点', async () => {
  let now = 100;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const events = callbacks();
  const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
  const connecting = channel.connect(ticket());
  const socket = await establish();
  await connecting;
  const internal = channel as unknown as { sendStop(): void };
  now = 200;
  internal.sendStop();
  now = 400;
  internal.sendStop();
  now = 650;
  socket.onmessage?.({
    data: JSON.stringify({
      type: 'refined',
      refinedText: '结果',
      detectedLanguage: 'zh',
      wordCount: 2,
      quality: 'formatted',
    }),
  });

  expect(events.onResult).toHaveBeenCalledWith(
    expect.objectContaining({
      stopSentToFinalReceivedMs: 450,
      stopSentAt: performance.timeOrigin + 200,
      finalReceivedAt: performance.timeOrigin + 650,
    }),
  );
  expect(socket.sent.filter((value) => JSON.parse(String(value)).type === 'stop')).toHaveLength(1);
});

it('ASR finalized 才记录收尾时刻，同一连接重复 stop 不改变计时', async () => {
  let now = 100;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const events = callbacks();
  const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
  const connecting = channel.connect(ticket());
  const socket = await establish();
  await connecting;
  speech.finish.mockImplementationOnce(async () => {
    now = 300;
    return 'finalized';
  });
  now = 200;
  channel.stop();
  await vi.waitFor(() =>
    expect(
      socket.sent.some(
        (message) => typeof message === 'string' && JSON.parse(message).type === 'stop',
      ),
    ).toBe(true),
  );

  expect(events.onAsrFinished).toHaveBeenCalledOnce();
  expect(events.onResult).not.toHaveBeenCalled();
  now = 500;
  (channel as unknown as { sendStop(): void }).sendStop();
  now = 650;
  socket.onmessage?.({
    data: JSON.stringify({
      type: 'refined',
      refinedText: '结果',
      detectedLanguage: 'zh',
      wordCount: 2,
      quality: 'formatted',
    }),
  });

  expect(events.onResult).toHaveBeenCalledWith(
    expect.objectContaining({
      asrFinishedAt: performance.timeOrigin + 300,
      stopSentAt: performance.timeOrigin + 300,
      stopSentToFinalReceivedMs: 350,
    }),
  );
});

it('finish 不回执且文件分支失败，硬截止结束任务并忽略迟到 finalized', async () => {
  let finish!: (value: 'finalized') => void;
  speech.finish.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const events = {
    ...callbacks(),
    onRecordingSeal: vi.fn(async () => undefined),
    onFileRecovery: vi.fn(async () => null),
  };
  const channel = new AudioChannel(null, events as AudioChannelCallbacks);
  channel.confirmRecording();
  const connecting = channel.connect(ticket());
  const socket = await establish();
  await connecting;
  channel.stop();
  await vi.advanceTimersByTimeAsync(speechRealtimeDeadlineMs(0));

  expect(events.onError).toHaveBeenCalledOnce();
  expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
  expect(speech.abort).toHaveBeenCalled();
  finish('finalized');
  await vi.advanceTimersByTimeAsync(0);

  expect(events.onResult).not.toHaveBeenCalled();
  expect(events.onError).toHaveBeenCalledOnce();
});

it('取消会撤销实时截止，下一条采音通道不会被旧截止关闭', async () => {
  const oldEvents = {
    ...callbacks(),
    onRecordingSeal: vi.fn(async () => undefined),
    onFileRecovery: vi.fn(async () => null),
  };
  const oldChannel = new AudioChannel(null, oldEvents as AudioChannelCallbacks);
  oldChannel.confirmRecording();
  oldChannel.stop();
  oldChannel.cancel();
  const nextEvents = callbacks();
  const nextChannel = new AudioChannel(null, nextEvents as AudioChannelCallbacks);
  const connecting = nextChannel.connect(ticket());
  const socket = await establish();
  await connecting;
  await vi.advanceTimersByTimeAsync(speechRealtimeDeadlineMs(0));

  expect(oldEvents.onFileRecovery).not.toHaveBeenCalled();
  expect(oldEvents.onError).not.toHaveBeenCalled();
  expect(nextEvents.onError).not.toHaveBeenCalled();
  expect(socket.readyState).toBe(FakeWebSocket.OPEN);
  nextChannel.cancel();
});

it('实时截止保留正在执行的文件请求，文件胜出后不再触发实时失败', async () => {
  let recovered!: (value: { text: string; ticket: null }) => void;
  const events = {
    ...callbacks(),
    onRecordingSeal: vi.fn(async () => undefined),
    onFileRecovery: vi.fn(
      () =>
        new Promise<{ text: string; ticket: null }>((resolve) => {
          recovered = resolve;
        }),
    ),
  };
  const channel = new AudioChannel(null, events as AudioChannelCallbacks);
  channel.confirmRecording();
  channel.stop();
  await vi.advanceTimersByTimeAsync(speechRealtimeDeadlineMs(0));

  expect(events.onError).not.toHaveBeenCalled();
  recovered({ text: '完整文件恢复的正文', ticket: null });
  await vi.advanceTimersByTimeAsync(0);

  expect(events.onResult).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ refinedText: '完整文件恢复的正文' }),
  );

  await vi.advanceTimersByTimeAsync(145_000);

  expect(events.onError).not.toHaveBeenCalled();
  expect(events.onResult).toHaveBeenCalledOnce();
});

/** The complete file is an independent sampling branch; the old truncated tests remain as calls without preservation capabilities. */
it('停止后始终未收到实时票据且文件恢复失败，也在实时截止退出，不等待 Main 最长兜底', async () => {
  const events = {
    ...callbacks(),
    onRecordingSeal: vi.fn(async () => undefined),
    onFileRecovery: vi.fn(async () => null),
  };
  const channel = new AudioChannel(null, events as AudioChannelCallbacks);
  channel.confirmRecording();
  channel.stop();
  await vi.advanceTimersByTimeAsync(speechRealtimeDeadlineMs(0) - 1);

  expect(events.onFileRecovery).toHaveBeenCalledOnce();
  expect(events.onError).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(1);

  expect(events.onError).toHaveBeenCalledOnce();
  expect(events.onResult).not.toHaveBeenCalled();
  await expect(channel.connect(ticket())).rejects.toThrow('语音通道已关闭');

  await vi.advanceTimersByTimeAsync(145_000);

  expect(events.onError).toHaveBeenCalledOnce();
});

it.each(['finalized', 'closed', 'timeout'] as const)(
  'ASR 收尾 %s 即保存实际等待时长，不依赖终稿',
  async (result) => {
    let now = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    speech.finish.mockImplementationOnce(async () => {
      now = 350;
      return result;
    });
    channel.stop();
    await vi.waitFor(() =>
      expect(events.onRuntime).toHaveBeenCalledWith({
        event: 'asr_finish_attempt',
        waitMs: 250,
        result,
      }),
    );

    expect(events.onResult).not.toHaveBeenCalled();
    channel.cancel();
  },
);

it('取消收尾保存已等待时长，迟到 finalized 不覆盖取消诊断', async () => {
  let now = 100;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  let finish!: (result: 'finalized') => void;
  speech.finish.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const events = callbacks();
  const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
  const connecting = channel.connect(ticket());
  await establish();
  await connecting;
  channel.stop();
  await vi.waitFor(() => expect(speech.finish).toHaveBeenCalledOnce());
  now = 425;
  channel.cancel();
  finish('finalized');
  await Promise.resolve();

  expect(
    events.onRuntime.mock.calls.filter(([value]) => value.event === 'asr_finish_attempt'),
  ).toEqual([[{ event: 'asr_finish_attempt', waitMs: 325, result: 'cancelled' }]]);
});
