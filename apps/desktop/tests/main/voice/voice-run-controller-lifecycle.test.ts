import { performance } from 'node:perf_hooks';
import { describe, expect, it, vi } from 'vitest';
import { SPEECH_FLOW_MAX_RUN_MS } from '@pressay/contracts';

import {
  activeState,
  apiClient,
  authStore,
  checkUpdatesSilently,
  clipboard,
  controller,
  currentSession,
  deliver,
  desktopNotifications,
  dictionaryStore,
  expectNoNotice,
  flushPromises,
  historyStore,
  idleState,
  logger,
  nativeHelper,
  onPlatform,
  outputMute,
  ownerEpoch,
  recordAppActivity,
  recordingStore,
  recovery,
  setOnboardingWindow,
  settings,
  startFocusRaw,
  voiceChannelWarmSlot,
  voiceRunController,
  windowManager,
  setupVoiceRunControllerTest,
} from './voice-run-controller.fixture.js';

const { admissionService } = await import('../../../src/main/updates/admission-service.js');
setupVoiceRunControllerTest();

it('已预连并确认点按，安全预检返回前版本被阻断，销毁录音且不发送上传许可', async () => {
  controller.state = idleState();
  let finishCheck!: (value: typeof startFocusRaw) => void;
  nativeHelper.focusContext.mockReturnValueOnce(
    new Promise((resolve) => {
      finishCheck = resolve;
    }),
  );
  voiceRunController.arm();
  await flushPromises();
  expect(windowManager.send).toHaveBeenCalledWith(
    'audio',
    'voice:start-requested',
    expect.objectContaining({ preparing: true }),
  );
  const starting = voiceRunController.start();
  const current = admissionService.current();
  const policy = vi.spyOn(admissionService, 'current').mockReturnValue({
    ...current,
    policy: { ...current.policy, status: 'unsupported' },
  });
  try {
    finishCheck(startFocusRaw);
    await starting;
    expect(voiceRunController.getState().phase).toBe('idle');
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
    expect(recordingStore.begin).not.toHaveBeenCalled();
    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'voice:start-requested',
      expect.objectContaining({ preparing: false }),
    );
  } finally {
    policy.mockRestore();
  }
});

describe('run 生命周期', () => {
  it.each(['dictation', 'command', 'translation'] as const)(
    '[pressay-rf-2026-11-06] %s 从 idle 启动检查一次，非 idle 间的迁移不重查且不等待检查',
    async (mode) => {
      checkUpdatesSilently.mockImplementationOnce(() => new Promise(() => {}));
      controller.state = idleState();
      controller.session = null;
      settings.translationLanguages = ['en'];
      voiceRunController.arm(undefined, mode);

      expect(voiceRunController.getState().phase).not.toBe('idle');
      expect(checkUpdatesSilently).toHaveBeenCalledOnce();
      voiceRunController.tap();
      await flushPromises();

      expect(checkUpdatesSilently).toHaveBeenCalledOnce();
    },
  );
  it.each([[[]], [['ja']]])(
    '[pressay-rf-2026-11-02-2] 任务冻结运行默认而不修改账户语言：%j',
    async (saved) => {
      const previous = settings.spokenLanguages;
      settings.spokenLanguages = saved;
      try {
        controller.state = idleState();
        controller.session = null;
        voiceRunController.arm();
        await flushPromises();
        await voiceRunController.start();
        const ticket = windowManager.send.mock.calls.find(
          ([, channel]) => channel === 'voice:start-requested',
        )?.[2] as {
          config: { spokenLanguages: string[] };
        };

        expect(ticket.config.spokenLanguages).toEqual(saved.length ? ['ja'] : ['zh', 'en']);
        expect(settings.spokenLanguages).toEqual(saved.length ? ['ja'] : []);
      } finally {
        settings.spokenLanguages = previous;
      }
    },
  );
  it.each(['closed', 'background'] as const)(
    '引导状态残留但窗口为 %s 时，普通口述仍写入外部目标并保存历史',
    async (state) => {
      setOnboardingWindow(state === 'closed' ? null : { isFocused: () => false });
      controller.state = idleState();
      controller.session = null;
      voiceRunController.setOnboardingPracticeActive(true, 'editable', 'practice-test');
      voiceRunController.setOnboardingPracticeSelection('上次练习留下的选区');
      voiceRunController.arm();
      await flushPromises();
      const runId = voiceRunController.getState().runId!;

      expect(voiceRunController.getState().mode).toBe('dictation');
      expect(nativeHelper.focusContext).toHaveBeenCalled();
      expect(controller.practice.run).toBeNull();
      controller.state = activeState({ runId, phase: 'refining' });
      voiceRunController.reportResult({
        runId,
        serverRunId: 'wire-after-onboarding',
        transcript: '正常输入测试',
        refinedText: '正常输入测试。',
        durationMs: 1000,
        detectedLanguage: 'zh',
        wordCount: 6,
      });
      await flushPromises();
      await flushPromises();

      expect(nativeHelper.insertText).toHaveBeenCalled();
      expect(historyStore.append).toHaveBeenCalledWith(
        expect.objectContaining({ text: '正常输入测试。', status: 'inserted' }),
      );
      expect(windowManager.send).not.toHaveBeenCalledWith(
        'onboarding',
        'onboarding:practice-result',
        expect.anything(),
      );
    },
  );

  it('后台引导的按键演示不吞掉其他应用里的语音手势', async () => {
    setOnboardingWindow({ isFocused: () => false });
    controller.state = idleState();
    controller.session = null;
    voiceRunController.setOnboardingShortcutDemoActive(true);
    voiceRunController.arm();
    await flushPromises();
    // When returning to the demo page after pressing, the ongoing normal gesture must not be interrupted.
    setOnboardingWindow({ isFocused: () => true });
    voiceRunController.tap();
    await flushPromises();

    expect(voiceRunController.getState()).toMatchObject({ phase: 'preparing', confirmed: true });
    expect(recordAppActivity).toHaveBeenCalledWith('formal_run');
  });

  it.each(['dictation', 'translation', 'command'] as const)(
    '前台引导确认 %s 快捷键时不预录、不建连、不打开翻译设置',
    (mode) => {
      controller.state = idleState();
      voiceRunController.setOnboardingShortcutDemoActive(true);
      expect(voiceRunController.observingShortcutDemo).toBe(true);
      voiceRunController.arm(undefined, mode);
      voiceRunController.tap(undefined, mode);
      voiceRunController.holdHint();

      expect(voiceRunController.getState()).toEqual(idleState());
      expect(windowManager.send).not.toHaveBeenCalled();
      expect(windowManager.openTranslationSetup).not.toHaveBeenCalled();
      expect(apiClient.createVoiceRun).not.toHaveBeenCalled();
    },
  );

  it('按下快捷键后才收到前台演示注册，立即销毁未确认预录，松开不启动录音', async () => {
    controller.state = idleState();
    voiceRunController.arm();
    expect(voiceRunController.getState()).toMatchObject({ phase: 'preparing', confirmed: false });
    voiceRunController.setOnboardingShortcutDemoActive(true);
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
    voiceRunController.tap();
    await flushPromises();
    expect(voiceRunController.getState()).toEqual(idleState());
    expect(recordingStore.begin).not.toHaveBeenCalled();
  });

  it('已开始的录音不会因前台演示注册而取消，仍可用任一模式键结束', () => {
    controller.state = activeState({ phase: 'sustained' });
    voiceRunController.setOnboardingShortcutDemoActive(true);
    expect(voiceRunController.observingShortcutDemo).toBe(false);
    expect(voiceRunController.getState().phase).toBe('sustained');
    voiceRunController.arm(undefined, 'command');
    voiceRunController.tap(undefined, 'command');
    expect(voiceRunController.getState()).toMatchObject({ phase: 'refining', mode: 'dictation' });
  });

  it('引导练习复用正式采音，但不读取或绑定外部目标', async () => {
    controller.state = idleState();
    controller.session = null;
    voiceRunController.setOnboardingPracticeActive(true, 'editable', 'practice-test');

    voiceRunController.arm();
    await flushPromises();

    expect(nativeHelper.focusContext).not.toHaveBeenCalled();
    expect(currentSession()).toBeNull();
    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'voice:prepare-requested',
      expect.objectContaining({ runId: expect.any(String), microphoneDeviceId: null }),
    );
  });

  it('练习只开内存录音，翻译退回原文也不写入正式历史', async () => {
    controller.state = idleState();
    voiceRunController.setOnboardingPracticeActive(true, 'editable', 'practice-test');
    voiceRunController.arm();
    await voiceRunController.start();
    const runId = voiceRunController.getState().runId!;
    expect(recordingStore.begin).toHaveBeenCalledWith(runId, 'dictation', 'memory-only');
    controller.inputMode = 'translation';
    voiceRunController.reportResult({
      runId,
      serverRunId: 'wire-practice',
      transcript: '例句',
      refinedText: '例句',
      durationMs: 500,
      detectedLanguage: 'zh',
      wordCount: 2,
      quality: 'raw_recovery',
    });
    await flushPromises();
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(recordingStore.discardTransient).toHaveBeenCalledWith(runId);
  });

  it('翻译取消时保留的残片仍按翻译处理', () => {
    controller.state = activeState({ phase: 'sustained' });
    controller.inputMode = 'translation';
    voiceRunController.reportRecovery(recovery({ rawText: '翻译例句', runText: '翻译例句' }));
    voiceRunController.handleGlobalEscape();
    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({ inputMode: 'translation', status: 'closed', text: '翻译例句' }),
    );
  });

  it('引导练习终态只回显结果，不注入目标应用或写历史', async () => {
    controller.state = activeState({ phase: 'refining' });
    voiceRunController.setOnboardingPracticeActive(true, 'editable', 'practice-test');
    controller.practice.run = {
      runId: 'run-current',
      practiceId: 'practice-test',
      target: 'editable',
    };
    // The result is fixed at the time of pressing, and the guidance is switched out during recording without changing it for the external application.
    setOnboardingWindow({ isFocused: () => false });

    voiceRunController.reportResult({
      serverRunId: 'wire-run-current',
      runId: 'run-current',
      transcript: '嗯，明天下午三点，不对，四点开会。',
      refinedText: '明天下午四点开会。',
      durationMs: 1_800,
      detectedLanguage: 'zh',
      wordCount: 10,
    });
    await flushPromises();
    voiceRunController.reportPracticeDelivered('run-current');
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        eventId: 'run-current',
        name: 'run_editable_inserted',
        mode: 'dictation',
      }),
    );

    expect(windowManager.send).toHaveBeenCalledWith(
      'onboarding',
      'onboarding:practice-result',
      expect.objectContaining({
        transcript: '嗯，明天下午三点，不对，四点开会。',
        refinedText: '明天下午四点开会。',
      }),
    );
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(voiceRunController.getState().phase).toBe('idle');
  });

  it('引导练习中长按只回传教学提示，不起 run 也不打通用回执', () => {
    controller.state = activeState({ phase: 'preparing', confirmed: false });
    voiceRunController.setOnboardingPracticeActive(true, 'editable', 'practice-test');
    controller.practice.run = {
      runId: 'run-current',
      practiceId: 'practice-test',
      target: 'editable',
    };

    voiceRunController.holdHint();

    expect(windowManager.send).toHaveBeenCalledWith('onboarding', 'onboarding:practice-hint', true);
    expect(desktopNotifications.showHoldHint).not.toHaveBeenCalled();
    expect(apiClient.recordClientEvent).not.toHaveBeenCalled();
    expect(apiClient.createVoiceRun).not.toHaveBeenCalled();

    voiceRunController.arm(undefined, 'command', true);

    expect(windowManager.send).toHaveBeenCalledWith(
      'onboarding',
      'onboarding:practice-hint',
      false,
    );
    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'voice:prepare-requested',
      expect.anything(),
    );
    expect(voiceRunController.getState()).toMatchObject({ mode: 'command', confirmed: false });
  });

  it('引导指令键冻结选区：T_press 冻结引导窗上报的选区，不经辅助功能读自家窗口', async () => {
    controller.state = idleState();
    controller.session = null;
    voiceRunController.setOnboardingPracticeActive(true, 'editable', 'practice-test');
    voiceRunController.setOnboardingPracticeSelection('明天下午四点开会，资料我晚点发。');

    voiceRunController.arm(undefined, 'command');
    await flushPromises();

    expect(voiceRunController.getState()).toMatchObject({ phase: 'preparing', mode: 'command' });
    expect(controller.selection).toBe('明天下午四点开会，资料我晚点发。');
    expect(nativeHelper.selectionSnapshot).not.toHaveBeenCalled();
    expect(nativeHelper.focusContext).not.toHaveBeenCalled();

    // The selection changes later, but does not affect this material: T_press read-only once.
    voiceRunController.setOnboardingPracticeSelection(null);

    expect(controller.selection).toBe('明天下午四点开会，资料我晚点发。');
  });

  it('引导练习的改写走正式改写管线，结果连同冻结选区回练习框，不注入不写历史', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    voiceRunController.setOnboardingPracticeActive(true, 'editable', 'practice-test');
    controller.practice.run = {
      runId: 'run-current',
      practiceId: 'practice-test',
      target: 'editable',
    };
    controller.selection = '明天下午四点开会，资料我晚点发。';

    voiceRunController.reportResult({
      serverRunId: 'wire-run-current',
      runId: 'run-current',
      transcript: '整理成三点',
      refinedText: '整理成三点',
      durationMs: 1_500,
      detectedLanguage: 'zh',
      wordCount: 4,
      purpose: 'dictation',
    });
    await flushPromises();
    await flushPromises();

    expect(apiClient.command).toHaveBeenCalledExactlyOnceWith(
      'access-token',
      expect.objectContaining({
        text: '明天下午四点开会，资料我晚点发。',
        instruction: '整理成三点',
      }),
      expect.any(AbortSignal),
    );
    expect(windowManager.send).toHaveBeenCalledWith(
      'onboarding',
      'onboarding:practice-result',
      expect.objectContaining({
        mode: 'command',
        selection: '明天下午四点开会，资料我晚点发。',
        transcript: '整理成三点',
        refinedText: '改写后的文字。',
      }),
    );
    voiceRunController.reportPracticeDelivered('run-current');
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        eventId: 'run-current',
        name: 'run_editable_inserted',
        mode: 'command',
      }),
    );
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(voiceRunController.getState().phase).toBe('idle');
  });

  it.each([
    { scenario: '失败提示关闭后重试', retryWhileFailedShown: false },
    { scenario: '失败提示仍在时重试', retryWhileFailedShown: true },
  ])('引导改写首次失败，$scenario成功后仍写入练习框', async ({ retryWhileFailedShown }) => {
    vi.useFakeTimers();
    controller.state = idleState();
    controller.session = null;
    voiceRunController.setOnboardingPracticeActive(true, 'editable', 'practice-test');
    voiceRunController.setOnboardingPracticeSelection('明天下午四点开会，资料我晚点发。');

    async function speakInstruction(): Promise<string> {
      voiceRunController.arm(undefined, 'command');
      await vi.advanceTimersByTimeAsync(0);
      const runId = voiceRunController.getState().runId!;
      controller.state = { ...voiceRunController.getState(), phase: 'refining', confirmed: true };
      voiceRunController.reportResult({
        runId,
        serverRunId: `wire-${runId}`,
        transcript: '翻译成英文',
        refinedText: '翻译成英文',
        durationMs: 1_000,
        detectedLanguage: 'zh',
        wordCount: 5,
        purpose: 'dictation',
      });
      await vi.advanceTimersByTimeAsync(0);
      return runId;
    }

    apiClient.command.mockResolvedValueOnce({
      ok: false,
      status: 503,
      code: 'upstream_unavailable',
      action: 'retry_later',
    });
    await speakInstruction();

    expect(voiceRunController.getState().phase).toBe('failed');
    expect(desktopNotifications.showRunFailed).toHaveBeenCalled();
    if (!retryWhileFailedShown) await vi.advanceTimersByTimeAsync(5_000);

    const retryRunId = await speakInstruction();

    expect(apiClient.command).toHaveBeenCalledTimes(2);
    expect(windowManager.send).toHaveBeenCalledWith(
      'onboarding',
      'onboarding:practice-result',
      expect.objectContaining({
        runId: retryRunId,
        mode: 'command',
        refinedText: '改写后的文字。',
      }),
    );
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
  });

  it('退出练习页即忘掉练习框选区，随后正常快捷键不会误判为改写', () => {
    voiceRunController.setOnboardingPracticeActive(true, 'editable', 'practice-test');
    voiceRunController.setOnboardingPracticeSelection('练习框里的字');

    expect(controller.practice.selection).toBe('练习框里的字');

    voiceRunController.setOnboardingPracticeActive(false);

    expect(controller.practice.selection).toBeNull();
  });

  async function beginReadonlyPractice(): Promise<string> {
    controller.state = idleState();
    controller.session = null;
    voiceRunController.setOnboardingPracticeActive(true, 'readonly', 'practice-test');
    voiceRunController.setOnboardingPracticeSelection('The meeting starts at four.');
    voiceRunController.arm(undefined, 'command');
    await flushPromises();
    expect(controller.practice.run?.target).toBe('readonly');
    expect(controller.selection).toBe('The meeting starts at four.');
    controller.state = { ...voiceRunController.getState(), phase: 'refining', confirmed: true };
    return controller.state.runId!;
  }

  function reportTranslationInstruction(runId: string): void {
    voiceRunController.reportResult({
      runId,
      serverRunId: 'wire-translation',
      transcript: '翻译成中文',
      refinedText: '翻译成中文',
      durationMs: 1_000,
      detectedLanguage: 'zh',
      wordCount: 5,
      purpose: 'dictation',
    });
  }

  it.each([
    { scenario: '剪贴板写入成功', clipboardFails: false },
    { scenario: '剪贴板写入失败', clipboardFails: true },
  ])('只读翻译经正式改写后展示结果通知（$scenario）', async ({ clipboardFails }) => {
    const runId = await beginReadonlyPractice();
    apiClient.command.mockResolvedValueOnce({
      ok: true,
      data: {
        requestId: 'translation-1',
        text: '会议四点开始。',
        wordCount: 7,
        delivery: 'replace',
      },
    });
    if (clipboardFails)
      clipboard.writeText.mockImplementationOnce(() => {
        throw new Error('clipboard unavailable');
      });
    // Cancel selection during recording, no change to frozen materials or the destination of results.
    voiceRunController.setOnboardingPracticeSelection(null);
    reportTranslationInstruction(runId);
    await flushPromises();
    await flushPromises();

    expect(apiClient.command).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        text: 'The meeting starts at four.',
        instruction: '翻译成中文',
      }),
      expect.any(AbortSignal),
    );
    expect(clipboard.writeText).toHaveBeenCalledWith('会议四点开始。');
    if (clipboardFails) {
      expect(desktopNotifications.showCommandModeResultBlocked).toHaveBeenCalledWith(
        '会议四点开始。',
        undefined,
      );
      expect(desktopNotifications.showCommandModeResultCopied).not.toHaveBeenCalled();
      expect(recordingStore.remove).not.toHaveBeenCalled();
    } else {
      expect(desktopNotifications.showCommandModeResultCopied).toHaveBeenCalledWith(
        '会议四点开始。',
        undefined,
      );
      expect(recordingStore.remove).not.toHaveBeenCalled();
    }

    expect(windowManager.send).toHaveBeenCalledWith(
      'onboarding',
      'onboarding:practice-result',
      expect.objectContaining({
        mode: 'command',
        selection: 'The meeting starts at four.',
        refinedText: '会议四点开始。',
      }),
    );
    expect(apiClient.recordClientEvent).toHaveBeenCalledExactlyOnceWith(
      'access-token',
      expect.objectContaining({
        eventId: runId,
        name: clipboardFails ? 'run_non_editable_failed' : 'run_non_editable_clipboard',
        mode: 'command',
        ...(clipboardFails ? { reason: 'clipboard_write_failed' } : {}),
      }),
    );
    expect(nativeHelper.focusContext).not.toHaveBeenCalled();
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(dictionaryStore.noteTaskUsage).not.toHaveBeenCalled();

    voiceRunController.setOnboardingPracticeActive(false);

    expect(desktopNotifications.dismissInstance).toHaveBeenCalledExactlyOnceWith(
      clipboardFails ? 'practice-result-blocked' : 'practice-result-copied',
    );
    expect(controller.practice.noticeId).toBeNull();
  });

  it('离开只读练习会中止改写，迟到的译文不能弹窗或覆盖下一页', async () => {
    const runId = await beginReadonlyPractice();
    let resolveRewrite!: (result: Awaited<ReturnType<typeof apiClient.command>>) => void;
    apiClient.command.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRewrite = resolve;
        }),
    );
    reportTranslationInstruction(runId);
    await flushPromises();
    const signal = apiClient.command.mock.calls.at(-1)?.[2];
    voiceRunController.setOnboardingPracticeActive(false);

    expect(signal?.aborted).toBe(true);
    voiceRunController.setOnboardingPracticeActive(true, 'editable', 'practice-test');
    voiceRunController.arm();
    await flushPromises();
    const nextRun = voiceRunController.getState();

    resolveRewrite({
      ok: true,
      data: { requestId: 'late-translation', text: '迟到译文', wordCount: 4, delivery: 'replace' },
    });
    await flushPromises();

    expect(voiceRunController.getState()).toEqual(nextRun);
    expect(
      windowManager.send.mock.calls.filter(
        ([, channel]) => channel === 'onboarding:practice-result',
      ),
    ).toHaveLength(0);
    expect(desktopNotifications.showCommandModeResultCopied).not.toHaveBeenCalled();
    expect(desktopNotifications.showCommandModeResultBlocked).not.toHaveBeenCalled();
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
  });

  it('候选期长按提示走教学档回执，run 在跑时保持沉默', () => {
    controller.state = activeState({ phase: 'preparing', confirmed: false });
    voiceRunController.holdHint();

    expect(desktopNotifications.showHoldHint).toHaveBeenCalledOnce();

    desktopNotifications.showHoldHint.mockClear();
    controller.state = activeState({ phase: 'sustained' });
    voiceRunController.holdHint();

    expect(desktopNotifications.showHoldHint).not.toHaveBeenCalled();
  });

  it('预录立即开麦并绑定目标元数据，确认前并行取票建连', async () => {
    controller.state = idleState();
    controller.session = null;

    voiceRunController.arm();
    await flushPromises();

    expect(windowManager.ensureSurfaces).toHaveBeenCalledOnce();
    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'voice:prepare-requested',
      expect.objectContaining({ runId: expect.any(String), microphoneDeviceId: null }),
    );
    // `T_press` Momentary binding of delivery targets (read-only metadata), preparing for connection, but not confirming tasks.
    expect(nativeHelper.focusContext).toHaveBeenCalledOnce();
    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
    expect(desktopNotifications.noteDictateAttempt).not.toHaveBeenCalled();
    expect(currentSession()?.target).toMatchObject({ appBundleId: 'com.example.start' });

    await voiceRunController.start();

    expect(desktopNotifications.noteDictateAttempt).toHaveBeenCalledOnce();
    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
    const ticket = windowManager.send.mock.calls.find(
      ([, channel]) => channel === 'voice:start-requested',
    )?.[2] as Record<string, unknown>;
    // The run identity issued by the server is delivered with the ticket: the final state `refined` will no longer be displayed.
    expect(ticket).toMatchObject({
      url: 'wss://pressay.invalid/ws?ticket=ticket-1',
      serverRunId: 'wire-run-current',
    });
    // When reading fails, the config does not carry context, which does not affect the oral startup.
    expect((ticket['config'] as Record<string, unknown>)['context']).toBeUndefined();
  });

  it('关闭自动静音时，就绪音等到确认、安全预检与首个合规样本，每个 run 只播一次', async () => {
    controller.state = idleState();
    controller.session = null;

    voiceRunController.arm();
    const runId = voiceRunController.getState().runId!;
    voiceRunController.reportCapturing(runId);

    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      'ready-to-speak',
    );

    await voiceRunController.start();
    voiceRunController.reportCapturing(runId);

    expect(
      windowManager.send.mock.calls.filter(
        ([window, channel, sound]) =>
          window === 'audio' && channel === 'feedback:sound' && sound === 'ready-to-speak',
      ),
    ).toHaveLength(1);
  });

  it.each([
    ['dictation', 'stop'],
    ['translation', 'cancel'],
    ['command', 'error'],
  ] as const)(
    '%s 预录不静音，确认且开麦时立即静音并跳过就绪音，%s 时请求恢复',
    async (mode, end) => {
      settings.muteBackgroundAudio = true;
      controller.state = idleState();
      controller.session = null;

      settings.translationLanguages = ['en'];
      voiceRunController.arm(undefined, mode);
      const runId = voiceRunController.getState().runId!;
      voiceRunController.reportCapturing(runId);
      expect(outputMute.start).not.toHaveBeenCalled();

      await voiceRunController.start();
      expect(outputMute.start).toHaveBeenCalledExactlyOnceWith();
      expect(voiceRunController.getState().phase).toBe('sustained');
      expect(windowManager.send).not.toHaveBeenCalledWith(
        'audio',
        'feedback:sound',
        'ready-to-speak',
      );
      voiceRunController.reportCapturing(runId);
      expect(outputMute.start).toHaveBeenCalledTimes(1);

      outputMute.stop.mockClear();
      if (end === 'error') {
        voiceRunController.fail({ message: 'microphone unavailable', retryable: false });
      } else {
        voiceRunController[end]();
      }
      expect(outputMute.stop).toHaveBeenCalled();
    },
  );

  it('关闭交互提示音且开启自动静音时，麦克风就绪后立即静音', async () => {
    settings.interactionSounds = false;
    settings.muteBackgroundAudio = true;
    controller.state = idleState();
    controller.session = null;
    voiceRunController.arm();
    await voiceRunController.start();
    voiceRunController.reportCapturing(voiceRunController.getState().runId!);
    expect(outputMute.start).toHaveBeenCalledExactlyOnceWith();
  });

  it('上次静音尚未恢复，新录音已关闭自动静音且提前停止，不补播过期的就绪音', async () => {
    controller.state = idleState();
    controller.session = null;
    voiceRunController.arm();
    await voiceRunController.start();
    outputMute.afterRestore.mockImplementationOnce(() => {});
    voiceRunController.reportCapturing(voiceRunController.getState().runId!);
    voiceRunController.stop();
    outputMute.afterRestore.mock.calls[0]![0]();
    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      'ready-to-speak',
    );
  });

  it('系统声音恢复前终稿照常写入，恢复后才播放完成提示音', async () => {
    settings.muteBackgroundAudio = true;
    controller.state = activeState({ phase: 'sustained' });
    voiceRunController.stop();
    outputMute.afterRestore.mockImplementationOnce(() => {});
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '测试',
      refinedText: '测试。',
      durationMs: 1_000,
      detectedLanguage: 'zh',
      wordCount: 2,
    });
    await flushPromises();
    await flushPromises();
    expect(voiceRunController.getState().phase).toBe('succeeded');
    expect(outputMute.stop).toHaveBeenCalledBefore(outputMute.afterRestore);
    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      'refinement-complete',
    );
    outputMute.afterRestore.mock.calls[0]![0]();
    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      'refinement-complete',
    );
  });

  it.each(['正常恢复', '已开始新预录', '已关闭交互提示音'] as const)(
    '录音失败立即显示通知，恢复时%s，只有正常恢复才播放错误提示音',
    (scenario) => {
      settings.muteBackgroundAudio = true;
      controller.state = activeState({ phase: 'sustained' });
      outputMute.afterRestore.mockImplementationOnce(() => {});
      voiceRunController.fail({ message: 'busy', retryable: false, kind: 'microphone_busy' });
      expect(desktopNotifications.showMicrophoneBusy).toHaveBeenCalledOnce();
      expect(outputMute.stop).toHaveBeenCalledBefore(outputMute.afterRestore);
      const attention = () =>
        windowManager.send.mock.calls.filter(
          ([, channel, sound]) => channel === 'feedback:sound' && sound === 'attention-required',
        );
      expect(attention()).toHaveLength(0);
      if (scenario === '已开始新预录') voiceRunController.arm();
      if (scenario === '已关闭交互提示音') settings.interactionSounds = false;
      outputMute.afterRestore.mock.calls[0]![0]();
      expect(attention()).toHaveLength(scenario === '正常恢复' ? 1 : 0);
    },
  );

  it('停录通知前已接收终稿，切换自动静音不会再次压低系统音量', async () => {
    settings.muteBackgroundAudio = true;
    controller.state = idleState();
    controller.session = null;
    voiceRunController.arm();
    await voiceRunController.start();
    const runId = voiceRunController.getState().runId!;
    voiceRunController.reportCapturing(runId);
    expect(outputMute.start).toHaveBeenCalledOnce();
    outputMute.stop.mockClear();
    voiceRunController.reportResult({
      runId,
      serverRunId: 'wire-run-current',
      transcript: '测试',
      refinedText: '测试。',
      durationMs: 1_000,
      detectedLanguage: 'zh',
      wordCount: 2,
    });
    expect(outputMute.stop).toHaveBeenCalled();
    voiceRunController.setDictationOutputMute(true);
    expect(outputMute.start).toHaveBeenCalledOnce();
    await flushPromises();
  });

  it('录音开始时关闭自动静音不会改变输出，录音途中切换立即生效', async () => {
    settings.interactionSounds = false;
    controller.state = idleState();
    controller.session = null;
    voiceRunController.arm();
    await voiceRunController.start();
    voiceRunController.reportCapturing(voiceRunController.getState().runId!);
    expect(outputMute.start).not.toHaveBeenCalled();

    voiceRunController.setDictationOutputMute(true);
    expect(outputMute.start).toHaveBeenCalledOnce();
    outputMute.stop.mockClear();
    voiceRunController.setDictationOutputMute(false);
    expect(outputMute.stop).toHaveBeenCalledOnce();
  });

  it('T_speak 事件记录开麦、首块与设备真实开麦三段时延，字段可通过 devlog 写盘过滤', async () => {
    const { sanitizeDevlogAttributes } = await import('@deepflywheel/devlog');
    controller.state = idleState();
    controller.session = null;
    voiceRunController.arm();
    const runId = voiceRunController.getState().runId!;
    await voiceRunController.start();
    voiceRunController.reportCapturing(runId, {
      micOpenMs: 19,
      firstSampleMs: 22,
      deviceLiveMs: 222,
      liveReason: 'startup_mute',
      trimmedMs: 200,
    });
    const event = (
      logger.event.mock.calls as unknown as [
        string,
        { eventName: string; attrs?: Record<string, unknown> },
      ][]
    ).find(([, entry]) => entry.eventName === 'voice.capture.ready')?.[1];
    const attrs = {
      'voice.mic_open_latency_ms': 19,
      'voice.first_sample_latency_ms': 22,
      'voice.device_live_latency_ms': 222,
      'voice.live_reason': 'startup_mute',
      'voice.startup_trimmed_ms': 200,
    };

    expect(event?.attrs).toEqual(attrs);
    expect(sanitizeDevlogAttributes(attrs)).toEqual(attrs);
    voiceRunController.cancel();
  });

  it('确认前释放只销毁本地预录，不写历史且迟到票据不建连', () => {
    controller.state = idleState();
    controller.session = null;

    voiceRunController.arm();

    expect(voiceRunController.getState()).toMatchObject({ phase: 'preparing', confirmed: false });
    voiceRunController.discard();

    expect(voiceRunController.getState().phase).toBe('idle');
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
  });

  it('销毁候选必须连会话一起清：在 Pressay 自己窗口上按下又松开，下一次口述仍绑定新目标', async () => {
    controller.state = idleState();
    controller.session = null;
    // First time: The foreground is Pressay himself, without a focus control, and the candidate target is empty. The user then releases the button, and the candidate is destroyed.
    nativeHelper.focusContext.mockResolvedValueOnce({
      appName: 'Pressay',
      appBundleId: 'ai.pressay.desktop',
      appPid: process.pid,
      editable: false,
      secure: false,
    });
    voiceRunController.arm();
    await flushPromises();

    expect(currentSession()?.target ?? null).toBeNull();
    voiceRunController.discard();

    expect(currentSession()).toBeNull();

    // Second attempt: Switch back to the initial application and press again. The binding must occur on this instance, not on the previous empty target.
    voiceRunController.arm();
    await flushPromises();

    expect(nativeHelper.focusContext).toHaveBeenCalledTimes(2);
    expect(currentSession()?.target).toMatchObject({ appBundleId: 'com.example.start' });
  });

  it('安全输入框在确认前阻断：本地预录被销毁，不上传音频或写历史', async () => {
    controller.state = idleState();
    controller.session = null;
    nativeHelper.focusContext.mockResolvedValueOnce({ ...startFocusRaw, secure: true });

    voiceRunController.arm();
    await flushPromises();
    await voiceRunController.start();

    expect(voiceRunController.getState().phase).toBe('idle');
    // Pre-recording and blocking decisions are parallel: when the decision is hit, the buffer is destroyed, and no sample is allowed to leave the local machine.
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
    expect(historyStore.append).not.toHaveBeenCalled();
    // Secure input box silent rejection: The password box is visible to users, which is why it is important to secure it.
    expect(desktopNotifications.showVoiceInputUnverified).not.toHaveBeenCalled();
  });

  it('辅助功能权限失效时无法排除安全输入，确认前失败关闭并销毁预录', async () => {
    controller.state = idleState();
    controller.session = null;
    nativeHelper.focusContext.mockResolvedValueOnce({ ...startFocusRaw, accessibility: false });

    voiceRunController.arm();
    await flushPromises();
    await voiceRunController.start();

    expect(voiceRunController.getState().phase).toBe('idle');
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
    expect(desktopNotifications.showVoiceInputUnverified).toHaveBeenCalledOnce();
  });

  it('安全预检在确认后才返回阻断时同样静默：不出声、不回执', async () => {
    controller.state = idleState();
    controller.session = null;
    let finishFocusCheck!: (value: typeof startFocusRaw) => void;
    nativeHelper.focusContext.mockReturnValueOnce(
      new Promise((resolve) => {
        finishFocusCheck = resolve;
      }),
    );

    voiceRunController.arm();
    const starting = voiceRunController.start();
    finishFocusCheck({ ...startFocusRaw, secure: true });
    await starting;

    expect(voiceRunController.getState()).toMatchObject(idleState());
    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      'attention-required',
    );
    expect(desktopNotifications.showVoiceInputUnverified).not.toHaveBeenCalled();
  });

  it('预录不等焦点检查：焦点往返完成前已请求开麦', () => {
    controller.state = idleState();
    controller.session = null;
    nativeHelper.focusContext.mockReturnValueOnce(new Promise(() => {}));

    voiceRunController.arm();

    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'voice:prepare-requested',
      expect.objectContaining({ runId: expect.any(String) }),
    );
  });

  it('本地语音凭据缺失时立即结束听写并显示配置提示', async () => {
    controller.state = idleState();
    apiClient.createVoiceRun.mockResolvedValueOnce({
      ok: false,
      status: 503,
      code: 'upstream_unavailable',
      action: 'retry_later',
      message: 'missing configuration',
      devSpeechConfigMissing: true,
    } as never);

    voiceRunController.arm();
    await voiceRunController.start();

    expect(voiceRunController.getState()).toMatchObject({
      phase: 'failed',
      failureKind: 'dev_speech_not_configured',
    });
    expect(desktopNotifications.showRunFailed).toHaveBeenCalledExactlyOnceWith(
      'error.dev_speech_not_configured',
      false,
    );
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
  });

  it('票据接口拒绝失效会话时回到登录，不误报服务不可达', async () => {
    controller.state = idleState();
    apiClient.createVoiceRun.mockResolvedValueOnce({
      ok: false,
      status: 401,
      code: 'unauthorized',
      action: 'reauth',
      message: '登录状态已失效，请重新登录',
    } as never);

    voiceRunController.arm();
    await voiceRunController.start();

    expect(authStore.invalidateSession).toHaveBeenCalledOnce();
    expect(voiceRunController.getState()).toMatchObject({
      phase: 'failed',
      failureKind: 'unauthorized',
    });
    // InvalidateSession generates a unique login prompt, no longer overlapping with the same meaning as "run failed".
    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      'attention-required',
    );
  });

  it('票据接口返回额度耗尽时先显示额度阻塞再播声，不等在途 /me', async () => {
    controller.state = idleState();
    authStore.syncUser.mockReturnValueOnce(new Promise(() => {}));
    apiClient.createVoiceRun.mockResolvedValueOnce({
      ok: false,
      status: 429,
      code: 'quota_exhausted',
      action: 'wait_quota',
      message: '本周额度已用完',
    } as never);

    voiceRunController.arm();
    await voiceRunController.start();

    expect(voiceRunController.getState()).toMatchObject({
      phase: 'failed',
      failureKind: 'quota_exhausted',
    });
    expect(desktopNotifications.noteQuotaCapabilityBlocked).toHaveBeenCalledOnce();
    expect(authStore.syncUser).toHaveBeenCalledOnce();
    expect(desktopNotifications.noteQuota).not.toHaveBeenCalled();
    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
    const attentionCallIndex = windowManager.send.mock.calls.findIndex(
      ([window, channel, sound]) =>
        window === 'audio' && channel === 'feedback:sound' && sound === 'attention-required',
    );

    expect(attentionCallIndex).toBeGreaterThanOrEqual(0);
    expect(
      desktopNotifications.noteQuotaCapabilityBlocked.mock.invocationCallOrder[0],
    ).toBeLessThan(windowManager.send.mock.invocationCallOrder[attentionCallIndex]!);
  });

  it('额度刷新失败时保留 429 阻塞语义，不用旧快照撤销或编造时刻', async () => {
    controller.state = idleState();
    vi.spyOn(ownerEpoch, 'guard').mockReturnValue({ ownerId: 'owner-test', valid: () => true });
    authStore.syncUser.mockRejectedValueOnce(new Error('/me unavailable'));
    authStore.snapshot.mockReturnValueOnce({ quota: null } as never);
    apiClient.createVoiceRun.mockResolvedValueOnce({
      ok: false,
      status: 429,
      code: 'quota_exhausted',
      action: 'wait_quota',
      message: '本周额度已用完',
    } as never);

    voiceRunController.arm();
    await voiceRunController.start();
    await flushPromises();

    expect(desktopNotifications.noteQuotaCapabilityBlocked).toHaveBeenCalledOnce();
    expect(desktopNotifications.noteQuota).not.toHaveBeenCalled();
    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
  });

  it.each(['dictation', 'command'] as const)(
    '[pressay-rf-2026-10-25-8] Main 在 %s 达到录音时长上限只执行一次正常停止',
    async (mode) => {
      controller.state = idleState();
      nativeHelper.selectedText.mockResolvedValue(mode === 'command' ? '待改写的选区' : null);
      voiceRunController.arm(undefined, mode);
      const runId = voiceRunController.getState().runId!;
      voiceRunController.reportCapturing(runId);
      await voiceRunController.start();

      expect(voiceRunController.getState()).toMatchObject({ phase: 'sustained', mode });
      expect(SPEECH_FLOW_MAX_RUN_MS).toBe(540_000);
      expect(controller.captureDeadlineTimer).not.toBeNull();
      windowManager.send.mockClear();

      vi.advanceTimersByTime(SPEECH_FLOW_MAX_RUN_MS - 1);

      expect(windowManager.send).not.toHaveBeenCalledWith(
        'audio',
        'voice:stop-requested',
        expect.any(Object),
      );
      vi.advanceTimersByTime(1);

      expect(voiceRunController.getState().phase).toBe('refining');
      expect(controller.captureDeadlineTimer).toBeNull();
      expect(
        windowManager.send.mock.calls.filter(
          ([window, channel]) => window === 'audio' && channel === 'voice:stop-requested',
        ),
      ).toHaveLength(1);
      vi.advanceTimersByTime(1_000);

      expect(
        windowManager.send.mock.calls.filter(
          ([window, channel]) => window === 'audio' && channel === 'voice:stop-requested',
        ),
      ).toHaveLength(1);
    },
  );

  it('取消在途 run 会撤销 Main 硬停，不让旧计时器碰下一轮', async () => {
    controller.state = idleState();
    voiceRunController.arm();
    const runId = voiceRunController.getState().runId!;
    voiceRunController.reportCapturing(runId);
    await voiceRunController.start();

    expect(controller.captureDeadlineTimer).not.toBeNull();

    voiceRunController.cancel();

    expect(controller.captureDeadlineTimer).toBeNull();
    windowManager.send.mockClear();
    vi.advanceTimersByTime(SPEECH_FLOW_MAX_RUN_MS);

    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'voice:stop-requested',
      expect.any(Object),
    );
  });

  it('确认后的安全预检异常走 Main 失败收口并撤销硬停', async () => {
    controller.state = idleState();
    controller.session = null;
    nativeHelper.focusContext.mockRejectedValueOnce(new Error('focus helper unavailable'));

    voiceRunController.arm();
    await voiceRunController.start();

    expect(controller.captureDeadlineTimer).toBeNull();
    expect(voiceRunController.getState()).toMatchObject({
      phase: 'failed',
      failureKind: 'internal_error',
    });
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
  });

  it('票据仍在初始化时松手也立即停麦、收起胶囊并进入整理', () => {
    controller.state = activeState({ phase: 'preparing', confirmed: true });

    voiceRunController.stop();

    expect(voiceRunController.getState().phase).toBe('refining');
    expect(controller.pendingStop).toBe(true);
    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'voice:stop-requested',
      expect.any(Object),
    );
  });

  it('确认后即使焦点检查仍未完成，松手仍是一次停止：暂时无文字也照常进整理', async () => {
    controller.state = idleState();
    controller.session = null;
    let finishFocusCheck!: (value: typeof startFocusRaw) => void;
    nativeHelper.focusContext.mockReturnValueOnce(
      new Promise((resolve) => {
        finishFocusCheck = resolve;
      }),
    );

    voiceRunController.arm();
    const starting = voiceRunController.start();

    expect(voiceRunController.getState()).toMatchObject({ phase: 'preparing', confirmed: true });

    voiceRunController.stop();

    expect(voiceRunController.getState().phase).toBe('refining');
    expect(controller.pendingStop).toBe(true);

    finishFocusCheck(startFocusRaw);
    await starting;

    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'voice:prepare-requested',
      expect.anything(),
    );
    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'voice:stop-requested',
      expect.any(Object),
    );
    expect(voiceRunController.getState().phase).toBe('refining');
  });

  it('只有确认并完成本地准备后才声明网络任务，候选手势不触发', async () => {
    controller.state = idleState();
    controller.session = null;

    voiceRunController.arm();

    expect(desktopNotifications.noteNetworkDemand).not.toHaveBeenCalledWith(true);

    await voiceRunController.start();

    expect(desktopNotifications.noteNetworkDemand).toHaveBeenCalledWith(true);
  });

  /*
   * Workstation termination (delivery workstation exit). The final stage is the most error-prone part: the windows have already
   * The retractable device and capsule have also returned to standby. There is no indication on the screen that the run is still ongoing. So, "even though Esc was pressed, it didn't actually stop the process."
   * No visible symptoms will occur. These items distinguish between "actually stopped" and "users aware of the stoppage".
   */
  it('整理中的中止同样即刻结算：不等在途那一轮', () => {
    // The currently in-transit round cannot be withdrawn, but it cannot be delayed either—if it is delayed, it will wait for the desired delay to be eliminated.
    controller.state = activeState({ phase: 'refining' });
    voiceRunController.reportRecovery(recovery());

    expect(voiceRunController.abortActiveTasks()).toBe(true);

    expect(voiceRunController.getState()).toMatchObject(idleState());
    expect(controller.suppressedRunId).toBe('run-current');
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
  });

  it('录音中中止即刻结算：停麦、当刻回待命，绝不进整理', () => {
    controller.state = activeState();
    voiceRunController.reportRecovery(recovery());

    expect(voiceRunController.abortActiveTasks()).toBe(true);

    // No new upstream work is initiated, so there is no need for waiting for any cleanup; the capsule exits its working state at this moment.
    expect(voiceRunController.getState()).toMatchObject(idleState());
    expect(controller.suppressedRunId).toBe('run-current');
    // "stop-requested" will empty the rendering layer and add a "stop" marker, which is exactly the end wheel entrance that needs to be canceled.
    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'voice:stop-requested',
      expect.any(Object),
    );
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
    // Only decide whether to send or not, never decide whether to keep or not: The finalized text is marked as closed and archived with a receipt for deletion.
    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'closed', text: '已经形成的文字。' }),
    );
    expect(desktopNotifications.showRunKeptInHistory).toHaveBeenCalledWith('wire-run-current');
  });

  it('整理期按绑定键当场拒绝并回执，长短两种重量都算', () => {
    /*
     * There is a run that determines the window as awaiting-stop during execution, resulting in a stop instead of a tap.
     * So the sorting branch in tap() doesn't get to the end. The reply must be given by the stop() path.
     * Otherwise, if the user presses the button again during the straight writing and organizing period, there will be no response on the screen.
     */
    controller.state = activeState({ phase: 'refining' });

    voiceRunController.stop();

    expect(desktopNotifications.showFinishing).toHaveBeenCalledOnce();
    expect(voiceRunController.getState()).toMatchObject({ phase: 'refining' });
  });

  it('慢速 ⌘Z 不得掐掉点按 run：否决只销毁本次按压的候选', () => {
    /*
     * Users can press ⌘Z while working in the workspace at a slow speed: The engine sends the discard for this press.
     * However, that run starts from the last click, not from this press.
     */
    controller.state = activeState({ phase: 'sustained' });

    voiceRunController.discard();

    expect(voiceRunController.getState()).toMatchObject({ phase: 'sustained' });
    expect(controller.suppressedRunId).toBeNull();
  });

  it('预录期被污染只销毁预录', () => {
    controller.state = activeState({ phase: 'preparing', confirmed: false });

    voiceRunController.discard();

    expect(voiceRunController.getState()).toMatchObject({ phase: 'idle', runId: null });
  });

  it('点按 run 录音中按住绑定键：不重开录音、不提示，释放即停', () => {
    // The engine sends arm/hint/holdRelease as usual; the first two are blocked by phase guards, so only the release is effective.
    controller.state = activeState({ phase: 'sustained' });
    const runId = voiceRunController.getState().runId;

    voiceRunController.arm();

    expect(voiceRunController.getState()).toMatchObject({ phase: 'sustained', runId });

    voiceRunController.holdHint();

    expect(desktopNotifications.showHoldHint).not.toHaveBeenCalled();

    voiceRunController.holdRelease();

    expect(voiceRunController.getState()).toMatchObject({ phase: 'refining' });
  });

  it('录音中的点按就是停止', () => {
    controller.state = activeState({ phase: 'sustained' });

    voiceRunController.tap();

    expect(voiceRunController.getState()).toMatchObject({ phase: 'refining' });
  });

  it('候选期的点按就地确认为 run，不销毁重录', () => {
    controller.state = activeState({ phase: 'preparing', confirmed: false });

    voiceRunController.tap();

    // T_confirm: Synchronous activation; pre-recorded buffer does not loop through cancel/prepare.
    expect(voiceRunController.getState()).toMatchObject({ phase: 'preparing', confirmed: true });
    expect(windowManager.send).not.toHaveBeenCalledWith('audio', 'voice:cancel-requested');
  });

  it('没有任何在途任务时中止不打扰用户', () => {
    controller.state = idleState();

    voiceRunController.abortActiveTasks();

    expect(voiceRunController.getState()).toMatchObject({ phase: 'idle', runId: null });
    expectNoNotice();
  });

  it('全局 Esc 在整理期只中止交付', async () => {
    controller.state = activeState({ phase: 'refining' });

    expect(voiceRunController.handleGlobalEscape()).toBe(true);

    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        eventId: 'run-current',
        name: 'run_cancelled',
        mode: 'dictation',
      }),
    );

    expect(controller.suppressedRunId).toBe('run-current');
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
  });

  it('被中止的直写按 closed 落历史并绝不注入目标；迟到终态一律丢弃', async () => {
    // abort: The abort event itself may have already changed the target. Making a mistake there is worse than missing a piece of code.
    controller.state = activeState({ phase: 'refining' });
    voiceRunController.reportRecovery(recovery({ runText: '说了半天。' }));
    voiceRunController.abortActiveTasks();

    // The settlement has been completed in the previous line; this final state only appears after the settlement is completed, and must be discarded.
    voiceRunController.reportResult({
      serverRunId: 'wire-run-current',
      runId: 'run-current',
      transcript: '说了半天',
      refinedText: '说了半天，还有后面这句。',
      durationMs: 8_000,
      detectedLanguage: 'zh',
      wordCount: 4,
    });
    await flushPromises();

    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 'closed', text: '说了半天。' }),
    );
    expect(desktopNotifications.showRunKeptInHistory).toHaveBeenCalledOnce();
    expect(desktopNotifications.showRunKeptInHistory).toHaveBeenCalledWith('wire-run-current');
    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        eventId: 'run-current',
        name: 'run_cancelled',
        mode: 'dictation',
      }),
    );
    expect(voiceRunController.getState().phase).toBe('idle');
  });

  it.each(['preparing', 'sustained'] as const)(
    '[pressay-rf-2026-11-02] %s 快速按停且暂时无文字，仍封口并等待完整 ASR',
    async (phase) => {
      controller.state = activeState({ phase });
      controller.startedAt = performance.now() - 250;

      voiceRunController.stop();
      await flushPromises();

      expect(voiceRunController.getState()).toMatchObject({
        phase: 'refining',
        runId: 'run-current',
      });
      expect(windowManager.send).toHaveBeenCalledWith(
        'audio',
        'voice:stop-requested',
        expect.any(Object),
      );
      expect(windowManager.send).not.toHaveBeenCalledWith('audio', 'voice:cancel-requested');
      expect(recordingStore.interrupt).not.toHaveBeenCalled();
      expect(recordingStore.markNoSpeech).not.toHaveBeenCalled();
      expect(apiClient.recordClientEvent).not.toHaveBeenCalled();
      expect(controller.pendingStop).toBe(phase === 'preparing');

      // Transcriptions that arrive after the stop are still part of this task and cannot be discarded as an old run.
      voiceRunController.reportTranscript('run-current', '你好');
      voiceRunController.reportAsrFinished('run-current');

      expect(voiceRunController.getState().phase).toBe('refining');
      voiceRunController.reportResult({
        runId: 'run-current',
        serverRunId: 'wire-run-current',
        transcript: '你好',
        refinedText: '你好。',
        durationMs: 250,
        detectedLanguage: 'zh',
        wordCount: 2,
      });
      await flushPromises();
      await flushPromises();

      expect(nativeHelper.insertText).toHaveBeenCalledOnce();
      expect(historyStore.append).toHaveBeenCalledWith(
        expect.objectContaining({ text: '你好。', status: 'inserted' }),
      );
      expect(recordingStore.markNoSpeech).not.toHaveBeenCalled();
    },
  );

  it('[pressay-rf-2026-11-02] 完整 ASR 确认无文字后才静默结算', async () => {
    voiceRunController.stop();
    await flushPromises();

    expect(voiceRunController.getState().phase).toBe('refining');
    expect(recordingStore.markNoSpeech).not.toHaveBeenCalled();
    expect(apiClient.recordClientEvent).not.toHaveBeenCalled();

    voiceRunController.reportAsrFinished('run-current');

    expect(voiceRunController.getState().phase).toBe('refining');
    voiceRunController.fail({
      message: 'No speech detected',
      kind: 'no_speech_detected',
      retryable: false,
    });
    await flushPromises();

    expect(voiceRunController.getState()).toMatchObject(idleState());
    expect(recordingStore.markNoSpeech).toHaveBeenCalledWith('run-current');
    expect(recordingStore.discardTransient).toHaveBeenCalledWith('run-current');
    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        eventId: 'run-current',
        name: 'run_empty',
        mode: 'dictation',
      }),
    );
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
  });

  it('[pressay-rf-2026-11-02] 快速按停后无文字且 ASR 故障，明确失败而不判空', () => {
    voiceRunController.stop();
    voiceRunController.fail({ message: 'ASR timeout', kind: 'upstream_unavailable' });

    expect(voiceRunController.getState().phase).toBe('failed');
    expect(recordingStore.markNoSpeech).not.toHaveBeenCalled();
    expect(desktopNotifications.showRunFailed).toHaveBeenCalled();
  });

  it('稳定原文快照早于服务端回显时保全原话，按停继续等待完整结果', () => {
    voiceRunController.reportRecovery(
      recovery({ rawText: '轻声说的一句', runText: '轻声说的一句' }),
    );
    voiceRunController.stop();

    expect(voiceRunController.getState().phase).toBe('refining');
    expect(controller.recoverySnapshot?.rawText).toBe('轻声说的一句');
    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'voice:stop-requested',
      expect.any(Object),
    );
    expect(historyStore.append).not.toHaveBeenCalled();
  });

  it('旧 run 的恢复快照不能覆盖当前录音，暂时无文字仍正常停止', () => {
    voiceRunController.reportRecovery(recovery({ runId: 'run-old' }));
    voiceRunController.stop();

    expect(controller.recoverySnapshot).toBeNull();
    expect(voiceRunController.getState().phase).toBe('refining');
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
  });

  it.each(['preparing', 'failed'] as const)('%s 状态的无效恢复快照不覆盖当前原文', (phase) => {
    controller.state = activeState({ phase, confirmed: phase !== 'preparing' });
    voiceRunController.reportRecovery(recovery());

    expect(controller.recoverySnapshot).toBeNull();
  });

  it('显式中止时是空转录就静默回待命：不写历史、不报错、不弹通知', async () => {
    // Slow combination keys and accidental presses are almost entirely located here, with no user perception.
    controller.state = activeState({ phase: 'refining' });
    voiceRunController.abortActiveTasks();

    voiceRunController.reportResult({
      serverRunId: 'wire-run-current',
      runId: 'run-current',
      transcript: '',
      refinedText: '',
      durationMs: 300,
      detectedLanguage: null,
      wordCount: 0,
    });
    await flushPromises();

    expect(historyStore.append).not.toHaveBeenCalled();
    expect(desktopNotifications.showRunKeptInHistory).not.toHaveBeenCalled();
    expect(voiceRunController.getState().phase).toBe('idle');
  });

  it('中止标记只属于那一条 run：新 run 照常上屏', async () => {
    controller.state = activeState({ phase: 'refining' });
    voiceRunController.abortActiveTasks();

    expect(controller.suppressedRunId).toBe('run-current');

    // After the previous run finishes and returns to idle state, the next pre-recording must be clean.
    controller.state = idleState();
    voiceRunController.arm();

    expect(controller.suppressedRunId).toBeNull();
  });

  it('从界面开始录音后，按键停止时间限制尾音但单次按压时长不替代整段时长', async () => {
    // The run starts when clicked and stops with another click; consider changing the duration from 8 seconds to 300ms.
    // And this value will be continuously recorded in usage_records.asr_duration_ms.
    controller.state = activeState();
    controller.startedAt = performance.now() - 8_000;
    controller.gestureTiming = null;

    const native = { clockId: 'boot-1', atTicks: 5_200 };
    nativeHelper.captureClock.mockResolvedValueOnce(native);
    await expect(voiceRunController.captureClock('run-current')).resolves.toMatchObject({ native });
    voiceRunController.stop({ pressAtTicks: 5_000, eventAtTicks: 5_300, clockId: 'boot-1' });
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:stop-requested', {
      runId: 'run-current',
      stopAtTicks: 5_300,
      clockId: 'boot-1',
    });

    expect(controller.authorizedDurationMs).toBeGreaterThan(7_000);
  });

  it('原生采样时钟查询期间若发生停录，迟到回执不得继续授权', async () => {
    controller.state = activeState();
    controller.gestureTiming = { pressAtTicks: 100, eventAtTicks: 150, clockId: 'boot' };
    nativeHelper.captureClock.mockResolvedValueOnce({ atTicks: 700, clockId: 'boot' });
    const pending = voiceRunController.captureClock('run-current');
    voiceRunController.stop({ pressAtTicks: 300, eventAtTicks: 480, clockId: 'boot' });
    await expect(pending).resolves.toMatchObject({ capturing: false });
    await expect(voiceRunController.captureClock('other')).resolves.toBeNull();
    expect(nativeHelper.captureClock).toHaveBeenCalledOnce();
  });

  it('同一次按压的 timing 仍然作为授权区间使用', () => {
    controller.state = activeState();
    controller.startedAt = performance.now() - 8_000;
    controller.gestureTiming = { pressAtTicks: 5_000, eventAtTicks: 5_000, clockId: 'boot-1' };

    voiceRunController.stop({ pressAtTicks: 5_000, eventAtTicks: 6_200, clockId: 'boot-1' });

    expect(controller.authorizedDurationMs).toBe(1_200);
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:stop-requested', {
      runId: 'run-current',
      stopAtTicks: 6_200,
      clockId: 'boot-1',
    });
  });

  it('全局 Esc 在空闲时不消费按键，也不打扰用户', () => {
    controller.state = idleState();

    expect(voiceRunController.handleGlobalEscape()).toBe(false);

    expectNoNotice();

    expect(windowManager.send).not.toHaveBeenCalledWith('audio', 'voice:cancel-requested');
  });

  it('刚开始预录就按 Esc：立即取消，不等预检返回，迟到结果不能重启', async () => {
    controller.state = idleState();
    controller.session = null;
    let completeFocus!: (value: typeof startFocusRaw) => void;
    nativeHelper.focusContext.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeFocus = resolve;
        }),
    );
    voiceRunController.arm();
    const runId = voiceRunController.getState().runId!;

    expect(voiceRunController.getState()).toMatchObject({ phase: 'preparing', confirmed: false });

    expect(voiceRunController.handleGlobalEscape()).toBe(true);
    expect(voiceRunController.getState()).toMatchObject(idleState());
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
    completeFocus(startFocusRaw);
    await flushPromises();
    voiceRunController.reportFailure(runId, '迟到的启动失败', true);

    expect(voiceRunController.getState()).toMatchObject(idleState());
    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
    expectNoNotice();
  });

  it.each(['preparing', 'sustained', 'refining'] as const)(
    '全局 Esc 在 %s 阶段立即中止，胶囊回空闲且不写入',
    (phase) => {
      controller.state = activeState({ phase, confirmed: true });

      expect(voiceRunController.handleGlobalEscape()).toBe(true);
      expect(voiceRunController.getState()).toMatchObject(idleState());
      expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
      expect(nativeHelper.insertText).not.toHaveBeenCalled();
      expectNoNotice();
    },
  );

  it('Esc 取消有文字的口述时只给历史去向回执，不再显示取消通知', () => {
    voiceRunController.reportRecovery(recovery());

    expect(voiceRunController.handleGlobalEscape()).toBe(true);
    expect(desktopNotifications.showRunKeptInHistory).toHaveBeenCalledExactlyOnceWith(
      'wire-run-current',
    );
    expect(windowManager.broadcast).toHaveBeenCalledWith(
      'voice:announce',
      'alert.kept_in_history_title',
    );
    voiceRunController.handleGlobalEscape();

    expect(desktopNotifications.showRunKeptInHistory).toHaveBeenCalledOnce();
  });

  it('编码失败以独立原因上报一次，后续关闭不覆盖原因', async () => {
    voiceRunController.reportFailure(
      'run-current',
      'audio encoding failed',
      false,
      'audio_encoding_failed',
    );
    voiceRunController.reportFailure('run-current', 'connection closed', true, 'connection_failed');
    await flushPromises();
    const failed = apiClient.recordClientEvent.mock.calls.filter(
      ([, event]) => event.name === 'run_failed',
    );

    expect(failed).toHaveLength(1);
    expect(failed[0]![1]).toMatchObject({
      eventId: 'run-current',
      reason: 'audio_encoding_failed',
    });
  });

  it('忽略旧 run 的迟到失败，不污染当前录音', () => {
    voiceRunController.reportRecovery(recovery({ runId: 'run-old', runText: '旧进程文字' }));
    voiceRunController.reportFailure('run-old', '旧连接断开', true);

    expect(voiceRunController.getState()).toEqual(activeState());
    expect(controller.recoverySnapshot).toBeNull();
    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
  });

  it.each([
    ['microphone_denied', 'alert.microphone_title'],
    ['microphone_missing', 'alert.microphone_missing_title'],
    ['capture_failed', 'alert.capture_failed_title'],
  ] as const)('%s 使用真实麦克风原因标题，不再误报网络故障', (kind, titleKey) => {
    voiceRunController.reportFailure('run-current', 'capture did not start', false, kind);

    expect(desktopNotifications.showRunFailed).toHaveBeenCalledExactlyOnceWith(
      titleKey,
      false,
      'run-current',
    );
    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalledWith(
      'error.network',
      expect.anything(),
    );
  });

  it.each([
    { scenario: 'ASR 尚未报告完成', complete: false },
    { scenario: 'ASR 已报告完成', complete: true },
  ])(
    '[pressay-rf-2026-10-23-6] $scenario时发生中途失败，保留文字并记录该识别状态',
    async ({ complete }) => {
      controller.state = activeState({ phase: 'refining' });
      if (complete) voiceRunController.reportAsrFinished('run-current');
      voiceRunController.reportRecovery(recovery());

      voiceRunController.reportFailure(
        'run-current',
        'connection lost after partial text',
        true,
        'upstream_unavailable',
      );
      await flushPromises();

      expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
        'access-token',
        expect.objectContaining({
          eventId: 'run-current',
          name: 'run_failed',
          mode: 'dictation',
          reason: 'service_unavailable',
        }),
      );

      expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          id: 'wire-run-current',
          status: 'closed',
          asrComplete: complete,
          text: '已经形成的文字。',
        }),
      );
      expect(desktopNotifications.showRunKeptInHistory).toHaveBeenCalledExactlyOnceWith(
        'wire-run-current',
      );
      expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
    },
  );

  it('采音 renderer 崩溃也使用主进程最近快照，不能依赖已退出 renderer 的失败回调', () => {
    controller.state = activeState({ phase: 'sustained' });
    voiceRunController.reportRecovery(recovery({ runText: '崩溃前已经出现的文字' }));

    expect(voiceRunController.reportRendererFailure()).toBe(true);

    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'closed',
        text: '崩溃前已经出现的文字',
      }),
    );
    expect(desktopNotifications.showRunKeptInHistory).toHaveBeenCalledExactlyOnceWith(
      'wire-run-current',
    );
  });

  it('终稿已到本机、交付进行中时采音 renderer 崩溃：交付照常完成，不判失败也不丢文字', async () => {
    // abort: The oral final draft has arrived at this machine, but it is still in the process of delivery. Do not return to the old snapshot or discard the finalized text.
    // The completion sound has already been played. If the judgment fails at this point, the delivery will be deemed canceled and silently discarded—there is no trace in the target, clipboard, or history.
    controller.state = activeState({ phase: 'refining' });
    let completeFocus!: (value: typeof startFocusRaw) => void;
    nativeHelper.focusContext.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeFocus = resolve;
        }),
    );
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '明天下午三点开会',
      refinedText: '明天下午三点开会。',
      durationMs: 3_000,
      detectedLanguage: 'zh',
      wordCount: 8,
    });

    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      'refinement-complete',
    );

    voiceRunController.reportRendererFailure();
    completeFocus(startFocusRaw);
    await flushPromises();
    await flushPromises();

    expect(nativeHelper.insertText).toHaveBeenCalledExactlyOnceWith('明天下午三点开会。', {
      ...(process.platform === 'darwin'
        ? { expectedAppPid: 42_424_242, expectedTargetId: 'target-start' }
        : {}),
      captureObservationTarget: true,
    });
    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 'inserted', text: '明天下午三点开会。' }),
    );
    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      'attention-required',
    );
    expect(apiClient.recordClientEvent).not.toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({ name: 'run_failed' }),
    );
    expect(voiceRunController.getState().phase).toBe('succeeded');
  });

  it('renderer 崩溃但本机尚无文字时不捏造历史，只给普通失败回执', () => {
    controller.state = activeState({ phase: 'sustained' });
    voiceRunController.reportRecovery(recovery({ rawText: '', runText: '' }));

    expect(voiceRunController.reportRendererFailure()).toBe(true);

    expect(historyStore.append).not.toHaveBeenCalled();
    expect(desktopNotifications.showRunKeptInHistory).not.toHaveBeenCalled();
    expect(desktopNotifications.showRunFailed).toHaveBeenCalledExactlyOnceWith(
      'error.unavailable',
      true,
      'run-current',
    );
  });

  it('原话交付尚在目标检查时，迟到终稿只被忽略，不打断首份结果或新增历史', async () => {
    controller.state = activeState({ phase: 'refining' });
    let completeFocus!: (value: typeof startFocusRaw) => void;
    nativeHelper.focusContext.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeFocus = resolve;
        }),
    );
    const result = {
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '已经保住的原话',
      refinedText: '已经保住的原话',
      durationMs: 3_000,
      detectedLanguage: 'zh',
      wordCount: 8,
      quality: 'raw_recovery' as const,
    };
    voiceRunController.reportResult(result);
    voiceRunController.reportResult({
      ...result,
      quality: 'formatted',
      refinedText: '迟到的整理结果。',
    });
    await flushPromises();

    expect(voiceRunController.getState().phase).toBe('refining');
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(desktopNotifications.showRawDelivered).not.toHaveBeenCalled();
    completeFocus(startFocusRaw);
    await flushPromises();
    await flushPromises();

    expect(nativeHelper.insertText).toHaveBeenCalledExactlyOnceWith('已经保住的原话', {
      ...(process.platform === 'darwin'
        ? { expectedAppPid: 42_424_242, expectedTargetId: 'target-start' }
        : {}),
      captureObservationTarget: true,
    });
    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: 'inserted',
        text: '已经保住的原话',
      }),
    );
    expect(desktopNotifications.showRawDelivered).toHaveBeenCalledOnce();
    expect(voiceRunController.getState().phase).toBe('succeeded');
    expect(logger.event).toHaveBeenCalledWith(
      'warn',
      expect.objectContaining({
        eventName: 'voice.run.result_ignored',
        operationId: 'run-current',
        decisionReason: 'result-already-claimed',
      }),
    );
  });

  it('指令模式拒绝原话恢复，不执行可能残缺的指令或把指令写入历史', () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '原来的句子';
    voiceRunController.reportRecovery(recovery({ rawText: '翻译成英文', runText: '翻译成英文' }));
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '翻译成英文',
      refinedText: '翻译成英文',
      durationMs: 3_000,
      detectedLanguage: 'zh',
      wordCount: 6,
      quality: 'raw_recovery',
    });

    expect(apiClient.command).not.toHaveBeenCalled();
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(voiceRunController.getState()).toMatchObject({ phase: 'failed', mode: 'command' });
  });

  it('指令模型请求尚未完成时，重复终态不会启动第二轮改写', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '原来的句子';
    let completeCommand!: (value: Awaited<ReturnType<typeof apiClient.command>>) => void;
    apiClient.command.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeCommand = resolve;
        }),
    );
    const result = {
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '翻译成英文',
      refinedText: '翻译成英文',
      durationMs: 3_000,
      detectedLanguage: 'zh',
      wordCount: 6,
    };
    voiceRunController.reportResult(result);
    await flushPromises();
    voiceRunController.reportResult(result);
    await flushPromises();

    expect(apiClient.command).toHaveBeenCalledOnce();

    voiceRunController.handleGlobalEscape();
    completeCommand({
      ok: true,
      data: { requestId: 'late-command', text: '迟到改写', wordCount: 4, delivery: 'replace' },
    });
    await flushPromises();

    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
  });

  it.each(['cancel', 'network', 'system'] as const)('%s 没有文字也不能标记为无单词', (kind) => {
    controller.state = activeState({ phase: 'refining' });
    if (kind === 'cancel') voiceRunController.abortActiveTasks();
    else if (kind === 'system') voiceRunController.cancel();
    else
      voiceRunController.reportFailure(
        'run-current',
        'Network unavailable',
        true,
        'connection_failed',
      );

    expect(recordingStore.markCancelled).toHaveBeenCalledTimes(kind === 'cancel' ? 1 : 0);
    expect(recordingStore.interrupt).toHaveBeenCalledWith('run-current');
    expect(recordingStore.markNoSpeech).not.toHaveBeenCalled();
    expect(recordingStore.remove).not.toHaveBeenCalled();
  });

  it('没有听到内容保留无单词结论：回待命、零错误 UI、零提示音', () => {
    controller.state = activeState({ phase: 'refining' });
    controller.refineTimer = setTimeout(() => undefined, 1_000);
    voiceRunController.reportFailure(
      'run-current',
      'Nothing was heard',
      false,
      'no_speech_detected',
    );

    expect(voiceRunController.getState()).toMatchObject(idleState());
    expect(controller.refineTimer).toBeNull();
    // Explicitly stopped without speaking, remaining silent.
    expect(recordingStore.interrupt).toHaveBeenCalledWith('run-current');
    expect(recordingStore.markNoSpeech).toHaveBeenCalledWith('run-current');
    expect(recordingStore.remove).not.toHaveBeenCalled();
    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      expect.anything(),
    );
  });

  it('空终稿且本机也无文字时静默归零，不进入交付事务', () => {
    controller.state = activeState({ phase: 'refining' });
    controller.captureDeadlineTimer = setTimeout(() => undefined, 1_000);
    controller.refineTimer = setTimeout(() => undefined, 1_000);

    voiceRunController.reportResult({
      serverRunId: 'wire-run-current',
      runId: 'run-current',
      transcript: ' \n ',
      refinedText: '\t',
      durationMs: 500,
      detectedLanguage: null,
      wordCount: 0,
      purpose: 'dictation',
    });

    expect(voiceRunController.getState()).toMatchObject(idleState());
    expect(controller.captureDeadlineTimer).toBeNull();
    expect(controller.refineTimer).toBeNull();
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(authStore.syncUser).not.toHaveBeenCalled();
    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      expect.anything(),
    );
  });

  it('空终稿但 direct transcript 非空时封存历史，不把 raw 自动写进目标', () => {
    controller.state = activeState({ phase: 'refining' });

    voiceRunController.reportResult({
      serverRunId: 'wire-run-current',
      runId: 'run-current',
      transcript: '本机已经听到这段话',
      refinedText: '',
      durationMs: 900,
      detectedLanguage: 'zh',
      wordCount: 9,
      purpose: 'dictation',
    });

    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'closed',
        text: '本机已经听到这段话',
      }),
    );
    expect(desktopNotifications.showRunKeptInHistory).toHaveBeenCalledOnce();
    const attentionCalls = windowManager.send.mock.calls.filter(
      ([window, channel, sound]) =>
        window === 'audio' && channel === 'feedback:sound' && sound === 'attention-required',
    );

    expect(attentionCalls).toHaveLength(1);
    expect(desktopNotifications.showRunKeptInHistory.mock.invocationCallOrder[0]).toBeLessThan(
      windowManager.send.mock.invocationCallOrder.find(
        (_, index) => windowManager.send.mock.calls[index] === attentionCalls[0],
      )!,
    );
  });

  it('上游误报 no-speech 但本机已有文字时以可恢复事实为准，绝不静默丢字', () => {
    controller.state = activeState({ phase: 'refining' });
    voiceRunController.reportRecovery(recovery({ runText: '本机已经形成文字' }));

    voiceRunController.reportFailure(
      'run-current',
      'Nothing was heard',
      false,
      'no_speech_detected',
    );

    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'closed',
        text: '本机已经形成文字',
      }),
    );
    expect(desktopNotifications.showRunKeptInHistory).toHaveBeenCalledExactlyOnceWith(
      'wire-run-current',
    );
    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
  });

  it('中止后的迟到失败不产生任何可见痕迹：run 早已结算完毕', () => {
    controller.state = activeState({ phase: 'refining' });
    controller.refineTimer = setTimeout(() => undefined, 1_000);
    voiceRunController.reportRecovery(recovery({ runText: '中止前已经形成的文字' }));

    voiceRunController.abortActiveTasks();

    expect(voiceRunController.getState()).toMatchObject(idleState());
    expect(controller.refineTimer).toBeNull();
    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: 'closed',
        text: '中止前已经形成的文字',
      }),
    );
    expect(desktopNotifications.showRunKeptInHistory).toHaveBeenCalledExactlyOnceWith(
      'wire-run-current',
    );
    expect(voiceChannelWarmSlot.resumeAfterRun).toHaveBeenCalledOnce();

    // Failure to return after more than ten seconds upstream: The run has already disappeared from the screen, and there must be a fault alarm appearing out of nowhere.
    voiceRunController.reportFailure(
      'run-current',
      'upstream failed after abort',
      true,
      'upstream_unavailable',
    );

    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
    expect(historyStore.append).toHaveBeenCalledOnce();
    expect(voiceRunController.getState()).toMatchObject(idleState());
  });
});

describe('点按与终态', () => {
  it('正在整理或交付时拒绝点按，不排队', () => {
    controller.state = activeState({ phase: 'refining' });

    voiceRunController.tap();

    expect(desktopNotifications.showFinishing).toHaveBeenCalledOnce();
    expect(voiceRunController.getState()).toEqual(activeState({ phase: 'refining' }));
  });

  it.each([
    { inserted: true, saveHistory: true },
    { inserted: true, saveHistory: false },
    { inserted: false, saveHistory: true },
    { inserted: false, saveHistory: false },
  ])(
    '成功交付仍保留录音：$inserted / 保存历史：$saveHistory',
    async ({ inserted, saveHistory }) => {
      controller.state = activeState({ phase: 'refining' });
      nativeHelper.insertText.mockResolvedValueOnce(
        inserted
          ? { inserted: true, reason: null }
          : { inserted: false, reason: 'injection_failed' },
      );
      historyStore.append.mockReturnValueOnce(saveHistory);

      voiceRunController.reportResult({
        serverRunId: 'wire-run-current',
        runId: 'run-current',
        transcript: '测试',
        refinedText: '保留录音。',
        durationMs: 500,
        detectedLanguage: 'zh',
        wordCount: 4,
      });
      await flushPromises();

      expect(nativeHelper.insertText).toHaveBeenCalled();
      if (!inserted) expect(clipboard.writeText).toHaveBeenCalledWith('保留录音。');
      expect(recordingStore.discardTransient).toHaveBeenCalledWith('run-current');

      expect(historyStore.append).toHaveBeenCalledWith(
        expect.objectContaining({
          recordingId: 'run-current',
          status: inserted ? 'inserted' : 'copied',
        }),
      );
      expect(recordingStore.remove).not.toHaveBeenCalled();
    },
  );

  it('直写与剪贴板都失败时保留历史并提供重试复制', async () => {
    controller.state = activeState({ phase: 'refining' });
    nativeHelper.insertText.mockResolvedValueOnce({ inserted: false, reason: 'injection_failed' });
    clipboard.writeText.mockImplementationOnce(() => {
      throw new Error('clipboard unavailable');
    });

    voiceRunController.reportResult({
      serverRunId: 'wire-run-current',
      runId: 'run-current',
      transcript: '测试',
      refinedText: '仍可恢复。',
      durationMs: 500,
      detectedLanguage: 'zh',
      wordCount: 5,
    });
    await flushPromises();

    expect(recordingStore.discardTransient).toHaveBeenCalledWith('run-current');
    expect(desktopNotifications.showDeliveryBlocked).toHaveBeenCalledWith(
      '仍可恢复。',
      'wire-run-current',
    );
    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'wire-run-current',
        recordingId: 'run-current',
        status: 'failed',
        text: '仍可恢复。',
      }),
    );
    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        name: 'run_editable_history',
        mode: 'dictation',
      }),
    );
  });

  it('编辑区剪贴板与历史都未落地时保留失败事件', async () => {
    controller.state = activeState({ phase: 'refining' });
    nativeHelper.insertText.mockResolvedValueOnce({ inserted: false, reason: 'injection_failed' });
    clipboard.writeText.mockImplementationOnce(() => {
      throw new Error('clipboard unavailable');
    });
    historyStore.append.mockReturnValueOnce(false);

    voiceRunController.reportResult({
      serverRunId: 'wire-run-current',
      runId: 'run-current',
      transcript: '测试',
      refinedText: '仍可恢复。',
      durationMs: 500,
      detectedLanguage: 'zh',
      wordCount: 5,
    });
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        name: 'run_editable_failed',
        mode: 'dictation',
        reason: 'clipboard_write_failed',
      }),
    );
  });

  it('Windows 口述成稿时焦点已移到明确只读处：不粘贴，结果复制到剪贴板并通知', async () => {
    onPlatform('win32');
    controller.state = activeState({ phase: 'refining' });
    // When pressing on the input box, move the mouse to the read-only area before typing: Chromium will also copy the clipboard when pressing the paste button on a read-only text area, and the paste operation will be considered as a write operation.
    nativeHelper.focusContext.mockResolvedValueOnce({ ...startFocusRaw, editable: false });

    voiceRunController.reportResult({
      serverRunId: 'wire-run-current',
      runId: 'run-current',
      transcript: '测试',
      refinedText: '结果。',
      durationMs: 500,
      detectedLanguage: 'zh',
      wordCount: 3,
    });
    await flushPromises();

    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).toHaveBeenCalledWith('结果。');
    expect(desktopNotifications.showDeliveryCopied).toHaveBeenCalledWith(
      '结果。',
      'wire-run-current',
    );
    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        name: 'run_non_editable_clipboard',
        mode: 'dictation',
      }),
    );
  });

  it('macOS 口述的 editable=false 含判不出：照常粘贴，注入失败才以非编辑区结果复制', async () => {
    onPlatform('darwin');
    controller.state = activeState({ phase: 'refining' });
    nativeHelper.focusContext.mockResolvedValueOnce({ ...startFocusRaw, editable: false });
    nativeHelper.insertText.mockResolvedValueOnce({ inserted: false, reason: 'injection_failed' });

    voiceRunController.reportResult({
      serverRunId: 'wire-run-current',
      runId: 'run-current',
      transcript: '测试',
      refinedText: '结果。',
      durationMs: 500,
      detectedLanguage: 'zh',
      wordCount: 3,
    });
    await flushPromises();

    expect(nativeHelper.insertText).toHaveBeenCalledWith('结果。', {
      ...(process.platform === 'darwin' ? { expectedAppPid: 42_424_242 } : {}),
      captureObservationTarget: true,
    });
    expect(clipboard.writeText).toHaveBeenCalledWith('结果。');
    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        name: 'run_non_editable_clipboard',
        mode: 'dictation',
      }),
    );
  });

  it('编辑区注入失败但剪贴板成功时上报编辑区降级', async () => {
    controller.state = activeState({ phase: 'refining' });
    nativeHelper.insertText.mockResolvedValueOnce({ inserted: false, reason: 'injection_failed' });

    voiceRunController.reportResult({
      serverRunId: 'wire-run-current',
      runId: 'run-current',
      transcript: '测试',
      refinedText: '结果。',
      durationMs: 500,
      detectedLanguage: 'zh',
      wordCount: 3,
    });
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        name: 'run_editable_clipboard',
        mode: 'dictation',
      }),
    );
  });

  it('待命时的点按确认为 run，目标在 T_press 冻结', async () => {
    controller.state = idleState();
    controller.session = null;

    voiceRunController.arm();
    await flushPromises();
    voiceRunController.tap();
    await flushPromises();

    expect(voiceRunController.getState()).toMatchObject({
      phase: 'preparing',
      confirmed: true,
    });
    expect(currentSession()?.target).toMatchObject({ appBundleId: 'com.example.start' });

    voiceRunController.reportCapturing(voiceRunController.getState().runId!);
    await flushPromises();

    expect(voiceRunController.getState().phase).toBe('sustained');
  });
});

/**
 * Owner level depth (storage final inspection): The auth clearance should have been invalidated for ongoing work.
 * Crossing the outdated asynchronous tail of clearing operations, there is still one level of guard before it falls into history/dictionary. Re-login with the same account is also considered a change.
 */
describe('owner 代次纵深', () => {
  it('会话暂存后代次一变（同账户重登），终态不再落历史与词典', async () => {
    controller.ownerGuard = { ownerId: 'owner-test', valid: () => false };

    await deliver('陈旧尾巴');

    expect(nativeHelper.insertText).toHaveBeenCalledWith('陈旧尾巴', {
      ...(process.platform === 'darwin'
        ? { expectedAppPid: 42_424_242, expectedTargetId: 'target-start' }
        : {}),
      captureObservationTarget: true,
    });
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(dictionaryStore.noteTaskUsage).not.toHaveBeenCalled();
  });

  it('代次未变时同一终态照常落历史', async () => {
    await deliver('当前会话');

    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'inserted', text: '当前会话' }),
    );
  });

  it('auth 清场硬回待命，不产生历史或回执', () => {
    controller.state = activeState({ phase: 'refining' });
    voiceRunController.reportRecovery(recovery({ runText: '上一账户的话' }));

    voiceRunController.voidActiveWorkForAuthChange();

    expect(voiceRunController.getState()).toMatchObject({ phase: 'idle', runId: null });
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(desktopNotifications.showRunKeptInHistory).not.toHaveBeenCalled();
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
  });
});

describe('开始活动入口', () => {
  it.each([null, 'selected text'])(
    '正式 run 的开始即记录，停止不重复记录（选区 %s）',
    async (selection) => {
      nativeHelper.selectedText.mockResolvedValue(selection);
      controller.state = { ...activeState(), phase: 'idle', runId: null };
      voiceRunController.arm();
      await voiceRunController.start();

      expect(recordAppActivity).toHaveBeenCalledExactlyOnceWith('formal_run');
      voiceRunController.tap();

      expect(recordAppActivity).toHaveBeenCalledTimes(1);
    },
  );
  it('候选误触不记录活动', () => {
    controller.state = { ...activeState(), phase: 'idle', runId: null };
    voiceRunController.arm();
    voiceRunController.discard();

    expect(recordAppActivity).not.toHaveBeenCalled();
  });
});

describe('候选失败统计与主动取消边界', () => {
  it('组合键否决只计一次失败且不允许音频提交', async () => {
    controller.state = idleState();
    vi.setSystemTime(new Date('2026-10-22T00:03:04.567+08:00'));
    voiceRunController.arm();
    vi.setSystemTime(new Date('2026-10-23T00:00:00Z'));
    voiceRunController.discard();
    voiceRunController.discard();
    await flushPromises();
    const failures = apiClient.recordClientEvent.mock.calls.filter(
      ([, event]) => event.name === 'run_failed',
    );

    expect(failures).toHaveLength(1);
    expect(failures[0]?.[1]).toMatchObject({
      mode: 'dictation',
      reason: 'gesture_rejected',
      stopKeyToDeliveryMs: null,
      startKeyPressedAt: '2026-10-21T16:03:04.567Z',
    });
    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
  });
  it('安全输入预检拒绝计失败，仍不上传音频或写历史', async () => {
    controller.state = idleState();
    nativeHelper.focusContext.mockResolvedValueOnce({ ...startFocusRaw, secure: true });
    voiceRunController.arm();
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        name: 'run_failed',
        reason: 'input_blocked',
        mode: 'dictation',
        startKeyPressedAt: expect.stringMatching(/Z$/u),
      }),
    );
    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
    expect(historyStore.append).not.toHaveBeenCalled();
  });
  it('候选期间主动 Esc 不计失败', async () => {
    controller.state = idleState();
    voiceRunController.arm();
    voiceRunController.handleGlobalEscape();
    await flushPromises();

    expect(
      apiClient.recordClientEvent.mock.calls.filter(([, event]) => event.name === 'run_failed'),
    ).toEqual([]);
  });
});

it('候选超时立即停止预录；票据迟到也不能复活任务或建连', async () => {
  controller.state = idleState();
  let resolve!: (value: Awaited<ReturnType<typeof apiClient.createVoiceRun>>) => void;
  const response = await apiClient.createVoiceRun();
  apiClient.createVoiceRun.mockClear();
  apiClient.createVoiceRun.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  voiceRunController.arm();

  expect(windowManager.send).toHaveBeenCalledWith(
    'audio',
    'voice:prepare-requested',
    expect.anything(),
  );
  voiceRunController.holdHint();

  expect(voiceRunController.getState().phase).toBe('idle');
  expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
  resolve(response);
  await flushPromises();

  expect(
    windowManager.send.mock.calls.filter(([, name]) => name === 'voice:start-requested'),
  ).toEqual([]);
  expect(historyStore.append).not.toHaveBeenCalled();
});

it('安全预检未返回时已经取票建连，但确认上传必须等预检通过并保留最终模式', async () => {
  controller.state = idleState();
  let resolve!: (value: typeof startFocusRaw) => void;
  nativeHelper.focusContext.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  voiceRunController.arm();
  await flushPromises();

  expect(windowManager.send).toHaveBeenCalledWith(
    'audio',
    'voice:start-requested',
    expect.objectContaining({ preparing: true }),
  );
  voiceRunController.tap(undefined, 'command');
  await flushPromises();

  expect(
    windowManager.send.mock.calls.filter(
      ([, name, value]) =>
        name === 'voice:start-requested' && !(value as { preparing?: boolean }).preparing,
    ),
  ).toEqual([]);
  resolve(startFocusRaw);
  await flushPromises();

  expect(windowManager.send).toHaveBeenCalledWith(
    'audio',
    'voice:start-requested',
    expect.objectContaining({
      preparing: false,
      config: expect.objectContaining({ mode: 'command' }),
    }),
  );
  expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
});

it('确认前收到旧终稿，取消后再收到同一终稿，均不交付且临时录音只释放一次', () => {
  controller.state = activeState({ phase: 'preparing', confirmed: false });
  const result = {
    runId: 'run-current',
    serverRunId: 'wire-run-current',
    transcript: 'test',
    refinedText: 'test',
    durationMs: 1000,
    detectedLanguage: 'en',
    wordCount: 1,
  };
  voiceRunController.reportResult(result);
  voiceRunController.cancel();
  voiceRunController.reportResult(result);
  voiceRunController.cancel();
  expect(nativeHelper.focusContext).not.toHaveBeenCalled();
  expect(historyStore.append).not.toHaveBeenCalled();
  expect(recordingStore.discardTransient).toHaveBeenCalledExactlyOnceWith('run-current');
});
