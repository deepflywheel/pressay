import { performance } from 'node:perf_hooks';
import { describe, expect, it, vi } from 'vitest';
import { sanitizeDevlogAttributes } from '@deepflywheel/devlog';
import { speechRealtimeDeadlineMs } from '@pressay/contracts';

import {
  activeState,
  apiClient,
  authStore,
  clipboard,
  controller,
  desktopNotifications,
  expectNoNotice,
  fileRecovery,
  flushPromises,
  historyStore,
  idleState,
  logger,
  nativeHelper,
  ownerEpoch,
  recordingStore,
  recovery,
  voiceChannelWarmSlot,
  voiceRunController,
  windowManager,
  setupVoiceRunControllerTest,
} from './voice-run-controller.fixture.js';

setupVoiceRunControllerTest();

/** Main process side of the continuation of the text channel: ticket replacement, business rejection, and non-renewable watchdog. */
describe('文本通道接续', () => {
  it('进行中的 run 换新票据接续：票据带同一份配置，走冷签发', async () => {
    controller.state = activeState();

    const result = await voiceRunController.reconnectChannel('run-current');

    expect(voiceChannelWarmSlot.claim).toHaveBeenCalledOnce();
    expect(result).toEqual({
      ticket: expect.objectContaining({
        runId: 'run-current',
        serverRunId: 'wire-run-current',
        speechProvider: 'soniox',
        config: expect.objectContaining({ mode: 'dictation' }),
      }),
    });
    expect(voiceRunController.getState()).toMatchObject({ phase: 'sustained' });
    expectNoNotice();
  });

  it('待命、候选与终态都不签发接续票据', async () => {
    controller.state = idleState();

    expect(await voiceRunController.reconnectChannel('run-current')).toEqual({
      ticket: null,
      retryable: false,
    });
    controller.state = activeState({ phase: 'preparing', confirmed: false });

    expect(await voiceRunController.reconnectChannel('run-current')).toEqual({
      ticket: null,
      retryable: false,
    });
    controller.state = activeState({ phase: 'failed' });

    expect(await voiceRunController.reconnectChannel('run-current')).toEqual({
      ticket: null,
      retryable: false,
    });
    controller.state = activeState({ runId: 'run-other' });

    expect(await voiceRunController.reconnectChannel('run-current')).toEqual({
      ticket: null,
      retryable: false,
    });
    expect(voiceChannelWarmSlot.claim).not.toHaveBeenCalled();
  });

  it('hands a throttled continuation back to local recovery without retrying', async () => {
    controller.state = activeState();
    apiClient.createVoiceRun.mockResolvedValueOnce({
      ok: false,
      status: 429,
      code: 'rate_limited',
      action: 'retry_later',
      message: 'busy',
    } as never);
    expect(await voiceRunController.reconnectChannel('run-current')).toEqual({
      ticket: null,
      retryable: false,
      recoverLocally: true,
    });
    expectNoNotice();
  });

  it('网络类换票失败只告诉渲染层可重试，run 照常进行；鉴权拒绝由主进程当场收口', async () => {
    controller.state = activeState();
    apiClient.createVoiceRun.mockResolvedValueOnce({
      ok: false,
      status: 0,
      action: 'network',
      message: '无法连接到 Pressay 服务',
    } as never);

    expect(await voiceRunController.reconnectChannel('run-current')).toEqual({
      ticket: null,
      retryable: true,
    });
    expect(voiceRunController.getState()).toMatchObject({ phase: 'sustained' });
    expectNoNotice();

    apiClient.createVoiceRun.mockResolvedValueOnce({
      ok: false,
      status: 401,
      code: 'unauthorized',
      action: 'reauth',
      message: '登录状态已失效，请重新登录',
    } as never);

    expect(await voiceRunController.reconnectChannel('run-current')).toEqual({
      ticket: null,
      retryable: false,
    });
    expect(voiceRunController.getState()).toMatchObject({
      phase: 'failed',
      failureKind: 'unauthorized',
    });
    expect(authStore.invalidateSession).toHaveBeenCalledOnce();
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
  });

  it('接续换票收到 403 forbidden 不可重试：主进程当场收口，进行中的口述被终止', async () => {
    controller.state = activeState();
    Object.assign(controller, { quotaAwareRun: true, quotaContinuationTicket: 'ticket-0' });
    apiClient.createVoiceRun.mockResolvedValueOnce({
      ok: false,
      status: 403,
      code: 'forbidden',
      action: 'give_up',
      message: '语音接续票据不可用',
    } as never);

    expect(await voiceRunController.reconnectChannel('run-current')).toEqual({
      ticket: null,
      retryable: false,
    });
    expect(voiceRunController.getState()).toMatchObject({ phase: 'failed' });
  });

  it('[speech.continuation-retry-reuses-request-id] 额度接续换票的重试复用同一枚 requestId，换到新票据后才另起', async () => {
    controller.state = activeState();
    Object.assign(controller, { quotaAwareRun: true, quotaContinuationTicket: 'ticket-0' });
    // The first request to the server was recorded, but the response was lost in the network.
    apiClient.createVoiceRun.mockResolvedValueOnce({
      ok: false,
      status: 0,
      action: 'network',
      message: '无法连接到 Pressay 服务',
    } as never);

    expect(await voiceRunController.reconnectChannel('run-current')).toEqual({
      ticket: null,
      retryable: true,
    });

    const retried = await voiceRunController.reconnectChannel('run-current');

    expect(retried.ticket).not.toBeNull();
    const calls = apiClient.createVoiceRun.mock.calls as unknown as unknown[][];

    expect(calls).toHaveLength(2);
    expect(calls[0]?.[5]).toBe('ticket-0');
    expect(calls[1]?.[5]).toBe('ticket-0');
    expect(calls[1]?.[1]).toBe(calls[0]?.[1]);

    // After switching to ticket-1, it marks a new continuation: the requestId is updated accordingly.
    await voiceRunController.reconnectChannel('run-current');

    expect(calls[2]?.[5]).toBe('ticket-1');
    expect(calls[2]?.[1]).not.toBe(calls[0]?.[1]);
    expect(voiceRunController.getState()).toMatchObject({ phase: 'sustained' });
  });

  it('合法收尾不被旧 20 秒超时抢先裁决，接续与 refining 通知不能延长 Main 看门狗', () => {
    controller.state = activeState({ phase: 'sustained' });
    voiceRunController.reportRuntime('run-current', {
      event: 'channel_reconnected',
      attempt: 1,
      outageMs: 1_200,
      replayedFinals: 2,
      afterStop: false,
    });

    expect(controller.refineTimer).toBeNull();

    voiceRunController.stop();
    const watchdog = controller.refineTimer;
    vi.advanceTimersByTime(20_000);

    expect(voiceRunController.getState()).toMatchObject({ phase: 'refining' });
    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
    voiceRunController.reportRuntime('run-current', {
      event: 'channel_reconnected',
      attempt: 2,
      outageMs: 6_000,
      replayedFinals: 2,
      afterStop: true,
    });
    voiceRunController.reportRefining('run-current');

    expect(controller.refineTimer).toBe(watchdog);
    vi.advanceTimersByTime(114_999);

    expect(voiceRunController.getState()).toMatchObject({ phase: 'refining' });
    voiceRunController.reportRuntime('run-current', {
      event: 'channel_reconnected',
      attempt: 3,
      outageMs: 6_000,
      replayedFinals: 2,
      afterStop: true,
    });
    vi.advanceTimersByTime(1);

    expect(voiceRunController.getState()).toMatchObject({
      phase: 'failed',
      failureKind: 'internal_error',
    });
    expect(controller.refineTimer).toBeNull();
  });

  it('Main 看门狗到期只把已有正文存入历史，迟到终稿不得再自动写入', () => {
    voiceRunController.reportRecovery(recovery());
    voiceRunController.stop();

    vi.advanceTimersByTime(135_000);

    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: 'closed',
        text: '已经形成的文字。',
      }),
    );
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(desktopNotifications.showRunKeptInHistory).toHaveBeenCalledExactlyOnceWith(
      'wire-run-current',
    );
    const event = logger.event.mock.calls.find(
      ([, entry]) => entry.eventName === 'voice.runtime.watchdog_expired',
    )?.[1];

    expect(event).toMatchObject({
      operationId: 'run-current',
      attrs: { 'voice.timeout_ms': 135_000, 'voice.has_recovery': true, 'voice.mode': 'dictation' },
    });
    expect(sanitizeDevlogAttributes(event?.attrs)).toEqual(event?.attrs);
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '迟到的文字',
      refinedText: '迟到的终稿。',
      durationMs: 1_000,
      detectedLanguage: 'zh',
      wordCount: 5,
    });

    expect(historyStore.append).toHaveBeenCalledOnce();
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
  });

  it.each(['empty', 'command'] as const)('Main 看门狗到期时 %s 不被当作正文恢复', (mode) => {
    if (mode === 'command') {
      controller.state = activeState({ mode: 'command' });
      voiceRunController.reportRecovery(recovery({ rawText: '翻译成英文', runText: '翻译成英文' }));
    }
    voiceRunController.stop();
    vi.advanceTimersByTime(135_000);

    expect(voiceRunController.getState()).toMatchObject({
      phase: 'failed',
      failureKind: 'internal_error',
    });
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(apiClient.command).not.toHaveBeenCalled();
  });

  it.each(['renderer', 'main'] as const)(
    '[pressay-rf-2026-11-03-7] %s 超时收口撤销忙碌提示，下一次录音不受旧回执与旧计时器影响',
    async (source) => {
      voiceRunController.stop();
      voiceRunController.tap();

      expect(desktopNotifications.showFinishing).toHaveBeenCalledOnce();
      if (source === 'main') vi.advanceTimersByTime(135_000);
      else
        voiceRunController.reportFailure('run-current', '实时截止', true, 'upstream_unavailable');

      expect(voiceRunController.getState().phase).toBe('failed');
      expect(controller.refineTimer).toBeNull();
      expect(desktopNotifications.dismissFinishing).toHaveBeenCalled();
      expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');

      voiceRunController.arm();
      await flushPromises();
      const runId = voiceRunController.getState().runId!;

      expect(runId).not.toBe('run-current');
      await voiceRunController.start();
      voiceRunController.reportCapturing(runId, { micOpenMs: 10, firstSampleMs: 10 });

      expect(voiceRunController.getState()).toMatchObject({
        runId,
        phase: 'sustained',
        confirmed: true,
      });
      voiceRunController.reportFailure('run-current', '迟到失败', true, 'internal_error');
      vi.advanceTimersByTime(4_000);

      expect(voiceRunController.getState()).toMatchObject({ runId, phase: 'sustained' });
      voiceRunController.cancel();
    },
  );

  it('取消立即撤销 Main 看门狗，不会再触发失败或诊断', () => {
    voiceRunController.stop();
    voiceRunController.cancel();
    vi.advanceTimersByTime(135_000);

    expect(controller.refineTimer).toBeNull();
    expect(voiceRunController.getState()).toMatchObject(idleState());
    expect(
      logger.event.mock.calls.some(
        ([, event]) => event.eventName === 'voice.runtime.watchdog_expired',
      ),
    ).toBe(false);
    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
  });
});

/** Truncation of the main process side delivered as originally stated. */
describe('截断与原话交付', () => {
  it('录音中截断：进整理、武装整理超时、给一次截断回执，不出声', () => {
    controller.state = activeState({ phase: 'sustained' });

    voiceRunController.reportForcedStop('run-current', 'speech_stream_lost');

    expect(voiceRunController.getState()).toMatchObject({ phase: 'refining' });
    expect(controller.refineTimer).not.toBeNull();
    expect(desktopNotifications.showRunTruncated).toHaveBeenCalledExactlyOnceWith(
      'speech_stream_lost',
    );
    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
    expect(windowManager.send.mock.calls.some(([, channel]) => channel === 'feedback:sound')).toBe(
      false,
    );
  });

  it('停止后收尾失败的截断只给回执，整理相位与超时不重置', () => {
    controller.state = activeState({ phase: 'refining' });

    voiceRunController.reportForcedStop('run-current', 'speech_finish_failed');

    expect(voiceRunController.getState()).toMatchObject({ phase: 'refining' });
    expect(controller.refineTimer).toBeNull();
    expect(desktopNotifications.showRunTruncated).toHaveBeenCalledExactlyOnceWith(
      'speech_finish_failed',
    );
  });

  it('待命或已结算的 run 不接受迟到的截断上报', () => {
    controller.state = idleState();
    voiceRunController.reportForcedStop('run-current', 'speech_stream_lost');
    controller.state = activeState({ phase: 'failed' });
    voiceRunController.reportForcedStop('run-current', 'speech_stream_lost');

    expect(desktopNotifications.showRunTruncated).not.toHaveBeenCalled();
  });

  it('本机原话终稿：字数按计量规则本机计算、照常直写并给一次原话回执', async () => {
    controller.state = activeState({ phase: 'refining' });
    controller.stoppedAt = performance.now() - 300;

    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '这是原话。',
      refinedText: '这是原话。',
      durationMs: 2_000,
      detectedLanguage: 'zh',
      wordCount: null,
      quality: 'raw_recovery',
      purpose: 'dictation',
    });
    await vi.waitFor(() => expect(historyStore.append).toHaveBeenCalledOnce());

    expect(desktopNotifications.showRawDelivered).toHaveBeenCalledOnce();
    expect(nativeHelper.insertText).toHaveBeenCalledWith('这是原话。', {
      ...(process.platform === 'darwin'
        ? { expectedAppPid: 42_424_242, expectedTargetId: 'target-start' }
        : {}),
      captureObservationTarget: true,
    });
    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'inserted',
        text: '这是原话。',
        wordCount: 4,
      }),
    );
    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      'refinement-complete',
    );
  });

  it('原话只能在实际写入成功后说已写入；复制降级只携带原话质量，不提前发成功回执', async () => {
    controller.state = activeState({ phase: 'refining' });
    nativeHelper.insertText.mockResolvedValueOnce({ inserted: false, reason: 'injection-failed' });
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '原话',
      refinedText: '原话',
      durationMs: 1000,
      detectedLanguage: 'zh',
      wordCount: 2,
      quality: 'raw_recovery',
      purpose: 'dictation',
    });
    await vi.waitFor(() => expect(desktopNotifications.showDeliveryCopied).toHaveBeenCalled());

    expect(desktopNotifications.showRawDelivered).not.toHaveBeenCalled();
    expect(desktopNotifications.showDeliveryCopied).toHaveBeenCalledWith(
      '原话',
      expect.any(String),
      true,
    );
  });

  it.each(['formatted', 'raw_recovery'] as const)(
    '服务端 %s 终稿只在恢复原话时给回执',
    async (quality) => {
      controller.state = activeState({ phase: 'refining' });
      voiceRunController.reportResult({
        runId: 'run-current',
        serverRunId: 'wire-run-current',
        transcript: '原话',
        refinedText: '整理后。',
        durationMs: 1_000,
        detectedLanguage: 'zh',
        wordCount: 3,
        quality,
        purpose: 'dictation',
      });
      await vi.waitFor(() => expect(historyStore.append).toHaveBeenCalledOnce());

      expect(desktopNotifications.showRawDelivered).toHaveBeenCalledTimes(
        quality === 'raw_recovery' ? 1 : 0,
      );
    },
  );
});

/** Main process side of provider flow continuation: New grant temporary storage and "broken" receipt. */
describe('供应商流接续', () => {
  it('接续票据同时暂存新 grant，渲染层据此开新流', async () => {
    const { speechStreamHost } = await import('../../../src/main/voice/speech-stream-host.js');
    const stageGrant = vi.spyOn(speechStreamHost, 'stageGrant');
    controller.state = activeState();

    const result = await voiceRunController.reconnectChannel('run-current');

    expect(result.ticket).not.toBeNull();
    expect(stageGrant).toHaveBeenCalledExactlyOnceWith(
      'run-current',
      expect.objectContaining({ provider: 'soniox' }),
    );
    stageGrant.mockRestore();
  });

  it('新流就绪后给一次「断了一下」回执并留痕', () => {
    controller.state = activeState({ phase: 'sustained' });

    voiceRunController.reportRuntime('run-current', {
      event: 'speech_stream_lost',
      reason: 'error',
      queuedFrames: 12,
    });

    expect(desktopNotifications.showSpeechResumed).not.toHaveBeenCalled();

    voiceRunController.reportRuntime('run-current', {
      event: 'speech_stream_reconnected',
      attempt: 2,
      gapMs: 1_800,
      queuedFrames: 90,
    });

    expect(desktopNotifications.showSpeechResumed).toHaveBeenCalledOnce();
    expect(voiceRunController.getState()).toMatchObject({ phase: 'sustained' });
  });
});

/** Permanent alert when provider flow breaks above the threshold. */
describe('正在重连提示', () => {
  it('断开 5 秒内接上：不提示，只给「断了一下」回执', () => {
    controller.state = activeState({ phase: 'sustained' });
    voiceRunController.reportRuntime('run-current', {
      event: 'speech_stream_lost',
      reason: 'error',
      queuedFrames: 0,
    });
    vi.advanceTimersByTime(4_999);
    voiceRunController.reportRuntime('run-current', {
      event: 'speech_stream_reconnected',
      attempt: 3,
      gapMs: 4_999,
      queuedFrames: 250,
    });
    vi.advanceTimersByTime(10_000);

    expect(desktopNotifications.showSpeechReconnecting).not.toHaveBeenCalled();
    expect(desktopNotifications.showSpeechResumed).toHaveBeenCalledOnce();
  });

  it('断开满 5 秒仍未接上：常驻提示上屏，接上即撤', () => {
    controller.state = activeState({ phase: 'sustained' });
    voiceRunController.reportRuntime('run-current', {
      event: 'speech_stream_lost',
      reason: 'error',
      queuedFrames: 0,
    });
    vi.advanceTimersByTime(5_000);

    expect(desktopNotifications.showSpeechReconnecting).toHaveBeenCalledOnce();

    desktopNotifications.dismissSpeechReconnecting.mockClear();
    voiceRunController.reportRuntime('run-current', {
      event: 'speech_stream_reconnected',
      attempt: 4,
      gapMs: 7_400,
      queuedFrames: 370,
    });

    expect(desktopNotifications.dismissSpeechReconnecting).toHaveBeenCalled();
    expect(desktopNotifications.showSpeechResumed).toHaveBeenCalledOnce();
  });

  it('截断与 run 结束都撤销提示；已结算的 run 不再上屏', () => {
    controller.state = activeState({ phase: 'sustained' });
    voiceRunController.reportRuntime('run-current', {
      event: 'speech_stream_lost',
      reason: 'error',
      queuedFrames: 0,
    });
    vi.advanceTimersByTime(5_000);

    expect(desktopNotifications.showSpeechReconnecting).toHaveBeenCalledOnce();

    desktopNotifications.dismissSpeechReconnecting.mockClear();
    voiceRunController.reportForcedStop('run-current', 'speech_stream_lost');

    expect(desktopNotifications.dismissSpeechReconnecting).toHaveBeenCalled();

    // Threshold reached, run is no longer in recording: no prompt displayed.
    desktopNotifications.showSpeechReconnecting.mockClear();
    controller.state = activeState({ phase: 'sustained' });
    voiceRunController.reportRuntime('run-current', {
      event: 'speech_stream_lost',
      reason: 'error',
      queuedFrames: 0,
    });
    voiceRunController.reportFailure(
      'run-current',
      'stream lost for good',
      true,
      'connection_failed',
    );
    vi.advanceTimersByTime(5_000);

    expect(desktopNotifications.showSpeechReconnecting).not.toHaveBeenCalled();
  });
});

/** Offline prompt speaks at the run phase: The main process hands over phases and online events to the prompt center. */
describe('离线提示的相位', () => {
  it('进入录音或整理相位时告知提示中心；采音进程的在线事件立刻同步', () => {
    controller.state = activeState({ phase: 'sustained' });
    voiceRunController.reportForcedStop('run-current', 'speech_stream_lost');

    expect(desktopNotifications.noteRunInProgress).toHaveBeenCalled();

    voiceRunController.reportRuntime('run-current', { event: 'network_changed', online: false });

    expect(desktopNotifications.noteNetworkChanged).toHaveBeenCalledExactlyOnceWith(false);
    voiceRunController.reportRuntime('run-other', { event: 'network_changed', online: true });

    expect(desktopNotifications.noteNetworkChanged).toHaveBeenCalledOnce();
  });
});

describe('文字恢复诊断', () => {
  it('reports a terminal refinement deadline without reclassifying recovered runs', async () => {
    controller.state = activeState({ phase: 'refining' });
    voiceRunController.reportRuntime('run-current', {
      event: 'recovery_decision',
      stage: 'refine',
      reason: 'refine_timeout',
      action: 'fail',
      elapsedMs: 20_000,
      afterStop: true,
      stableChars: 0,
      capturedFrames: 300,
      acceptedFrames: 300,
    });
    voiceRunController.reportFailure('run-current', 'private', true, 'upstream_unavailable');
    await flushPromises();
    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({ name: 'run_failed', reason: 'timeout' }),
    );
  });

  it('恢复决策保留阶段、原因、供应商与计量，字段全部通过 canonical 脱敏', () => {
    voiceRunController.reportRuntime('run-current', {
      event: 'recovery_decision',
      stage: 'refine',
      reason: 'refine_timeout',
      action: 'raw_recovery',
      provider: 'soniox',
      elapsedMs: 20_000,
      afterStop: true,
      stableChars: 12,
      capturedFrames: 300,
      acceptedFrames: 300,
    });

    const event = logger.event.mock.calls.find(
      ([, entry]) => entry.eventName === 'voice.runtime.recovery_decision',
    )?.[1];

    expect(event).toMatchObject({
      operationId: 'run-current',
      durationMs: 20_000,
      attrs: {
        'voice.recovery_phase': 'refine',
        'voice.failure_reason': 'refine_timeout',
        'voice.recovery_outcome': 'raw_recovery',
        'voice.provider': 'soniox',
        'voice.is_after_stop': true,
        'voice.stable_chars': 12,
        'voice.captured_count': 300,
        'voice.accepted_count': 300,
      },
    });
    expect(sanitizeDevlogAttributes(event?.attrs)).toEqual(event?.attrs);
  });

  it('Receipt diagnostics retain only scalar evidence through sanitization', () => {
    voiceRunController.reportRuntime('run-current', {
      event: 'recovery_decision',
      stage: 'asr_finish',
      reason: 'receipt_mismatch',
      action: 'file_recovery',
      provider: 'soniox',
      elapsedMs: 20_000,
      afterStop: true,
      stableChars: 12,
      capturedFrames: 300,
      acceptedFrames: 300,
    });

    const event = logger.event.mock.calls.find(
      ([, entry]) => entry.eventName === 'voice.runtime.recovery_decision',
    )?.[1];

    expect(event).toMatchObject({
      operationId: 'run-current',
      durationMs: 20_000,
      attrs: {
        'voice.recovery_phase': 'asr_finish',
        'voice.failure_reason': 'receipt_mismatch',
        'voice.recovery_outcome': 'file_recovery',
        'voice.provider': 'soniox',
        'voice.is_after_stop': true,
        'voice.stable_chars': 12,
        'voice.captured_count': 300,
        'voice.accepted_count': 300,
      },
    });
    expect(sanitizeDevlogAttributes(event?.attrs)).toEqual(event?.attrs);
  });

  it.each(['complete', 'partial', 'unknown'] as const)(
    '结果诊断明确记录 %s 覆盖，恢复成功不冒充完整识别',
    (coverage) => {
      voiceRunController.reportRuntime('run-current', {
        event: 'result_ready',
        source: 'local_raw',
        quality: 'raw_recovery',
        coverage,
        provider: 'soniox',
        elapsedMs: 32_000,
        stableChars: 12,
        capturedFrames: 300,
        acceptedFrames: 299,
      });

      const event = logger.event.mock.calls.find(
        ([, entry]) => entry.eventName === 'voice.runtime.result_ready',
      )?.[1];

      expect(event).toMatchObject({
        operationId: 'run-current',
        durationMs: 32_000,
        attrs: {
          'voice.result_source': 'local_raw',
          'voice.result_quality': 'raw_recovery',
          'voice.coverage_state': coverage,
          'voice.provider': 'soniox',
          'voice.stable_chars': 12,
          'voice.captured_count': 300,
          'voice.accepted_count': 299,
        },
      });
      expect(sanitizeDevlogAttributes(event?.attrs)).toEqual(event?.attrs);
    },
  );
});

describe('完整录音的Main生命周期', () => {
  it('额度备用不准备实时连接，取消后撤销该任务提示', async () => {
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    controller.state = idleState();
    vi.spyOn(ownerEpoch, 'guard').mockReturnValue({ ownerId: 'owner-test', valid: () => true });
    authStore.snapshot.mockReturnValueOnce({
      quotaBackupEnabled: true,
      quota: { noticeLevel: 'exhausted' },
    } as never);
    apiClient.createVoiceRun.mockResolvedValueOnce({
      ok: false,
      status: 429,
      code: 'quota_exhausted',
      action: 'wait_quota',
    } as never);
    voiceRunController.arm();
    await flushPromises();

    expect(voiceChannelWarmSlot.claim).not.toHaveBeenCalled();

    await voiceRunController.start();

    expect(voiceRunController.getState()).toMatchObject({ confirmed: true, failureKind: null });
    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
    expect(logger.event).toHaveBeenCalledWith(
      'info',
      expect.objectContaining({
        eventName: 'voice.runtime.ticket_resolved',
        attrs: {
          'voice.ticket_source': 'online',
          'voice.ticket_reason': 'quota_backup',
          'voice.ticket_outcome': 'failed',
          'http.response.status_code': 429,
        },
      }),
    );
    const starts = windowManager.send.mock.calls.filter(
      ([, channel]) => channel === 'voice:start-requested',
    );

    expect(starts).toEqual([
      [
        'audio',
        'voice:start-requested',
        {
          runId: expect.any(String),
          microphoneDeviceId: null,
          quotaBackup: true,
        },
      ],
    ]);
    expect(desktopNotifications.noteSpeechFallback).not.toHaveBeenCalled();
    voiceRunController.reportRuntime(voiceRunController.getState().runId!, {
      event: 'file_asr_started',
    });

    expect(desktopNotifications.noteSpeechFallback).not.toHaveBeenCalled();
    voiceRunController.stop();
    fileRecovery.recover.mockImplementationOnce(async (...args) => {
      args[3]('grant');
      return '';
    });
    const recovered = voiceRunController.recoverFile(controller.state.runId!);
    vi.advanceTimersByTime(2999);
    expect(desktopNotifications.noteSpeechFallback).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await recovered;
    expect(desktopNotifications.noteSpeechFallback).toHaveBeenCalledExactlyOnceWith(true);

    voiceRunController.cancel();

    expect(desktopNotifications.noteNetworkDemand).toHaveBeenLastCalledWith(false);
  });
  it('确认后取票彻底失败：记下真实原因，并立即让渲染层改走本地录音', async () => {
    controller.state = idleState();
    vi.spyOn(ownerEpoch, 'guard').mockReturnValue({ ownerId: 'owner-test', valid: () => true });
    authStore.snapshot.mockReturnValueOnce({
      quotaBackupEnabled: true,
      quota: { noticeLevel: 'exhausted' },
    } as never);
    apiClient.createVoiceRun.mockResolvedValueOnce({
      ok: false,
      status: 0,
      message: 'deadline',
      action: 'network',
      transportFailure: 'timeout',
    } as never);
    voiceRunController.arm();
    await flushPromises();

    await voiceRunController.start();

    expect(voiceRunController.getState()).toMatchObject({ confirmed: true, failureKind: null });
    expect(
      windowManager.send.mock.calls.filter(([, channel]) => channel === 'voice:start-requested'),
    ).toEqual([
      [
        'audio',
        'voice:start-requested',
        {
          runId: expect.any(String),
          microphoneDeviceId: null,
          quotaBackup: true,
          reason: 'grant_failed',
        },
      ],
    ]);
    expect(controller.asrDiagnostics.freeze()).toMatchObject({
      realtimeAsrResult: 'timeout',
      realtimeAsrFailureStep: 'grant',
    });
    voiceRunController.cancel();
  });
  it('落盘失败阻止确认上传并关闭候选连接，并以录音保存失败收口', async () => {
    controller.state = idleState();
    recordingStore.begin.mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    voiceRunController.arm();
    await voiceRunController.start();

    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
    expect(voiceRunController.getState()).toMatchObject({
      phase: 'failed',
      failureKind: 'recording_failed',
    });
    expect(recordingStore.interrupt).toHaveBeenCalled();
  });
  it('renderer失败不靠renderer回包，Main直接保全不完整录音', () => {
    voiceRunController.reportFailure('run-current', 'renderer exited', false, 'capture_failed');

    expect(recordingStore.interrupt).toHaveBeenCalledWith('run-current');
    expect(recordingStore.remove).not.toHaveBeenCalled();
  });
  it('成功空白文件结果不领取文字整理票据', async () => {
    controller.state = activeState({ phase: 'refining' });
    fileRecovery.recover.mockResolvedValueOnce('');

    await expect(voiceRunController.recoverFile('run-current')).resolves.toEqual({
      text: '',
      ticket: null,
    });
    expect(apiClient.createFileVoiceRun).not.toHaveBeenCalled();
  });
  it('[pressay-rf-2026-10-24] 文件全文换纯文字整理票据，原run和当前配置继续使用', async () => {
    controller.state = activeState({ phase: 'refining' });
    recordingStore.get.mockReturnValueOnce({ taskId: 'file-task' });
    fileRecovery.recover.mockResolvedValueOnce('完整原话');
    const recovered = await voiceRunController.prepareFileRecovery('run-current');

    expect(fileRecovery.recover).toHaveBeenCalledWith(
      'run-current',
      true,
      false,
      expect.any(Function),
      false,
      { grantRetryForMs: expect.any(Number) },
    );
    expect(apiClient.createFileVoiceRun.mock.calls[0]?.slice(0, 3)).toEqual([
      'access-token',
      'run-current:file',
      'file-task',
    ]);
    expect(recovered).toMatchObject({
      text: '完整原话',
      ticket: { runId: 'run-current', serverRunId: 'file-text-run', speechProvider: null },
    });
  });
  it('[DF-216] 自动文件恢复带上到实时硬截止为止的授权重试窗口', async () => {
    controller.state = activeState({ phase: 'refining' });
    controller.deliveryTiming = { runId: 'run-current', pressedAt: performance.now() - 4_000 };
    fileRecovery.recover.mockResolvedValueOnce('候选全文');
    await voiceRunController.recoverFile('run-current');
    const options = fileRecovery.recover.mock.calls[0]?.[5] as { grantRetryForMs: number };
    // Hard deadline starts counting from the moment the stop button is pressed: The stop has been in place for 4 seconds, and the window only has the remaining time before the deadline. It does not restart from the file startup time.
    const budget = speechRealtimeDeadlineMs(0);

    expect(options.grantRetryForMs).toBeGreaterThan(budget - 4_500);
    expect(options.grantRetryForMs).toBeLessThanOrEqual(budget - 4_000);
  });
  it.each([
    [true, 'connection_failed'],
    [false, 'upstream_unavailable'],
  ] as const)(
    '[DF-216] 文件授权连不上服务=%s 时，渲染层报的服务不可用归因为 %s',
    async (network, failureKind) => {
      controller.state = activeState({ phase: 'refining' });
      fileRecovery.recover.mockRejectedValueOnce(
        Object.assign(new Error('File recovery unavailable'), { network }),
      );

      await expect(voiceRunController.recoverFile('run-current')).resolves.toBeNull();
      voiceRunController.reportFailure(
        'run-current',
        '语音服务暂时不可用，请重试',
        true,
        'upstream_unavailable',
      );

      expect(voiceRunController.getState()).toMatchObject({ phase: 'failed', failureKind });
    },
  );
  it('竞速仅返回文件候选；实时胜出中止文件且保留尝试遥测', async () => {
    controller.state = activeState({ phase: 'refining' });
    fileRecovery.recover.mockResolvedValueOnce('候选全文');

    await expect(voiceRunController.recoverFile('run-current')).resolves.toEqual({
      text: '候选全文',
      ticket: null,
    });
    expect(fileRecovery.recover).toHaveBeenCalledWith(
      'run-current',
      true,
      true,
      expect.any(Function),
      false,
      { grantRetryForMs: expect.any(Number) },
    );
    expect(apiClient.createFileVoiceRun).not.toHaveBeenCalled();

    await voiceRunController.cancelFileRecovery('run-current');

    expect(fileRecovery.abandon).toHaveBeenCalledWith('run-current');
    expect(controller.asrDiagnostics.usedFileAsr('run-current')).toBe(true);
  });
  it('[speech.files-auto-run-guard] 文件结果迟到时原run已取消，不再换票或交付', async () => {
    controller.state = activeState({ phase: 'refining' });
    let resolve!: (text: string) => void;
    fileRecovery.recover.mockImplementationOnce(
      () =>
        new Promise<string>((done) => {
          resolve = done;
        }),
    );
    const pending = voiceRunController.recoverFile('run-current');
    voiceRunController.cancel();
    resolve('迟到全文');

    await expect(pending).resolves.toBeNull();
    expect(apiClient.createFileVoiceRun).not.toHaveBeenCalled();
  });
});

describe('自动文件 ASR fallback 遥测', () => {
  it.each(['run_cancelled', 'run_failed', 'run_empty'] as const)(
    '%s 保留已经启动的恢复尝试，即使没有恢复成功',
    async (name) => {
      controller.state = activeState({ phase: 'refining' });
      let finish!: (text: string) => void;
      fileRecovery.recover.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const recovery = voiceRunController.recoverFile('run-current');

      expect(fileRecovery.recover).toHaveBeenCalledWith(
        'run-current',
        true,
        true,
        expect.any(Function),
        false,
        { grantRetryForMs: expect.any(Number) },
      );
      if (name === 'run_cancelled') voiceRunController.handleGlobalEscape();
      else
        voiceRunController.reportFailure(
          'run-current',
          '终止',
          false,
          name === 'run_empty' ? 'no_speech_detected' : 'internal_error',
        );
      await flushPromises();

      expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
        'access-token',
        expect.objectContaining({ name, fileAsrEnabled: true }),
      );
      finish('');
      await recovery;
      controller.state = idleState();
      voiceRunController.arm();

      expect(controller.asrDiagnostics.usedFileAsr('run-current')).toBe(false);
    },
  );
  it('无效或旧 run 的恢复不设置标记，未尝试恢复的终态为否', async () => {
    await voiceRunController.recoverFile('stale-run');
    await voiceRunController.recoverFile('run-current');

    expect(fileRecovery.recover).not.toHaveBeenCalled();
    voiceRunController.handleGlobalEscape();
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({ fileAsrEnabled: false }),
    );
  });
  it('文件恢复抛错仍记录启用过 fallback', async () => {
    controller.state = activeState({ phase: 'refining' });
    fileRecovery.recover.mockRejectedValueOnce(new Error('upstream'));
    await voiceRunController.recoverFile('run-current');
    voiceRunController.reportFailure('run-current', '失败', false, 'internal_error');
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({ fileAsrEnabled: true }),
    );
  });
});

describe('音频文件时长遥测', () => {
  it.each([12345, 0, null])('终态携带文件时长 %s，不使用按键或处理耗时', async (duration) => {
    recordingStore.audioDurationMs.mockReturnValueOnce(duration);
    voiceRunController.handleGlobalEscape();
    await flushPromises();

    expect(recordingStore.audioDurationMs).toHaveBeenCalledWith('run-current');
    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        name: 'run_cancelled',
        audioDurationMs: duration,
      }),
    );
  });
});

describe('失败识别尝试的生产诊断', () => {
  it.each([
    { action: 'retry_later', code: 'upstream_unavailable', expected: 'error' },
    { action: 'network', transportFailure: 'timeout', expected: 'timeout' },
    { action: 'reauth', code: 'unauthorized', expected: 'rejected' },
  ] as const)('实时授权失败 $expected 随当前 run 终态上报', async (failure) => {
    apiClient.createVoiceRun.mockResolvedValueOnce({
      ok: false,
      status: 503,
      message: 'grant failed',
      ...failure,
    } as never);
    controller.state = idleState();
    voiceRunController.arm();
    const runId = voiceRunController.getState().runId!;
    await flushPromises();
    controller.state = activeState({ runId, phase: 'refining' });
    voiceRunController.reportFailure(runId, '终止', true, 'upstream_unavailable');
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        realtimeAsrResult: failure.expected,
        realtimeAsrFailureStep: 'grant',
      }),
    );
  });

  it.each(['succeeded', 'empty'] as const)(
    '实时 %s 清空失败步骤，后续清理和其他阶段失败不覆盖识别结果',
    async (result) => {
      controller.state = idleState();
      voiceRunController.arm();
      const runId = voiceRunController.getState().runId!;
      await flushPromises();
      controller.state = activeState({ runId, phase: 'refining' });
      voiceRunController.reportRuntime('old-run', {
        event: 'realtime_asr_attempt',
        step: 'grant',
        result: 'error',
      });
      voiceRunController.reportRuntime(runId, {
        event: 'realtime_asr_attempt',
        step: 'connect',
        result: 'timeout',
        attemptOnly: true,
      });
      voiceRunController.reportRuntime(runId, {
        event: 'realtime_asr_attempt',
        step: 'finish',
        result,
      });
      voiceRunController.reportRuntime(runId, {
        event: 'realtime_asr_attempt',
        step: 'finish',
        result: 'cancelled',
      });
      voiceRunController.reportFailure(runId, '后续整理失败', true, 'upstream_unavailable');
      await flushPromises();

      expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
        'access-token',
        expect.objectContaining({
          realtimeAsrResult: result,
          realtimeAsrFailureStep: null,
        }),
      );
    },
  );

  it('文字连接已升级但尚未就绪时超时，失败终态保留该阶段和文件切换原因', async () => {
    controller.state = idleState();
    voiceRunController.arm();
    const runId = voiceRunController.getState().runId!;
    await flushPromises();
    controller.state = activeState({ runId, phase: 'refining' });
    for (const state of ['starting', 'opened', 'sent', 'timeout'] as const)
      voiceRunController.reportRuntime(runId, { event: 'text_socket', state });
    voiceRunController.reportRuntime(runId, {
      event: 'file_asr_started',
      trigger: 'lag',
      pendingMs: 6500,
    });
    voiceRunController.reportRuntime(runId, { event: 'file_asr_prepare_failed' });
    voiceRunController.reportFailure(runId, '失败', true, 'upstream_unavailable');
    await flushPromises();
    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        name: 'run_failed',
        speechTrace: expect.arrayContaining([
          expect.objectContaining({
            kind: 'text',
            stage: 'ready',
            error: 'timeout',
            headersMs: expect.any(Number),
          }),
          expect.objectContaining({
            kind: 'file_prepare',
            trigger: 'lag',
            pendingMs: 6500,
            error: 'invalid_input',
          }),
        ]),
      }),
    );
  });
  it('实时故障被文件恢复成功后仍保留，终态后的迟到成功不改写快照', async () => {
    controller.state = idleState();
    voiceRunController.arm();
    const runId = voiceRunController.getState().runId!;
    await flushPromises();
    controller.state = activeState({ runId, phase: 'refining' });
    voiceRunController.reportRuntime(runId, {
      event: 'realtime_asr_attempt',
      step: 'connect',
      result: 'error',
    });
    fileRecovery.recover.mockImplementationOnce(async (...args) => {
      args[3]('request', 'succeeded');
      return '文件全文';
    });
    await voiceRunController.recoverFile(runId);
    voiceRunController.reportRuntime(runId, {
      event: 'realtime_asr_attempt',
      step: 'connect',
      result: 'superseded',
    });
    voiceRunController.reportFailure(runId, '后续失败', true, 'upstream_unavailable');
    await flushPromises();
    const body = apiClient.recordClientEvent.mock.calls.find(
      ([, event]) => event.name === 'run_failed',
    )![1];

    expect(body).toMatchObject({
      realtimeAsrResult: 'error',
      realtimeAsrFailureStep: 'connect',
      fileAsrResult: 'succeeded',
    });
    voiceRunController.reportRuntime(runId, {
      event: 'realtime_asr_attempt',
      step: 'finish',
      result: 'succeeded',
    });

    expect(body).toMatchObject({ realtimeAsrResult: 'error', realtimeAsrFailureStep: 'connect' });
  });

  it('文件准备失败时保留尝试记录，不显示慢提示', () => {
    controller.state = activeState({ phase: 'refining' });
    voiceRunController.reportRuntime('run-current', { event: 'file_asr_started' });
    voiceRunController.reportRuntime('run-current', { event: 'file_asr_prepare_failed' });

    expect(controller.asrDiagnostics.usedFileAsr('run-current')).toBe(true);
    expect(desktopNotifications.noteSpeechFallback).not.toHaveBeenCalled();
  });

  it('文件准备期间实时识别胜出，取消文件恢复时不显示慢提示', async () => {
    controller.state = activeState({ phase: 'refining' });
    voiceRunController.reportRuntime('run-current', { event: 'file_asr_started' });
    await voiceRunController.cancelFileRecovery('run-current');

    expect(desktopNotifications.noteSpeechFallback).not.toHaveBeenCalled();
  });

  it('shows the notice once after three seconds and ignores stale file events', async () => {
    vi.spyOn(performance, 'now').mockReturnValue(5000);
    controller.state = activeState({ phase: 'sustained' });
    voiceRunController.stop();
    const pending = voiceRunController.recoverFile('run-current');
    const report = fileRecovery.recover.mock.calls[0]![3];
    report('prepare');
    expect(desktopNotifications.noteSpeechFallback).not.toHaveBeenCalled();
    report('grant');
    report('request');
    await pending;
    expect(desktopNotifications.noteSpeechFallback).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3000);
    expect(desktopNotifications.noteSpeechFallback).toHaveBeenCalledExactlyOnceWith(false);
    controller.state = activeState({ phase: 'failed' });
    report('grant');
    controller.state = activeState({ phase: 'refining', runId: 'next-run' });
    report('grant');
    expect(desktopNotifications.noteSpeechFallback).toHaveBeenCalledOnce();
  });

  it('两路均失败时仍上传五项诊断，保留原有成功里程碑为空', async () => {
    controller.state = idleState();
    voiceRunController.arm();
    controller.state = activeState({ phase: 'refining' });
    let now = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    voiceRunController.reportRuntime('run-current', {
      event: 'asr_finish_started',
      finishBudgetMs: 14950,
      submittedAudioMs: 9200,
      pendingAudioMs: 450,
    });
    now = 1300;
    voiceRunController.reportRuntime('run-current', {
      event: 'asr_finish_attempt',
      waitMs: 1200,
      result: 'closed',
    });
    fileRecovery.recover.mockImplementationOnce(async (...args) => {
      const report = args[3] as (step: 'request', result: 'timeout') => void;
      now = 21341;
      report('request', 'timeout');
      throw new Error('private provider error');
    });
    await voiceRunController.recoverFile('run-current');
    voiceRunController.reportFailure('run-current', '不可用', true, 'upstream_unavailable');
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        name: 'run_failed',
        reason: 'service_unavailable',
        asrFinishWaitMs: 1200,
        asrFinishResult: 'closed',
        runDiagnostics: expect.objectContaining({
          finishBudgetMs: 14950,
          submittedAudioMs: 9200,
          pendingAudioMs: 450,
        }),
        fileAsrWaitMs: 20041,
        fileAsrFailureStep: 'request',
        fileAsrResult: 'timeout',
        stopKeyToAsrFinishedMs: null,
        stopSentToFinalReceivedMs: null,
      }),
    );
    const count = apiClient.recordClientEvent.mock.calls.length;
    voiceRunController.reportRuntime('run-current', {
      event: 'asr_finish_attempt',
      waitMs: 40000,
      result: 'finalized',
    });

    expect(apiClient.recordClientEvent.mock.calls).toHaveLength(count);
  });

  it('终态先到时记录在途尝试已等待时长，迟到文件回调不覆盖终态', async () => {
    controller.state = idleState();
    voiceRunController.arm();
    controller.state = activeState({ phase: 'refining' });
    let now = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    voiceRunController.reportRuntime('run-current', { event: 'asr_finish_started' });
    let resolve!: (text: string) => void;
    let report!: (step: 'request', result?: 'succeeded') => void;
    fileRecovery.recover.mockImplementationOnce((...args) => {
      report = args[3];
      report('request');
      return new Promise<string>((done) => {
        resolve = done;
      });
    });
    const pending = voiceRunController.recoverFile('run-current');
    now = 600;
    voiceRunController.reportFailure('run-current', '终止', false, 'internal_error');
    await flushPromises();
    const body = apiClient.recordClientEvent.mock.calls.find(
      ([, event]) => event.name === 'run_failed',
    )![1];

    expect(body).toMatchObject({
      asrFinishWaitMs: 500,
      asrFinishResult: 'cancelled',
      fileAsrWaitMs: 500,
      fileAsrFailureStep: 'request',
      fileAsrResult: 'cancelled',
    });
    now = 900;
    report('request', 'succeeded');
    resolve('迟到结果');
    await pending;

    expect(body).toMatchObject({ fileAsrWaitMs: 500, fileAsrResult: 'cancelled' });
  });
});
