import { readContext } from '../../support/context-keys.js';
import { performance } from 'node:perf_hooks';
import { describe, expect, it, vi } from 'vitest';
import { type DictationContext } from '@pressay/contracts';

import {
  activeState,
  apiClient,
  clipboard,
  controller,
  deliver,
  desktopNotifications,
  dictionaryObservation,
  expectNoNotice,
  flushPromises,
  historyStore,
  idleState,
  logger,
  nativeHelper,
  recovery,
  saveTranslationPreferences,
  setInterfaceLocale,
  settings,
  startFocusRaw,
  voiceRunController,
  windowManager,
  setupVoiceRunControllerTest,
} from './voice-run-controller.fixture.js';

setupVoiceRunControllerTest();

/**
 * Command Mode:
 * Click to rewrite when there is a non-empty selection, the spoken words are commands, the selection is material, and the result replaces the selection.
 */
describe('指令模式', () => {
  function editResult(transcript: string): void {
    voiceRunController.reportResult({
      serverRunId: 'wire-run-current',
      runId: 'run-current',
      transcript,
      refinedText: transcript,
      durationMs: 1_500,
      detectedLanguage: 'zh',
      wordCount: 4,
      purpose: 'dictation',
    });
  }

  it('指令只冻结输入区相邻文字，截断时避开代理对并排除宿主信息', async () => {
    controller.state = idleState();
    controller.session = null;
    const before = '甲'.repeat(1999);
    const after = '乙'.repeat(999);
    nativeHelper.dictationContext.mockResolvedValueOnce({
      appName: 'private',
      input: { before: '😀' + before, after: after + '😀' },
    });
    voiceRunController.arm(undefined, 'command');
    await flushPromises();
    expect(nativeHelper.dictationContext).toHaveBeenCalledExactlyOnceWith(
      'input',
      expect.any(String),
    );
    expect(voiceRunController).toMatchObject({ commandContext: { before, after } });
    voiceRunController.discard();
  });

  it('指令键冻结非空选区；口述键仍保持口述，两者都只读一次', async () => {
    controller.state = idleState();
    controller.session = null;
    nativeHelper.selectedText.mockResolvedValueOnce('原来的句子');

    voiceRunController.arm(undefined, 'command');
    await flushPromises();

    expect(nativeHelper.selectedText).toHaveBeenCalledOnce();
    expect(voiceRunController.getState()).toMatchObject({ phase: 'preparing', mode: 'command' });
    expect(controller.selection).toBe('原来的句子');

    voiceRunController.discard();
    controller.state = idleState();
    controller.session = null;
    voiceRunController.arm();
    await flushPromises();

    expect(voiceRunController.getState()).toMatchObject({ phase: 'preparing', mode: 'dictation' });
  });

  it('安全输入框阻断时读到的选区一并丢弃，不留到下一条 run', async () => {
    controller.state = idleState();
    controller.session = null;
    nativeHelper.focusContext.mockResolvedValueOnce({ ...startFocusRaw, secure: true });
    nativeHelper.selectedText.mockResolvedValueOnce('密码框里的字');

    voiceRunController.arm();
    await flushPromises();

    expect(voiceRunController.getState()).toMatchObject(idleState());
    expect(controller.selection).toBeNull();
  });

  it('指令与选区原样交给一次 edit 改写；结果替换选区并播整理完成', async () => {
    let clock = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    controller.state = activeState({ mode: 'command' });
    voiceRunController.arm();
    voiceRunController.tap();
    nativeHelper.insertText.mockImplementationOnce(async () => {
      clock = 800;
      return { inserted: true, reason: null };
    });
    controller.selection = '原来的句子';
    nativeHelper.selectedText.mockResolvedValue('原来的句子');

    editResult('翻译成英文');
    await flushPromises();
    await flushPromises();

    expect(apiClient.command).toHaveBeenCalledExactlyOnceWith(
      'access-token',
      expect.objectContaining({
        text: '原来的句子',
        instruction: '翻译成英文',
      }),
      expect.any(AbortSignal),
    );
    // No default translation targets are set for the four ends. There are no default translation prompts in the instruction requests.
    expect(apiClient.command.mock.calls[0]?.[1]).not.toHaveProperty('preferredTranslateTarget');

    await vi.waitFor(() =>
      expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
        'access-token',
        expect.objectContaining({
          mode: 'command',
          stopKeyToDeliveryMs: 700,
        }),
      ),
    );

    expect(nativeHelper.insertText).toHaveBeenCalledWith('改写后的文字。', {
      ...(process.platform === 'darwin' ? { expectedAppPid: 42_424_242 } : {}),
      expectedTargetId: startFocusRaw.focusTargetId,
      expectedSelection: '原来的句子',
    });
    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'inserted',
        text: '改写后的文字。',
        mode: 'command',
        command: { original: '原来的句子', instruction: '翻译成英文' },
      }),
    );
    // Test Case: Not included in the main text. Not recorded in history.
    expect(historyStore.append).not.toHaveBeenCalledWith(
      expect.objectContaining({ text: '翻译成英文' }),
    );
    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      'refinement-complete',
    );
    expect(voiceRunController.getState()).toMatchObject({ phase: 'succeeded' });
  });

  it.each(['attribute_unavailable', 'helper_error', 'empty'])(
    '指令开始时选区为 %s，写回时明确为空，仅两次均为空才自动插入',
    async (reason) => {
      controller.state = idleState();
      controller.session = null;
      nativeHelper.focusContext.mockResolvedValue({ ...startFocusRaw, editable: true });
      nativeHelper.selectionSnapshot.mockResolvedValueOnce({
        text: null,
        reason,
        role: null,
        axStatus: null,
      });
      voiceRunController.arm(undefined, 'command');
      await voiceRunController.start();
      voiceRunController.stop();
      apiClient.command.mockResolvedValueOnce({
        ok: true,
        data: { requestId: 'test', text: '新内容', wordCount: 3, delivery: 'insert' },
      });
      voiceRunController.reportResult({
        runId: voiceRunController.getState().runId!,
        serverRunId: 'wire',
        transcript: '写一句',
        refinedText: '写一句',
        durationMs: 1000,
        detectedLanguage: 'zh',
        wordCount: 3,
        quality: 'instruction',
      });
      await flushPromises();
      await flushPromises();
      await flushPromises();
      expect(nativeHelper.selectionSnapshot).toHaveBeenCalledTimes(2);
      if (reason === 'empty') expect(nativeHelper.insertText).toHaveBeenCalledOnce();
      else {
        expect(nativeHelper.insertText).not.toHaveBeenCalled();
        expect(clipboard.writeText).toHaveBeenCalledWith('新内容');
      }
    },
  );

  it('同一输入框光标移动后不在新位置写入续文', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    Object.assign(controller, { commandContext: { before: '阿桃' } });
    nativeHelper.dictationContext.mockResolvedValueOnce({ input: { after: '阿桃' } });
    apiClient.command.mockResolvedValueOnce({
      ok: true,
      data: { requestId: 'test', text: '放飞了风筝。', wordCount: 5, delivery: 'insert' },
    });
    editResult('写一句放风筝');
    await flushPromises();
    await flushPromises();
    expect(apiClient.command.mock.calls[0]?.[1]).toMatchObject({
      context: { before: '阿桃' },
      text: '',
    });
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).toHaveBeenCalledWith('放飞了风筝。');
  });

  it('同一输入框中选区变化时保留现有文字并复制结果', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '原来的句子';
    nativeHelper.selectedText.mockResolvedValue('另一段文字');
    editResult('改得正式一点');
    await flushPromises();
    await flushPromises();
    expect(nativeHelper.selectionSnapshot).toHaveBeenCalledOnce();
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).toHaveBeenCalledWith('改写后的文字。');
  });

  it('生成期间切换至同应用其他输入框时不再读取新选区，走剪贴板', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '原来的句子';
    nativeHelper.focusContext.mockResolvedValue({ ...startFocusRaw, focusTargetId: 'other-field' });
    nativeHelper.selectedText.mockResolvedValue('另一段文字');

    editResult('改得正式一点');
    await flushPromises();
    await flushPromises();

    expect(nativeHelper.selectionSnapshot).not.toHaveBeenCalled();
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).toHaveBeenCalledWith('改写后的文字。');
  });

  it('改写生成期间切到 Sublime Text：按原素材生成并交付到剪贴板', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '原应用里选中的句子';
    let complete!: (value: Awaited<ReturnType<typeof apiClient.command>>) => void;
    apiClient.command.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
    editResult('翻译成英文');
    await flushPromises();

    expect(nativeHelper.insertText).not.toHaveBeenCalled();

    nativeHelper.selectedText.mockResolvedValue('原应用里选中的句子');
    nativeHelper.focusContext.mockResolvedValue({
      ...startFocusRaw,
      appName: 'Sublime Text',
      appBundleId: 'com.sublimetext.4',
      appPid: 9_999,
      focusTargetId: 'sublime-editor',
    });
    complete({
      ok: true,
      data: { requestId: 'req-1', text: 'Translated text.', wordCount: 2, delivery: 'replace' },
    });
    await flushPromises();
    await flushPromises();

    expect(apiClient.command).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({ text: '原应用里选中的句子' }),
      expect.any(AbortSignal),
    );
    expect(nativeHelper.selectedText).not.toHaveBeenCalled();
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).toHaveBeenCalledWith('Translated text.');
    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({ appName: '起始应用', status: 'copied' }),
    );
    expect(dictionaryObservation.open).not.toHaveBeenCalled();
  });

  it('指令无法确认当前焦点可编辑时交付到剪贴板', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '原来的句子';
    // When the helper cannot determine editability, it does not include "editable": The Word text is a Document control, and there is no evidence of Value/TextEdit.
    nativeHelper.focusContext.mockResolvedValue({ ...startFocusRaw, editable: undefined });

    editResult('改得正式一点');
    await flushPromises();
    await flushPromises();

    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).toHaveBeenCalledWith('改写后的文字。');
  });

  it('当前焦点明确只读（Chrome 网页正文）：不粘贴，结果进通知供阅读并复制', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '网页正文';
    // Chromium will also access the clipboard when pressing the paste key on read-only text: once pasted, it will be marked as written and stored in the history.
    nativeHelper.focusContext.mockResolvedValue({ ...startFocusRaw, editable: false });

    editResult('翻译成中文');
    await flushPromises();
    await flushPromises();

    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).toHaveBeenCalledWith('改写后的文字。');
    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'copied', text: '改写后的文字。' }),
    );
    expect(desktopNotifications.showCommandModeResultCopied).toHaveBeenCalledWith(
      '改写后的文字。',
      'wire-run-current',
    );
    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        name: 'run_non_editable_clipboard',
        mode: 'command',
      }),
    );
  });

  it('非编辑区剪贴板写入失败单独上报', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '网页正文';
    nativeHelper.focusContext.mockResolvedValue({ ...startFocusRaw, editable: false });
    clipboard.writeText.mockImplementationOnce(() => {
      throw new Error('clipboard unavailable');
    });

    editResult('翻译成中文');
    await flushPromises();
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        name: 'run_non_editable_history',
        mode: 'command',
      }),
    );
  });

  it('非编辑区剪贴板与历史都未落地时上报失败', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '网页正文';
    nativeHelper.focusContext.mockResolvedValue({ ...startFocusRaw, editable: false });
    clipboard.writeText.mockImplementationOnce(() => {
      throw new Error('clipboard unavailable');
    });
    historyStore.append.mockReturnValueOnce(false);

    editResult('翻译成中文');
    await flushPromises();
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        name: 'run_non_editable_failed',
        mode: 'command',
        reason: 'clipboard_write_failed',
      }),
    );
  });

  it('指令未生效（422）与服务故障分流：选区原样不动，提示指向指令本身', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '原来的句子';
    apiClient.command.mockResolvedValueOnce({
      ok: false,
      status: 422,
      code: 'command_instruction_unclear',
      action: 'fix_input',
    });

    editResult('嗯那个');
    await flushPromises();
    await flushPromises();

    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(desktopNotifications.showRunFailed).toHaveBeenCalledWith(
      'error.command_instruction_unclear',
      false,
    );
    expect(voiceRunController.getState()).toMatchObject({
      phase: 'failed',
      failureKind: 'command_instruction_unclear',
    });
  });

  it.each([
    ['断网', {}, 'connection_failed', 'error.network'],
    ['超时', { transportFailure: 'timeout' as const }, 'upstream_unavailable', 'error.unavailable'],
  ])(
    '指令请求%s：网络问题与服务故障分开提示，选区不动',
    async (_label, transport, failureKind, titleKey) => {
      controller.state = activeState({ phase: 'refining', mode: 'command' });
      controller.selection = '原来的句子';
      apiClient.command.mockResolvedValueOnce({
        ok: false,
        status: 0,
        message: 'unreachable',
        action: 'network',
        ...transport,
      });

      editResult('翻译成英文');
      await flushPromises();
      await flushPromises();

      expect(nativeHelper.insertText).not.toHaveBeenCalled();
      expect(desktopNotifications.showRunFailed.mock.calls[0]?.slice(0, 2)).toEqual([
        titleKey,
        true,
      ]);
      expect(voiceRunController.getState()).toMatchObject({ phase: 'failed', failureKind });
      expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
        'access-token',
        expect.objectContaining({
          name: 'run_failed',
          reason: 'transportFailure' in transport ? 'timeout' : 'network_unavailable',
        }),
      );
    },
  );

  it('改写请求在途时断网：传输层按 deadline 收敛为 network 后明确失败，选区不动，之后不再写入', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '原来的句子';
    let settle!: (value: Awaited<ReturnType<typeof apiClient.command>>) => void;
    apiClient.command.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );

    editResult('翻译成英文');
    await flushPromises();

    expect(apiClient.command).toHaveBeenCalledOnce();
    expect(voiceRunController.getState()).toMatchObject({ phase: 'refining' });

    settle({ ok: false, status: 0, action: 'network' });
    await flushPromises();
    await flushPromises();

    expect(voiceRunController.getState()).toMatchObject({ phase: 'failed' });
    expect(desktopNotifications.showRunFailed).toHaveBeenCalledOnce();
    expect(apiClient.command).toHaveBeenCalledOnce();
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
  });

  it('超过 500 字的指令明确失败，不截断后发出改写请求', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '原来的句子';

    editResult('改'.repeat(501));
    await flushPromises();
    await flushPromises();

    expect(apiClient.command).not.toHaveBeenCalled();
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(voiceRunController.getState()).toMatchObject({
      phase: 'failed',
      failureKind: 'command_instruction_unclear',
    });
  });

  it('没有指令即「没有听到内容」：不发改写请求', () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '原来的句子';

    editResult('  ');

    expect(apiClient.command).not.toHaveBeenCalled();
    expect(voiceRunController.getState()).toMatchObject(idleState());
  });

  it('指令模式结果已到、目标检查尚未返回时 Esc 仍可取消，不写入、不复制、不落历史', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '原来的句子';
    let completeFocus!: (value: typeof startFocusRaw) => void;
    nativeHelper.focusContext.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeFocus = resolve;
        }),
    );
    editResult('翻译成英文');
    await flushPromises();
    await flushPromises();

    expect(nativeHelper.focusContext).toHaveBeenCalled();
    expect(voiceRunController.handleGlobalEscape()).toBe(true);
    completeFocus(startFocusRaw);
    await flushPromises();
    await flushPromises();

    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(desktopNotifications.showCommandModeResultCopied).not.toHaveBeenCalled();
    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      'attention-required',
    );
    expect(voiceRunController.getState()).toMatchObject(idleState());
  });

  it('Esc 在应用态中止改写：掐断请求，选区不动，静默收场不落历史', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '原来的句子';
    let abortedSignal: AbortSignal | undefined;
    apiClient.command.mockImplementationOnce(
      (_token, _body, signal) =>
        new Promise((resolve) => {
          abortedSignal = signal;
          signal?.addEventListener('abort', () =>
            resolve({ ok: false, status: 0, action: 'network' }),
          );
        }),
    );
    voiceRunController.reportRecovery(recovery({ runText: '翻译成英文' }));

    editResult('翻译成英文');
    await flushPromises();

    expect(voiceRunController.handleGlobalEscape()).toBe(true);
    await flushPromises();
    await flushPromises();

    expect(abortedSignal?.aborted).toBe(true);
    expectNoNotice();

    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
    expect(desktopNotifications.showRunKeptInHistory).not.toHaveBeenCalled();
    expect(desktopNotifications.showRunFailed).not.toHaveBeenCalled();
    expect(voiceRunController.getState()).toMatchObject(idleState());
  });
});

describe('口述上下文归属', () => {
  it.each(
    (['zh-TW', 'zh-CN', 'en-US'] as const).flatMap((locale) =>
      [false, true].map((practice) => [locale, practice] as const),
    ),
  )(
    '启动按实际界面 %s 传语言（引导练习=%s），不改变自动输出或识别候选',
    async (locale, practice) => {
      setInterfaceLocale(locale);
      controller.state = idleState();
      controller.session = null;
      voiceRunController.setOnboardingPracticeActive(
        practice,
        'editable',
        practice ? 'practice-test' : null,
      );
      voiceRunController.arm();
      await flushPromises();
      await voiceRunController.start();

      expect(windowManager.send).toHaveBeenCalledWith(
        'audio',
        'voice:start-requested',
        expect.objectContaining({
          config: expect.objectContaining({
            displayLocale: locale,
            outputLanguage: 'auto',
            spokenLanguages: ['zh', 'en'],
          }),
        }),
      );
    },
  );
  it('启动携带初始输入，唯一补充保留初始输入且不污染日志', async () => {
    controller.state = idleState();
    controller.session = null;
    nativeHelper.dictationContext.mockResolvedValueOnce({ input: { before: '初始输入' } });
    voiceRunController.arm();
    await flushPromises();
    await voiceRunController.start();
    const runId = voiceRunController.getState().runId!;

    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'voice:start-requested',
      expect.objectContaining({
        config: expect.objectContaining({ context: expect.objectContaining({ _encrypted: true }) }),
      }),
    );
    nativeHelper.dictationContext
      .mockResolvedValueOnce({ visibleText: '星澜项目' })
      .mockResolvedValueOnce({ relatedBefore: '周围文字' })
      .mockResolvedValueOnce({ input: { before: '后来输入' } });
    await voiceRunController.supplementContext(runId);
    await voiceRunController.supplementContext(runId);
    const updates = windowManager.send.mock.calls.filter(
      ([, channel]) => channel === 'voice:context-updated',
    );

    expect(updates).toHaveLength(1);
    expect(updates[0]?.[2]).toMatchObject({ runId });
    expect(readContext((updates[0]?.[2] as { context: unknown }).context)).toEqual({
      input: { before: '初始输入' },
      visibleText: '星澜项目',
      relatedBefore: '周围文字',
    });
    expect(JSON.stringify([logger.log.mock.calls, logger.event.mock.calls])).not.toContain(
      '星澜项目',
    );
  });

  it.each(['owner', 'target', 'stop', 'run'] as const)(
    '补充读取在途发生 %s 变化，丢弃迟到正文',
    async (change) => {
      let resolve!: (value: DictationContext) => void;
      nativeHelper.dictationContext.mockReturnValueOnce(
        new Promise((done) => {
          resolve = done;
        }),
      );
      const pending = voiceRunController.supplementContext('run-current');
      if (change === 'owner') controller.ownerGuard = { ownerId: 'other', valid: () => false };
      if (change === 'target') controller.session = null;
      if (change === 'stop') controller.state = activeState({ phase: 'refining' });
      if (change === 'run') controller.state = activeState({ runId: 'new-run' });
      resolve({ visibleText: '迟到正文' });
      await pending;

      expect(nativeHelper.dictationContext).toHaveBeenCalledOnce();
      expect(
        windowManager.send.mock.calls.some(([, channel]) => channel === 'voice:context-updated'),
      ).toBe(false);
    },
  );
});

describe('正式桌面显式三模式', () => {
  it('[pressay-rf-2026-11-04-2] 默认使用独立最近选择，无效时回退首项，菜单顺序固定', () => {
    settings.translationLanguages = ['en-US', 'ja', 'zh-CN'];
    settings.lastTranslationLanguage = 'ja';
    controller.setInputMode('translation');

    expect(voiceRunController.getState()).toMatchObject({
      outputLanguage: 'ja',
      translationLanguages: ['en-US', 'ja', 'zh-CN'],
    });
    settings.lastTranslationLanguage = 'de';
    controller.setInputMode('translation');

    expect(voiceRunController.getState().outputLanguage).toBe('en-US');
    settings.lastTranslationLanguage = null;
    settings.translationLanguages = [];
  });
  it('账户远端刷新不改变录音快照，本次主动切换仍可选择已被远端移除的快照目标', () => {
    controller.state = activeState();
    settings.translationLanguages = ['en-US', 'ja'];
    controller.setInputMode('translation');
    settings.translationLanguages.splice(0, 2, 'de');

    expect(voiceRunController.getState()).toMatchObject({
      outputLanguage: 'en-US',
      translationLanguages: ['en-US', 'ja'],
    });
    expect(controller.buildRunConfig().outputLanguage).toBe('en-US');
    expect(saveTranslationPreferences).not.toHaveBeenCalled();
    expect(voiceRunController.selectTranslationLanguage('run-current', 'ja')).toBe(true);
    expect(controller.buildRunConfig().outputLanguage).toBe('ja');
    expect(voiceRunController.getState().translationLanguages).toEqual(['en-US', 'ja']);
    expect(saveTranslationPreferences).toHaveBeenCalledWith('ja');
    settings.translationLanguages = [];
  });
  it('翻译录音中切换只作用于当前 run，整理、旧 run、非法语言及账户失效均拒绝', () => {
    controller.inputMode = 'translation';
    controller.state = activeState({
      inputMode: 'translation',
      outputLanguage: 'en-US',
      translationLanguages: ['en-US', 'ja', 'zh-CN'],
    });
    settings.translationLanguages = ['de'];

    expect(voiceRunController.selectTranslationLanguage('run-current', 'ja')).toBe(true);
    expect(voiceRunController.getState().outputLanguage).toBe('ja');
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:translation-language-updated', {
      runId: 'run-current',
      language: 'ja',
    });
    expect(voiceRunController.selectTranslationLanguage('old-run', 'zh-CN')).toBe(false);
    expect(voiceRunController.selectTranslationLanguage('run-current', 'fr-FR')).toBe(false);
    expect(voiceRunController.selectTranslationLanguage('run-current', 'auto')).toBe(false);
    controller.state = activeState({ phase: 'refining' });

    expect(voiceRunController.selectTranslationLanguage('run-current', 'zh-CN')).toBe(false);
    controller.state = activeState({ inputMode: 'translation' });
    controller.ownerGuard = { ownerId: 'owner', valid: () => false };

    expect(voiceRunController.selectTranslationLanguage('run-current', 'zh-CN')).toBe(false);
  });
  it('[pressay-rf-2026-11-03-2] 翻译未设置目标语言时不预录、不打开 Hub，只打开语言选择', async () => {
    controller.state = idleState();
    voiceRunController.arm(undefined, 'translation');
    await controller.armingPreflight;
    voiceRunController.tap(undefined, 'translation');
    await flushPromises();

    expect(windowManager.openTranslationSetup).toHaveBeenCalledOnce();
    expect(windowManager.openHub).not.toHaveBeenCalled();
    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'voice:prepare-requested',
      expect.anything(),
    );
    expect(voiceRunController.getState().phase).toBe('idle');
    expect(apiClient.createVoiceRun).not.toHaveBeenCalled();
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
  });
  it('公共前缀预录在翻译未配置时销毁，选择期间新手势不启动任务，Esc 取消', async () => {
    controller.state = idleState();
    voiceRunController.arm(undefined, 'dictation');
    await controller.armingPreflight;
    voiceRunController.tap(undefined, 'translation');
    await flushPromises();

    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
    expect(voiceRunController.getState()).toMatchObject({ phase: 'idle', confirmed: false });
    expect(voiceRunController.translationSetup.active).toBe(true);
    windowManager.send.mockClear();
    voiceRunController.arm(undefined, 'command');
    voiceRunController.tap(undefined, 'command');

    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'voice:prepare-requested',
      expect.anything(),
    );
    expect(voiceRunController.handleGlobalEscape()).toBe(true);
    expect(voiceRunController.translationSetup.active).toBe(false);
    expect(apiClient.createVoiceRun).toHaveBeenCalledOnce();
  });
  it('口述键有选区也不转指令，并以自动语言整理', async () => {
    controller.state = { ...activeState(), phase: 'idle', runId: null };
    nativeHelper.selectedText.mockResolvedValue('选中的素材');
    voiceRunController.arm(undefined, 'dictation');
    await controller.armingPreflight;

    expect(voiceRunController.getState()).toMatchObject({
      mode: 'dictation',
      inputMode: 'dictation',
    });
    expect(controller.buildRunConfig()).toMatchObject({
      mode: 'dictation',
      outputLanguage: 'auto',
    });
    voiceRunController.discard();
  });
  it.each(['明天下午三点开会', '把选中文字翻译成英文', '帮我润色这段话'])(
    'macOS 口述有选区时只输入正文，不执行要求：%s',
    async (spoken) => {
      vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
      controller.state = idleState();
      nativeHelper.selectedText.mockResolvedValue('被选中的原文');
      voiceRunController.arm(undefined, 'dictation');
      await controller.armingPreflight;
      const runId = voiceRunController.getState().runId!;

      expect(voiceRunController.getState()).toMatchObject({
        mode: 'dictation',
        inputMode: 'dictation',
      });
      expect(controller.buildRunConfig()).toMatchObject({
        mode: 'dictation',
        outputLanguage: 'auto',
      });
      controller.state = { ...voiceRunController.getState(), phase: 'refining', confirmed: true };
      voiceRunController.reportResult({
        runId,
        serverRunId: 'dictation-selection-wire',
        transcript: spoken,
        refinedText: spoken + '。',
        durationMs: 1000,
        wordCount: 10,
        detectedLanguage: 'zh',
        quality: 'formatted',
      });
      await flushPromises();
      await flushPromises();

      expect(apiClient.command).not.toHaveBeenCalled();
      expect(nativeHelper.insertText).toHaveBeenCalledExactlyOnceWith(spoken + '。', {
        ...(process.platform === 'darwin'
          ? { expectedAppPid: 42_424_242, expectedTargetId: 'target-start' }
          : {}),
        captureObservationTarget: true,
      });
      expect(historyStore.append).toHaveBeenCalledWith(
        expect.objectContaining({
          mode: 'dictation',
          inputMode: 'dictation',
          text: spoken + '。',
          status: 'inserted',
        }),
      );
      expect(historyStore.append.mock.calls[0]?.[0]).not.toHaveProperty('command');
    },
  );
  it('指令键无选区也保持指令模式，向 API 提交 writing 和界面语言', async () => {
    setInterfaceLocale('zh-TW');
    controller.inputMode = 'command';
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    apiClient.command.mockResolvedValueOnce({
      ok: true,
      data: { requestId: 'new', text: '新正文', wordCount: 3, delivery: 'insert' },
    });
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '帮我写条消息',
      refinedText: '帮我写条消息',
      durationMs: 1000,
      wordCount: 2,
      detectedLanguage: 'zh',
      quality: 'instruction',
    });
    await flushPromises();
    await flushPromises();

    expect(apiClient.command).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        semantics: 'writing',
        displayLocale: 'zh-TW',
        text: '',
        instruction: '帮我写条消息',
      }),
      expect.any(AbortSignal),
    );
    await vi.waitFor(() =>
      expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
        'access-token',
        expect.objectContaining({
          productMode: 'command',
          mode: 'command',
          deliveryIntent: 'insert',
          stopSentToFinalReceivedMs: null,
          finalReceivedToDeliveryMs: null,
        }),
      ),
    );
  });
  it('翻译交付上报产品模式，仍沿用 dictation，不开启口述观察', async () => {
    controller.inputMode = 'translation';
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '原话',
      refinedText: 'Translated text',
      durationMs: 1000,
      wordCount: 2,
      detectedLanguage: 'zh',
    });
    await flushPromises();
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        mode: 'dictation',
        productMode: 'translation',
        name: 'run_editable_inserted',
      }),
    );
    expect(dictionaryObservation.open).not.toHaveBeenCalled();
  });
  it('翻译原话恢复只留历史，终态上报为翻译失败', async () => {
    controller.inputMode = 'translation';
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '原话',
      refinedText: '原话',
      durationMs: 1000,
      wordCount: 2,
      detectedLanguage: 'zh',
      quality: 'raw_recovery',
    });

    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'closed', text: '原话', inputMode: 'translation' }),
    );

    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        mode: 'dictation',
        productMode: 'translation',
        name: 'run_failed',
        reason: 'refinement_failed',
      }),
    );
  });
  it.each(['empty', 'attribute_unavailable'])(
    '另写时选区 %s 必须有明确空选区证据',
    async (reason) => {
      nativeHelper.focusContext.mockResolvedValue({ ...startFocusRaw, editable: true });
      nativeHelper.selectionSnapshot.mockResolvedValueOnce({
        text: null,
        reason,
        role: null,
        axStatus: null,
      });
      const result = await deliver('新回复', { delivery: 'insert', inputMode: 'command' });
      if (reason === 'empty') {
        expect(result.outcome).toBe('inserted');
        expect(nativeHelper.insertText).toHaveBeenCalledWith('新回复', {
          ...(process.platform === 'darwin' ? { expectedAppPid: 42_424_242 } : {}),
          expectedTargetId: startFocusRaw.focusTargetId,
          requireEmptySelection: true,
        });
      } else {
        expect(result.outcome).toBe('clipboard');
        expect(nativeHelper.insertText).not.toHaveBeenCalled();
      }
    },
  );
  it('另写不覆盖任何当前选区', async () => {
    nativeHelper.focusContext.mockResolvedValue({ ...startFocusRaw, editable: true });
    nativeHelper.selectedText.mockResolvedValue('原文不能被覆盖');
    const result = await deliver('新回复', { delivery: 'insert', inputMode: 'command' });

    expect(result.outcome).toBe('clipboard');
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
  });
});

it('口述上下文迟到不阻塞确认上传，后续合并为唯一旁证补充', async () => {
  controller.state = idleState();
  controller.session = null;
  let resolve!: (value: DictationContext) => void;
  nativeHelper.dictationContext.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  voiceRunController.arm();
  await voiceRunController.start();
  const runId = voiceRunController.getState().runId!;

  expect(windowManager.send).toHaveBeenCalledWith(
    'audio',
    'voice:start-requested',
    expect.objectContaining({ preparing: false }),
  );
  resolve({ input: { before: '初始上下文' } });
  await voiceRunController.supplementContext(runId);
  const updates = windowManager.send.mock.calls.filter(
    ([, name]) => name === 'voice:context-updated',
  );

  expect(updates).toHaveLength(1);
  expect(updates[0]?.[2]).toMatchObject({ runId });
  expect(readContext((updates[0]?.[2] as { context: unknown }).context)).toEqual({
    input: { before: '初始上下文' },
  });
});
