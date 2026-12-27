import { describe, expect, it, vi } from 'vitest';
import {
  AudioChannel,
  type AudioChannelCallbacks,
} from '../../../src/renderer/audio/audio-channel.js';
import type { VoiceChannelTicket } from '../../../src/shared/ipc-contract.js';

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
 * Stream continuation: The `ready` state is interrupted and the `run` does not end.
 * Replace old tickets with new connections, replay the raw history as it was, and continue issuing real-time transcripts.
 */
describe('AudioChannel 文本通道接续', () => {
  const parse = (value: unknown): unknown => JSON.parse(String(value));
  const reconnectTicket = (): VoiceChannelTicket => ({
    ...ticket(),
    url: 'wss://pressay.invalid/ws/reconnect',
    serverRunId: 'wire-run-2',
  });
  const firstFinal = { text: '第一句。', language: 'zh', startMs: 0, endMs: 900 } as const;
  const secondFinal = { text: '第二句。', language: 'zh', startMs: 1_000, endMs: 1_800 } as const;

  it('ready 后断开：音频照常送供应商，换票重连后先重放全部 final 再续发实时转录', async () => {
    const events = callbacks();
    events.onReconnectTicket.mockResolvedValue({ ticket: reconnectTicket() });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const first = await establish();
    await connecting;
    speech.emit({ runId: 'run-1', type: 'final', sequence: 1, ...firstFinal });

    first.onclose?.();

    expect(events.onError).not.toHaveBeenCalled();
    expect(events.onRuntime).toHaveBeenCalledWith({
      event: 'channel_lost',
      reason: 'closed',
      afterStop: false,
    });
    // Disconnected period: Audio is not queued, final data goes to Raw History, partial data is discarded.
    emitPcmFrame(channel);

    expect(speech.send.mock.calls.map(([, frame]) => (frame as Uint8Array).byteLength)).toEqual([
      6_400, 640,
    ]);
    speech.emit({ runId: 'run-1', type: 'final', sequence: 2, ...secondFinal });
    speech.emit({ runId: 'run-1', type: 'partial', text: '第三' });

    await vi.advanceTimersByTimeAsync(500);

    expect(events.onReconnectTicket).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    const second = await establish(1);
    await vi.waitFor(() => expect(events.onChannelReconnected).toHaveBeenCalledOnce());

    expect(channel.serverRunId).toBe('wire-run-2');
    expect(second.sent.map(parse)).toEqual([
      { type: 'start', config: reconnectTicket().config },
      { type: 'transcript_final', ...firstFinal },
      { type: 'transcript_final', ...secondFinal },
    ]);
    expect(events.onRuntime).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'channel_reconnected',
        attempt: 1,
        replayedFinals: 2,
        afterStop: false,
      }),
    );
    // The subsequent start has been fully documented, and a second supplementary documentation is no longer required.
    expect(events.onContextReady).toHaveBeenCalledOnce();

    speech.emit({
      runId: 'run-1',
      type: 'final',
      text: '第三句。',
      language: 'zh',
      startMs: 2_000,
      endMs: 2_600,
    });

    expect(parse(second.sent.at(-1))).toEqual({
      type: 'transcript_final',
      text: '第三句。',
      language: 'zh',
      startMs: 2_000,
      endMs: 2_600,
    });
    // The late closure of the old connection cannot be repeated.
    first.onclose?.();

    expect(events.onReconnectTicket).toHaveBeenCalledOnce();
    expect(events.onError).not.toHaveBeenCalled();
  });

  it('断开期间停止：ASR 照常收尾，重连后重放 final 并补发 stop', async () => {
    const events = callbacks();
    events.onReconnectTicket.mockResolvedValue({ ticket: reconnectTicket() });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const first = await establish();
    await connecting;
    speech.emit({ runId: 'run-1', type: 'final', ...firstFinal });
    first.onclose?.();

    channel.stop();
    await vi.waitFor(() => expect(speech.finish).toHaveBeenCalledOnce());

    expect(events.onError).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    const second = await establish(1);
    await vi.waitFor(() => expect(second.sent).toHaveLength(3));

    expect(second.sent.slice(1).map(parse)).toEqual([
      { type: 'transcript_final', ...firstFinal },
      { type: 'stop' },
    ]);
    expect(events.onRuntime).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'channel_reconnected',
        afterStop: true,
        replayedFinals: 1,
      }),
    );
    second.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '第一句。',
        detectedLanguage: 'zh',
        wordCount: 3,
        quality: 'formatted',
      }),
    });

    expect(events.onResult).toHaveBeenCalledOnce();
    expect(events.onError).not.toHaveBeenCalled();
  });

  it('服务端可重试错误（重启排空）同样接续；重连后的不可重试错误照常失败', async () => {
    const events = callbacks();
    events.onReconnectTicket.mockResolvedValue({ ticket: reconnectTicket() });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const first = await establish();
    await connecting;

    first.onmessage?.({
      data: JSON.stringify({
        type: 'error',
        reason: 'upstream_unavailable',
        message: '服务端正在重启，请重试',
        retryable: true,
      }),
    });

    expect(events.onError).not.toHaveBeenCalled();
    expect(events.onRuntime).toHaveBeenCalledWith({
      event: 'channel_lost',
      reason: 'retryable_error',
      afterStop: false,
    });
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    const second = await establish(1);
    await vi.waitFor(() => expect(events.onChannelReconnected).toHaveBeenCalledOnce());

    second.onmessage?.({
      data: JSON.stringify({
        type: 'error',
        reason: 'unauthorized',
        message: '票据无效',
        retryable: false,
      }),
    });

    expect(events.onError).toHaveBeenCalledExactlyOnceWith(
      '登录状态已失效，请重新登录',
      false,
      'unauthorized',
    );
  });

  it('换票被主进程判为不可重试：渲染层静默清理，不再报第二次失败', async () => {
    const events = callbacks();
    events.onReconnectTicket.mockResolvedValue({ ticket: null, retryable: false });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const first = await establish();
    await connecting;

    first.onclose?.();
    await vi.advanceTimersByTimeAsync(500);

    expect(events.onReconnectTicket).toHaveBeenCalledOnce();
    expect(events.onError).not.toHaveBeenCalled();
    expect(speech.abort).toHaveBeenCalledOnce();
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('换票失败按退避重试：500ms、1s、2s、4s 后第四次拿到票据', async () => {
    const events = callbacks();
    events.onReconnectTicket
      .mockResolvedValueOnce({ ticket: null, retryable: true })
      .mockRejectedValueOnce(new Error('ipc unavailable'))
      .mockResolvedValueOnce({ ticket: null, retryable: true })
      .mockResolvedValue({ ticket: reconnectTicket() });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const first = await establish();
    await connecting;

    first.onclose?.();
    await vi.advanceTimersByTimeAsync(500);

    expect(events.onReconnectTicket).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);

    expect(events.onReconnectTicket).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(2_000);

    expect(events.onReconnectTicket).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(4_000);

    expect(events.onReconnectTicket).toHaveBeenCalledTimes(4);

    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));

    expect(events.onError).not.toHaveBeenCalled();
  });

  it('停止后接续超出 8 秒预算且已有 final：本机以 raw_recovery 交付原话，不再无限等', async () => {
    const events = callbacks();
    events.onReconnectTicket.mockResolvedValue({ ticket: null, retryable: true });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const first = await establish();
    await connecting;
    speech.emit({ runId: 'run-1', type: 'final', ...firstFinal });
    speech.emit({ runId: 'run-1', type: 'final', ...secondFinal });
    first.onclose?.();
    channel.stop();
    await vi.waitFor(() => expect(speech.finish).toHaveBeenCalledOnce());

    await vi.advanceTimersByTimeAsync(7_900);

    expect(events.onResult).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5_100);

    expect(events.onResult).toHaveBeenCalledExactlyOnceWith({
      refinedText: '第一句。第二句。',
      detectedLanguage: 'zh',
      wordCount: null,
      quality: 'raw_recovery',
    });
    expect(events.onError).not.toHaveBeenCalled();
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('停止后接续超出预算但没有任何 final：仍按失败收口', async () => {
    const events = callbacks();
    events.onReconnectTicket.mockResolvedValue({ ticket: null, retryable: true });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const first = await establish();
    await connecting;
    first.onclose?.();
    channel.stop();
    await vi.waitFor(() => expect(speech.finish).toHaveBeenCalledOnce());

    await vi.advanceTimersByTimeAsync(13_000);

    expect(events.onError).toHaveBeenCalledExactlyOnceWith(
      '语音服务暂时不可用，请重试',
      true,
      'connection_failed',
    );
    expect(events.onResult).not.toHaveBeenCalled();
  });
});

/**
 * Provider flow continuation: The recording does not end after the stream is interrupted while it is ready.
 * The disconnected frames are re-queued. After changing tickets and starting a new stream, the boundaries are filled first before emptying. The sent audio is not played back, and the timestamps continue.
 */
describe('AudioChannel 供应商流接续', () => {
  const parse = (value: unknown): unknown => JSON.parse(String(value));
  const firstFinal = { text: '第一句。', language: 'zh', startMs: 0, endMs: 900 } as const;
  const frame = (channel: AudioChannel): void => emitPcmFrame(channel);

  it('录音中断流：断开后的帧排队，新流先补 200ms 边界再排空，已发送音频不回放，时间戳加偏移', async () => {
    const events = callbacks();
    events.onReconnectTicket.mockResolvedValue({
      ticket: { ...ticket('bailian'), serverRunId: 'wire-run-2' },
    });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;
    frame(channel);
    frame(channel);
    speech.emit({ runId: 'run-1', type: 'final', ...firstFinal });

    speech.emit({ runId: 'run-1', type: 'error', code: 'closed', retryable: true });

    expect(events.onError).not.toHaveBeenCalled();
    expect(events.onForcedStop).not.toHaveBeenCalled();
    frame(channel);
    // Disconnect period: No sending or loss of data, only queuing.
    expect(speech.send).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(speech.open).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(events.onRuntime).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'speech_stream_reconnected',
          attempt: 1,
          queuedFrames: 1,
        }),
      ),
    );

    const bytes = speech.send.mock.calls.map(([, sent]) => (sent as Uint8Array).byteLength);

    expect(bytes).toEqual([6_400, 640, 640, 6_400, 640]);
    // Text channel is unbroken, neither Raw History is replayed nor the connection is reopened.
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(events.onChannelReconnected).not.toHaveBeenCalled();
    // New stream timestamp starts from 0: plus 7680 bytes (240ms) submitted by the old stream.
    speech.emit({
      runId: 'run-1',
      type: 'final',
      text: '第二句。',
      language: 'zh',
      startMs: 0,
      endMs: 500,
    });

    expect(parse(socket.sent.at(-1))).toEqual({
      type: 'transcript_final',
      text: '第二句。',
      language: 'zh',
      startMs: 240,
      endMs: 740,
    });

    channel.stop();
    await vi.waitFor(() => expect(speech.finish).toHaveBeenCalledOnce());

    expect(events.onError).not.toHaveBeenCalled();
  });

  it('断流后队列超过缓冲上限仍没接上：按截断交付已识别内容', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;
    frame(channel);
    speech.emit({ runId: 'run-1', type: 'final', ...firstFinal });
    speech.emit({ runId: 'run-1', type: 'error', code: 'closed', retryable: true });

    for (let index = 0; index < 20_000 / 20 + 1; index += 1) frame(channel);

    expect(events.onForcedStop).toHaveBeenCalledExactlyOnceWith('speech_stream_lost');
    expect(events.onError).not.toHaveBeenCalled();
    expect(socket.sent.slice(1).map(parse)).toEqual([
      { type: 'asr_started' },
      { type: 'transcript_final', ...firstFinal },
      { type: 'stop' },
    ]);
  });

  it('停止后排空期间断流：不接续，直接截断', async () => {
    speech.finish.mockImplementationOnce(() => new Promise(() => {}));
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;
    speech.emit({ runId: 'run-1', type: 'final', ...firstFinal });
    channel.stop();
    await vi.waitFor(() => expect(speech.finish).toHaveBeenCalledOnce());

    speech.emit({ runId: 'run-1', type: 'error', code: 'closed', retryable: true });

    expect(events.onForcedStop).toHaveBeenCalledExactlyOnceWith('speech_stream_lost');
    expect(events.onReconnectTicket).not.toHaveBeenCalled();
    expect(socket.sent.slice(2).map(parse)).toEqual([{ type: 'stop' }]);
  });

  it('文本通道与供应商流同时断开：一枚票据同时接续两者，先开新流再重放', async () => {
    const events = callbacks();
    events.onReconnectTicket.mockResolvedValue({
      ticket: { ...ticket(), url: 'wss://pressay.invalid/ws/reconnect', serverRunId: 'wire-run-2' },
    });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const first = await establish();
    await connecting;
    frame(channel);
    speech.emit({ runId: 'run-1', type: 'final', ...firstFinal });
    first.onclose?.();
    speech.emit({ runId: 'run-1', type: 'error', code: 'closed', retryable: true });
    frame(channel);

    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(speech.open).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    const second = await establish(1);
    await vi.waitFor(() => expect(events.onChannelReconnected).toHaveBeenCalledOnce());

    expect(events.onReconnectTicket).toHaveBeenCalledOnce();
    expect(second.sent.slice(1).map(parse)).toEqual([{ type: 'transcript_final', ...firstFinal }]);
    expect(speech.send.mock.calls.map(([, sent]) => (sent as Uint8Array).byteLength)).toEqual([
      6_400, 640, 6_400, 640,
    ]);
    expect(events.onRuntime).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'speech_stream_reconnected' }),
    );
    expect(events.onRuntime).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'channel_reconnected', replayedFinals: 1 }),
    );
    expect(events.onError).not.toHaveBeenCalled();
  });

  it('停止后新流仍接不上而文本通道正常：预算耗尽按截断补发终态', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;
    frame(channel);
    speech.emit({ runId: 'run-1', type: 'final', ...firstFinal });
    speech.emit({ runId: 'run-1', type: 'error', code: 'closed', retryable: true });
    channel.stop();

    await vi.advanceTimersByTimeAsync(7_900);

    expect(events.onForcedStop).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5_100);

    expect(events.onForcedStop).toHaveBeenCalledExactlyOnceWith('speech_stream_lost');
    expect(events.onError).not.toHaveBeenCalled();
    expect(socket.sent.slice(1).map(parse)).toEqual([
      { type: 'asr_started' },
      { type: 'transcript_final', ...firstFinal },
      { type: 'stop' },
    ]);
  });
});

/** Recovery snapshot synchronization during a disconnected text channel: The backup of the main process is not interrupted before the disconnection. */
describe('AudioChannel 断开期间的恢复快照', () => {
  it('文本通道断着时每句 final 都以本机 Raw History 更新可见文字，接上后由服务端回显接管', async () => {
    const events = callbacks();
    events.onReconnectTicket.mockResolvedValue({
      ticket: { ...ticket(), url: 'wss://pressay.invalid/ws/reconnect', serverRunId: 'wire-run-2' },
    });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const first = await establish();
    await connecting;
    speech.emit({ runId: 'run-1', type: 'final', text: '第一句。', language: 'zh' });

    expect(events.onTranscript).not.toHaveBeenCalled();

    first.onclose?.();
    speech.emit({ runId: 'run-1', type: 'final', text: '第二句。', language: 'zh' });
    speech.emit({ runId: 'run-1', type: 'partial', text: '第三' });

    expect(events.onTranscript).toHaveBeenCalledExactlyOnceWith('第一句。第二句。');

    await vi.advanceTimersByTimeAsync(500);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    const second = await establish(1);
    await vi.waitFor(() => expect(events.onChannelReconnected).toHaveBeenCalledOnce());
    second.onmessage?.({
      data: JSON.stringify({
        type: 'transcript',
        committedText: '第一句。第二句。',
        pendingText: '第三',
      }),
    });

    expect(events.onTranscript).toHaveBeenLastCalledWith('第一句。第二句。第三');
  });
});

/** System offline fast path: If there is no heartbeat or TCP error, both channels are immediately treated as disconnected. */
describe('AudioChannel 系统离线', () => {
  const parse = (value: unknown): unknown => JSON.parse(String(value));
  const firstFinal = { text: '第一句。', language: 'zh', startMs: 0, endMs: 900 } as const;
  const frame = (channel: AudioChannel): void => emitPcmFrame(channel);

  it('离线：两条通道立刻判断、音频排队、不换票；在线后立刻重连，不等退避', async () => {
    const events = callbacks();
    events.onReconnectTicket.mockResolvedValue({
      ticket: { ...ticket(), url: 'wss://pressay.invalid/ws/reconnect', serverRunId: 'wire-run-2' },
    });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    frame(channel);
    speech.emit({ runId: 'run-1', type: 'final', ...firstFinal });

    expect(network.count('offline')).toBe(1);

    network.dispatch('offline');

    expect(events.onRuntime).toHaveBeenCalledWith({ event: 'network_changed', online: false });
    expect(events.onRuntime).toHaveBeenCalledWith({
      event: 'speech_stream_lost',
      reason: 'offline',
      queuedFrames: 0,
    });
    expect(events.onRuntime).toHaveBeenCalledWith({
      event: 'channel_lost',
      reason: 'offline',
      afterStop: false,
    });
    expect(speech.abort).toHaveBeenCalledOnce();
    expect(events.onError).not.toHaveBeenCalled();
    frame(channel);

    expect(speech.send).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(10_000);

    expect(events.onReconnectTicket).not.toHaveBeenCalled();

    network.dispatch('online');
    await vi.waitFor(() => expect(events.onReconnectTicket).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(speech.open).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    const second = await establish(1);
    await vi.waitFor(() => expect(events.onChannelReconnected).toHaveBeenCalledOnce());

    expect(second.sent.slice(1).map(parse)).toEqual([{ type: 'transcript_final', ...firstFinal }]);
    expect(speech.send.mock.calls.map(([, sent]) => (sent as Uint8Array).byteLength)).toEqual([
      6_400, 640, 6_400, 640,
    ]);
    channel.dispose();

    expect(network.count('offline')).toBe(0);
  });

  it('离线期间停止：预算照常计时，到期按原话交付收口', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    speech.emit({ runId: 'run-1', type: 'final', ...firstFinal });
    network.dispatch('offline');
    channel.stop();

    await vi.advanceTimersByTimeAsync(7_900);

    expect(events.onResult).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(200);

    expect(events.onReconnectTicket).not.toHaveBeenCalled();
    expect(events.onResult).toHaveBeenCalledExactlyOnceWith({
      refinedText: '第一句。',
      detectedLanguage: 'zh',
      wordCount: null,
      quality: 'raw_recovery',
    });
  });

  it('离线期间停止、第 6 秒恢复：预算内接续完成正常整理，只交付一次，不切换为原话兜底', async () => {
    const events = callbacks();
    events.onReconnectTicket.mockResolvedValue({
      ticket: { ...ticket(), url: 'wss://pressay.invalid/ws/reconnect', serverRunId: 'wire-run-2' },
    });
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    speech.emit({ runId: 'run-1', type: 'final', ...firstFinal });
    network.dispatch('offline');
    channel.stop();

    await vi.advanceTimersByTimeAsync(6_000);

    expect(events.onResult).not.toHaveBeenCalled();

    network.dispatch('online');
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    const second = await establish(1);
    await vi.waitFor(() => expect(second.sent).toHaveLength(3));

    expect(second.sent.slice(1).map(parse)).toEqual([
      { type: 'transcript_final', ...firstFinal },
      { type: 'stop' },
    ]);

    second.onmessage?.({
      data: JSON.stringify({
        type: 'refined',
        refinedText: '第一句。',
        detectedLanguage: 'zh',
        wordCount: 3,
        quality: 'formatted',
      }),
    });
    await vi.advanceTimersByTimeAsync(5_000);

    expect(events.onResult).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ refinedText: '第一句。', quality: 'formatted' }),
    );
    expect(events.onError).not.toHaveBeenCalled();
  });

  it.each([
    { scenario: '有快照', hasSnapshot: true },
    { scenario: '无快照', hasSnapshot: false },
  ])('分段离线且$scenario时保全临时尾部', async ({ hasSnapshot }) => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const original = ticket();
    const connecting = channel.connect({
      ...original,
      config: { ...original.config, flow: 'segmented' },
    });
    const socket = await establish();
    await connecting;
    if (hasSnapshot) {
      speech.emit({ runId: 'run-1', type: 'final', text: '原文剩余' });
      socket.onmessage?.({
        data: JSON.stringify({
          type: 'draft_snapshot',
          revision: 1,
          formattedText: '整理稿。',
          acceptedRawChars: 2,
          rest: '剩余',
          quality: 'formatted',
        }),
      });
    }
    speech.emit({ runId: 'run-1', type: 'partial', text: '临时尾部' });
    network.dispatch('offline');
    channel.stop();
    await vi.advanceTimersByTimeAsync(8_100);

    expect(events.onResult).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        refinedText: hasSnapshot ? '整理稿。剩余临时尾部' : '临时尾部',
        quality: 'raw_recovery',
      }),
    );
  });

  it('离线中队列满而截断：8 秒预算从截断起算，网络没回来也按原话交付，不等主进程 20 秒超时', async () => {
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    await establish();
    await connecting;
    speech.emit({ runId: 'run-1', type: 'final', ...firstFinal });
    network.dispatch('offline');

    for (let index = 0; index < 20_000 / 20 + 1; index += 1) frame(channel);

    expect(events.onForcedStop).toHaveBeenCalledExactlyOnceWith('speech_stream_lost');

    await vi.advanceTimersByTimeAsync(7_900);

    expect(events.onResult).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(200);

    expect(events.onResult).toHaveBeenCalledExactlyOnceWith({
      refinedText: '第一句。',
      detectedLanguage: 'zh',
      wordCount: null,
      quality: 'raw_recovery',
    });
    expect(events.onError).not.toHaveBeenCalled();
  });

  it('停止后收尾期间离线：立即截断，不等 finish 超时', async () => {
    speech.finish.mockImplementationOnce(() => new Promise(() => {}));
    const events = callbacks();
    const channel = new AudioChannel(null, events as unknown as AudioChannelCallbacks);
    const connecting = channel.connect(ticket());
    const socket = await establish();
    await connecting;
    speech.emit({ runId: 'run-1', type: 'final', ...firstFinal });
    channel.stop();
    await vi.waitFor(() => expect(speech.finish).toHaveBeenCalledOnce());

    network.dispatch('offline');

    expect(events.onForcedStop).toHaveBeenCalledExactlyOnceWith('speech_finish_failed');
    // The text channel will not be disconnected when connected locally: the final state request has been sent, waiting for the server to be connected and organized.
    expect(socket.sent.slice(2).map(parse)).toEqual([{ type: 'stop' }]);
  });
});
