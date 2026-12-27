import { EventEmitter } from 'node:events';
import { readContext } from '../../support/context-keys.js';
import { performance } from 'node:perf_hooks';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sanitizeDevlogAttributes } from '@deepflywheel/devlog';
import {
  EDITABLE_FOCUS_PROBE_REPLY,
  EDITABLE_FOCUS_PROBE_REQUEST,
} from '../../../src/shared/ipc-channels.js';
import type { DeliveryResult } from '../../../src/shared/ipc-contract.js';

import {
  type FakeTextWindow,
  type RunOutcome,
  activeState,
  apiClient,
  clipboard,
  controller,
  deliver,
  desktopNotifications,
  dictionaryObservation,
  flushPromises,
  historyStore,
  idleState,
  logger,
  nativeHelper,
  onPlatform,
  recordingStore,
  recovery,
  setHubWindow,
  setOnboardingWindow,
  settings,
  startFocusRaw,
  startTarget,
  voiceRunController,
  windowManager,
  setupVoiceRunControllerTest,
} from './voice-run-controller.fixture.js';

setupVoiceRunControllerTest();

describe('交付（deliver）', () => {
  it('macOS explicitly read-only web inputs copy without posting, even when selection is editable', async () => {
    onPlatform('darwin');
    nativeHelper.focusContext.mockResolvedValueOnce({ ...startFocusRaw, readOnly: true });
    await expect(deliver('只读')).resolves.toMatchObject({
      outcome: 'clipboard',
      reason: 'target-unwritable',
    });
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith('只读');
  });

  it('losing the helper after a possible dispatch does not overwrite the clipboard or issue a second paste', async () => {
    nativeHelper.insertText.mockResolvedValueOnce({ inserted: false, reason: 'helper_error' });
    await expect(deliver('未知回执')).resolves.toMatchObject({ outcome: 'blocked' });
    expect(nativeHelper.insertText).toHaveBeenCalledOnce();
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(desktopNotifications.showDeliveryBlocked).toHaveBeenCalledOnce();
  });
  it('Windows 口述将成稿时的前台窗口和控件身份交给原生层再次核对', async () => {
    onPlatform('win32');
    await deliver('新正文');
    expect(nativeHelper.insertText).toHaveBeenCalledWith('新正文', {
      expectedWindowId: startFocusRaw.windowId,
      expectedTargetId: startFocusRaw.focusTargetId,
      captureObservationTarget: true,
    });
  });
  it.each([
    { scenario: '普通输入区', secure: false },
    { scenario: '安全输入区', secure: true },
  ])('写入前检查中按 Esc，不迟到粘贴或复制，保留完整终稿（$scenario）', async ({ secure }) => {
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
      transcript: '口述原文',
      refinedText: '已经收到的完整终稿。',
      durationMs: 4_200,
      detectedLanguage: 'zh',
      wordCount: 10,
    });

    expect(nativeHelper.focusContext).toHaveBeenCalled();
    expect(voiceRunController.handleGlobalEscape()).toBe(true);
    expect(voiceRunController.getState()).toMatchObject(idleState());
    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 'closed', text: '已经收到的完整终稿。' }),
    );

    // No need to wait for the old focus check; the old callback cannot clear the status of the new oral statement.
    controller.state = activeState({ runId: 'run-next' });
    completeFocus({ ...startFocusRaw, secure });
    await flushPromises();
    await flushPromises();

    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(historyStore.append).toHaveBeenCalledOnce();
    expect(voiceRunController.getState()).toMatchObject({ runId: 'run-next', phase: 'sustained' });
  });

  it('预检中取消释放交付占位，下一条可交付，旧预检返回无副作用', async () => {
    let completeFocus!: (value: typeof startFocusRaw) => void;
    nativeHelper.focusContext.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeFocus = resolve;
        }),
    );
    const previous = deliver('上一条');

    expect(voiceRunController.handleGlobalEscape()).toBe(true);
    controller.state = activeState({ runId: 'run-next' });
    controller.session = { runId: 'run-next', target: startTarget, boundAt: Date.now() };
    const next = deliver('下一条', { runId: 'run-next', serverRunId: 'wire-run-next' });

    await expect(next).resolves.toEqual({ outcome: 'inserted' });
    completeFocus(startFocusRaw);

    await expect(previous).resolves.toEqual({ outcome: 'aborted' });
    expect(nativeHelper.insertText).toHaveBeenCalledExactlyOnceWith('下一条', {
      ...(process.platform === 'darwin'
        ? { expectedAppPid: 42_424_242, expectedTargetId: 'target-start' }
        : {}),
      captureObservationTarget: true,
    });
  });

  it.each([
    { scenario: '迟到回执显示没有写入', inserted: false },
    { scenario: '迟到回执显示已经写入', inserted: true },
  ])('原生写入在途时 Esc 立即退场，迟到结果不补写或恢复胶囊（$scenario）', async ({ inserted }) => {
    controller.state = activeState({ phase: 'refining' });
    let completeInsert!: (value: Awaited<ReturnType<typeof nativeHelper.insertText>>) => void;
    nativeHelper.insertText.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeInsert = resolve;
        }),
    );
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '口述原文',
      refinedText: '已经收到的完整终稿。',
      durationMs: 4_200,
      detectedLanguage: 'zh',
      wordCount: 10,
    });
    await flushPromises();

    expect(nativeHelper.insertText).toHaveBeenCalledOnce();
    expect(voiceRunController.handleGlobalEscape()).toBe(true);
    expect(voiceRunController.getState()).toMatchObject(idleState());
    expect(nativeHelper.cancelInsertion).toHaveBeenCalledOnce();
    completeInsert({ inserted, reason: null });
    await flushPromises();
    await flushPromises();

    expect(voiceRunController.getState()).toMatchObject(idleState());
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(dictionaryObservation.open).not.toHaveBeenCalled();
    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      'attention-required',
    );
    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 'closed', text: '已经收到的完整终稿。' }),
    );
  });

  it('前台仍是目标应用时直接写入，并把交付文本落历史', async () => {
    nativeHelper.insertText.mockResolvedValueOnce({
      inserted: true,
      reason: null,
      observationTargetId: 'target-start',
    });
    const result = await deliver('顺稿文本。');

    expect(result).toEqual({ outcome: 'inserted' });
    expect(nativeHelper.insertText).toHaveBeenCalledWith('顺稿文本。', {
      ...(process.platform === 'darwin'
        ? { expectedAppPid: 42_424_242, expectedTargetId: 'target-start' }
        : {}),
      captureObservationTarget: true,
    });
    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({
        // The authoritative ID of historical entries is the run identity issued by the server, not the local gesture ID.
        id: 'wire-run-current',
        status: 'inserted',
        text: '顺稿文本。',
        appName: '起始应用',
      }),
    );
    // Screen session ends: next gesture will rebind the target.
    expect(controller.session).toBeNull();
    expect(windowManager.send.mock.calls.some(([, channel]) => channel === 'feedback:sound')).toBe(
      false,
    );
    // Oral instructions are directly written into the observation window; the new direct writing starts by ending the previous window.
    expect(dictionaryObservation.close).toHaveBeenCalledWith('switch_input_box');
    expect(dictionaryObservation.open).toHaveBeenCalledWith(
      expect.objectContaining({
        insertedText: '顺稿文本。',
        targetId: 'target-start',
      }),
    );
  });

  it('口述成稿时已切到 Sublime Text：写进当下光标，不切回发起应用，历史仍记发起应用', async () => {
    nativeHelper.insertText.mockResolvedValueOnce({
      inserted: true,
      reason: null,
      observationTargetId: 'actual-editor',
    });
    nativeHelper.focusContext.mockResolvedValueOnce({
      ...startFocusRaw,
      appName: 'Sublime Text',
      appBundleId: 'com.sublimetext.4',
      appPid: 9_999,
      focusTargetId: 'sublime-editor',
      windowId: 'sublime-window',
    });

    const result = await deliver('顺稿文本。');

    expect(result).toEqual({ outcome: 'inserted' });
    expect(nativeHelper.focusContext).toHaveBeenCalledOnce();
    expect(nativeHelper.insertText).toHaveBeenCalledWith('顺稿文本。', {
      ...(process.platform === 'darwin'
        ? { expectedAppPid: 9_999, expectedTargetId: 'sublime-editor' }
        : {}),
      captureObservationTarget: true,
    });
    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({ appName: '起始应用', status: 'inserted' }),
    );
    // The observation window follows the actual control that is written, not the old control in the application.
    expect(dictionaryObservation.open).toHaveBeenCalledWith(
      expect.objectContaining({
        targetId: 'actual-editor',
      }),
    );
  });

  it('没有冻结目标也照常写入当下光标：发起应用只是身份，不是口述的写入条件', async () => {
    controller.session = null;

    await expect(deliver('没有冻结目标')).resolves.toEqual({ outcome: 'inserted' });
    expect(nativeHelper.insertText).toHaveBeenCalledWith('没有冻结目标', {
      ...(process.platform === 'darwin'
        ? { expectedAppPid: 42_424_242, expectedTargetId: 'target-start' }
        : {}),
      captureObservationTarget: true,
    });
    expect(dictionaryObservation.open).not.toHaveBeenCalled();
  });

  it('前台是 Pressay 自己的窗口时不写：粘贴会落进自己，字随剪贴板还原丢失', async () => {
    nativeHelper.focusContext.mockResolvedValue({
      ...startFocusRaw,
      appName: 'Pressay',
      appBundleId: 'ai.pressay.desktop',
    });

    const result = await deliver('顺稿文本。');

    expect(result).toEqual({ outcome: 'clipboard', reason: 'pressay-surface', nonEditable: true });
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).toHaveBeenCalledWith('顺稿文本。');
    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'copied', text: '顺稿文本。' }),
    );
    expect(desktopNotifications.showDeliveryCopied).toHaveBeenCalledOnce();
    expect(controller.session).toBeNull();
  });

  it('拿不到任何外部应用身份时不盲写，只复制', async () => {
    nativeHelper.focusContext.mockResolvedValue({});

    const result = await deliver('顺稿文本。');

    expect(result).toEqual({ outcome: 'clipboard', reason: 'target-lost' });
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).toHaveBeenCalledWith('顺稿文本。');
    expect(desktopNotifications.showDeliveryCopied).toHaveBeenCalledOnce();
  });

  it('成稿时焦点已在密码框：不切应用绕过，直接降级', async () => {
    nativeHelper.focusContext.mockResolvedValueOnce({
      ...startFocusRaw,
      appBundleId: 'com.sublimetext.4',
      secure: true,
    });

    await expect(deliver('不能写进密码框')).resolves.toEqual({
      outcome: 'clipboard',
      reason: 'secure',
    });
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(nativeHelper.focusContext).toHaveBeenCalledOnce();
  });

  it('安全输入框不自动写入，改为剪贴板交付', async () => {
    nativeHelper.focusContext.mockResolvedValueOnce({ ...startFocusRaw, secure: true });

    const result = await deliver('不能误写');

    expect(result).toEqual({ outcome: 'clipboard', reason: 'secure' });
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).toHaveBeenCalledWith('不能误写');
    expect(desktopNotifications.showDeliveryCopied).toHaveBeenCalledOnce();
  });

  it('原生注入失败时写剪贴板兜底并归档', async () => {
    nativeHelper.insertText.mockResolvedValueOnce({ inserted: false, reason: 'injection_failed' });

    const result = await deliver('竞态保护');

    expect(result).toEqual({ outcome: 'clipboard', reason: 'injection-failed' });
    expect(clipboard.writeText).toHaveBeenCalledWith('竞态保护');
    expect(desktopNotifications.showDeliveryCopied).toHaveBeenCalledOnce();
    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'copied', text: '竞态保护' }),
    );
    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      'attention-required',
    );
  });

  it('原生层检测到剪贴板被接管后，口述降级保留新内容并提供全文复制通知', async () => {
    nativeHelper.insertText.mockResolvedValueOnce({
      inserted: false,
      reason: 'clipboard_protected',
    });

    await expect(deliver('请保留完整的口述结果。')).resolves.toEqual({
      outcome: 'blocked',
      reason: 'clipboard-write-failed',
      historyStored: true,
    });
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 'failed', text: '请保留完整的口述结果。' }),
    );
    expect(desktopNotifications.showDeliveryCopied).not.toHaveBeenCalled();
    expect(desktopNotifications.showDeliveryBlocked).toHaveBeenCalledExactlyOnceWith(
      '请保留完整的口述结果。',
      'wire-run-current',
    );
  });

  it('指令写入无法完整备份剪贴板且历史未保存时，保留原剪贴板并展示全文供手动复制', async () => {
    nativeHelper.selectedText.mockResolvedValueOnce('原文');
    nativeHelper.insertText.mockResolvedValueOnce({
      inserted: false,
      reason: 'clipboard_protected',
    });
    historyStore.append.mockReturnValueOnce(false);
    const command = { inputMode: 'command', delivery: 'replace', selection: '原文' } as const;

    await expect(deliver('改写后的文字。', command)).resolves.toEqual({
      outcome: 'blocked',
      reason: 'clipboard-write-failed',
    });
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(desktopNotifications.showCommandModeResultCopied).not.toHaveBeenCalled();
    expect(desktopNotifications.showCommandModeResultBlocked).toHaveBeenCalledExactlyOnceWith(
      '改写后的文字。',
      undefined,
    );
  });

  it('目标超时未取走正文且原生层已复制时，主进程不覆盖后续剪贴板并记录复制回执', async () => {
    const result = { inserted: false, reason: 'paste_not_consumed', clipboardCopied: true };
    nativeHelper.insertText.mockResolvedValueOnce(result);

    await expect(deliver('已在本机剪贴板')).resolves.toEqual({
      outcome: 'clipboard',
      reason: 'injection-failed',
    });
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 'copied', text: '已在本机剪贴板' }),
    );
    expect(desktopNotifications.showDeliveryCopied).toHaveBeenCalledExactlyOnceWith(
      '已在本机剪贴板',
      'wire-run-current',
    );
    expect(desktopNotifications.showDeliveryBlocked).not.toHaveBeenCalled();
  });

  it('目标超时未取走正文且原生层未确认复制时，仍复制全文并通知用户', async () => {
    nativeHelper.insertText.mockResolvedValueOnce({
      inserted: false,
      reason: 'paste_not_consumed',
    });

    await expect(deliver('手动粘贴的正文')).resolves.toEqual({
      outcome: 'clipboard',
      reason: 'injection-failed',
    });
    expect(clipboard.writeText).toHaveBeenCalledExactlyOnceWith('手动粘贴的正文');
    expect(desktopNotifications.showDeliveryCopied).toHaveBeenCalledOnce();
    expect(desktopNotifications.showDeliveryBlocked).not.toHaveBeenCalled();
  });

  it('关闭交互提示音后不播放，交付和可见回执仍正常完成', async () => {
    settings.interactionSounds = false;

    const result = await deliver('安静写入');

    expect(result).toEqual({ outcome: 'inserted' });
    expect(nativeHelper.insertText).toHaveBeenCalledWith('安静写入', {
      ...(process.platform === 'darwin'
        ? { expectedAppPid: 42_424_242, expectedTargetId: 'target-start' }
        : {}),
      captureObservationTarget: true,
    });
    expect(windowManager.send.mock.calls.some(([, channel]) => channel === 'feedback:sound')).toBe(
      false,
    );
  });

  it('交付进行中拒绝第二份正文：并发拒收也是交付终态，落失败历史并给常驻回执', async () => {
    const first = deliver('只交付一次');
    const second = deliver('不应覆盖', { runId: 'run-next', serverRunId: 'wire-run-next' });
    await vi.advanceTimersByTimeAsync(200);

    await expect(first).resolves.toEqual({ outcome: 'inserted' });
    await expect(second).resolves.toEqual({
      outcome: 'blocked',
      reason: 'delivery-in-flight',
      historyStored: true,
    });
    expect(nativeHelper.insertText).toHaveBeenCalledOnce();
    expect(nativeHelper.insertText).toHaveBeenCalledWith('只交付一次', {
      ...(process.platform === 'darwin'
        ? { expectedAppPid: 42_424_242, expectedTargetId: 'target-start' }
        : {}),
      captureObservationTarget: true,
    });
    // The second main text has no editing area to return to: only the failure history can be recorded, and replication is provided by a permanent notification system.
    expect(historyStore.append).toHaveBeenCalledTimes(2);
    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'wire-run-next', status: 'failed', text: '不应覆盖' }),
    );
    expect(desktopNotifications.showDeliveryBlocked).toHaveBeenCalledWith(
      '不应覆盖',
      'wire-run-next',
    );
  });
});

/**
 * Writing to the own window: When Pressay is the front-end, the results of oral narration and translation are written.
 * The main process inserts the editable text box into the own window that holds the focus; if any loop does not hold, it returns to the copy reserve without losing any text.
 */
describe('自家窗口里的可编辑文字框', () => {
  const pressayFocusRaw = {
    appName: 'Pressay',
    appBundleId: 'ai.pressay.desktop',
    appPid: process.pid,
  };

  function focusHub(verdict: unknown = 'editable'): FakeTextWindow {
    const ipc = new EventEmitter();
    const window: FakeTextWindow = {
      isFocused: () => true,
      isDestroyed: () => false,
      webContents: {
        mainFrame: {
          ipc,
          send: vi.fn((_channel: string, requestId: number, _length: number) => {
            ipc.emit(EDITABLE_FOCUS_PROBE_REPLY, {}, requestId, verdict);
          }),
        },
        insertText: vi.fn(async (_text: string) => undefined),
      },
    };
    setHubWindow(window);
    return window;
  }

  beforeEach(() => {
    // Leading window not present: Only Hub may have the focus. The oral command was initiated from the own window without freezing the target.
    setOnboardingWindow(null);
    controller.session = { runId: 'run-current', target: null, boundAt: Date.now() };
    nativeHelper.focusContext.mockResolvedValue(pressayFocusRaw);
  });

  function expectCopiedFallback(text: string, result: DeliveryResult): void {
    expect(result).toEqual({ outcome: 'clipboard', reason: 'pressay-surface', nonEditable: true });
    expect(clipboard.writeText).toHaveBeenCalledWith(text);
    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 'copied', text }),
    );
    expect(desktopNotifications.showDeliveryCopied).toHaveBeenCalledOnce();
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
  }

  it.each(['dictation', 'translation'] as const)(
    '焦点是可编辑文字框：%s 成果插到光标处，历史记 inserted，不经辅助功能与剪贴板',
    async (inputMode) => {
      const hub = focusHub();

      const result = await deliver('写进反馈框的字。', { inputMode });

      expect(result).toEqual({ outcome: 'inserted' });
      expect(hub.webContents.insertText).toHaveBeenCalledExactlyOnceWith('写进反馈框的字。');
      expect(nativeHelper.insertText).not.toHaveBeenCalled();
      expect(clipboard.writeText).not.toHaveBeenCalled();
      expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ status: 'inserted', text: '写进反馈框的字。' }),
      );
      expect(desktopNotifications.showDeliveryCopied).not.toHaveBeenCalled();
      // No observable host input boxes in the own window: neither the learning observation window is opened, nor does it display "needs processing".
      expect(dictionaryObservation.open).not.toHaveBeenCalled();
      expect(windowManager.send).not.toHaveBeenCalledWith(
        'audio',
        'feedback:sound',
        'attention-required',
      );
    },
  );

  it('焦点探测请求只携带关联 ID 和成果长度', async () => {
    const hub = focusHub();
    const text = '仅用于长度校验的成果';

    await deliver(text);

    expect(hub.webContents.mainFrame.send).toHaveBeenCalledExactlyOnceWith(
      EDITABLE_FOCUS_PROBE_REQUEST,
      expect.any(Number),
      text.length,
    );
    expect(hub.webContents.mainFrame.ipc.listenerCount(EDITABLE_FOCUS_PROBE_REPLY)).toBe(0);
  });

  it.each(['not-editable', 'over-limit', null, 42])(
    '焦点元素写不进去（判定=%s）：走复制后备，不丢字',
    async (verdict) => {
      const hub = focusHub(verdict);

      expectCopiedFallback('顺稿文本。', await deliver('顺稿文本。'));

      expect(hub.webContents.insertText).not.toHaveBeenCalled();
    },
  );

  it('没有自家窗口持有焦点：走复制后备，不问页面', async () => {
    const hub = focusHub();
    hub.isFocused = () => false;

    expectCopiedFallback('顺稿文本。', await deliver('顺稿文本。'));

    expect(hub.webContents.mainFrame.send).not.toHaveBeenCalled();
    expect(hub.webContents.insertText).not.toHaveBeenCalled();
  });

  it('自家窗口都不在场：走复制后备', async () => {
    expectCopiedFallback('顺稿文本。', await deliver('顺稿文本。'));
  });

  it('判定期间窗口失焦或销毁：不写，走复制后备', async () => {
    const hub = focusHub();
    hub.webContents.mainFrame.send.mockImplementationOnce((_channel, requestId) => {
      hub.isDestroyed = () => true;
      hub.webContents.mainFrame.ipc.emit(EDITABLE_FOCUS_PROBE_REPLY, {}, requestId, 'editable');
    });

    expectCopiedFallback('顺稿文本。', await deliver('顺稿文本。'));

    expect(hub.webContents.insertText).not.toHaveBeenCalled();
  });

  it('页面判定抛错或迟迟不答：走复制后备', async () => {
    const hub = focusHub();
    hub.webContents.mainFrame.send.mockImplementationOnce(() => {
      throw new Error('render frame was disposed');
    });
    expectCopiedFallback('第一段。', await deliver('第一段。'));

    vi.clearAllMocks();
    const frame = hub.webContents.mainFrame;
    frame.send.mockImplementationOnce((_channel, requestId) => {
      frame.ipc.emit(EDITABLE_FOCUS_PROBE_REPLY, {}, requestId - 1, 'editable');
    });
    const pending = deliver('第二段。');
    await vi.advanceTimersByTimeAsync(1_500);
    expectCopiedFallback('第二段。', await pending);
    expect(frame.ipc.listenerCount(EDITABLE_FOCUS_PROBE_REPLY)).toBe(0);

    expect(hub.webContents.insertText).not.toHaveBeenCalled();
  });

  it('insertText 抛错：走复制后备，不丢字', async () => {
    const hub = focusHub();
    hub.webContents.insertText.mockRejectedValueOnce(new Error('webContents destroyed'));

    expectCopiedFallback('顺稿文本。', await deliver('顺稿文本。'));

    expect(hub.webContents.insertText).toHaveBeenCalledExactlyOnceWith('顺稿文本。');
    expect(windowManager.send).toHaveBeenCalledWith(
      'audio',
      'feedback:sound',
      'attention-required',
    );
  });

  it.each([
    ['改写选区', { inputMode: 'command', selection: '原文', instruction: '改短' }],
    ['帮我写', { inputMode: 'command', delivery: 'insert' }],
  ] as const)('指令模式（%s）不走自家窗口写入：结果照旧复制并通知', async (_label, overrides) => {
    const hub = focusHub();

    const result = await deliver('改写后的文字。', overrides as Partial<RunOutcome>);

    expect(result).toEqual({ outcome: 'clipboard', reason: 'pressay-surface', nonEditable: true });
    expect(hub.webContents.mainFrame.send).not.toHaveBeenCalled();
    expect(hub.webContents.insertText).not.toHaveBeenCalled();
    expect(clipboard.writeText).toHaveBeenCalledWith('改写后的文字。');
  });

  it('练习 run 不走自家窗口写入：成果仍只经引导窗写回练习框', async () => {
    const hub = focusHub();
    setOnboardingWindow({ isFocused: () => true });
    controller.practice.run = {
      runId: 'run-current',
      practiceId: 'practice-test',
      target: 'editable',
    };
    controller.state = activeState({ phase: 'refining' });

    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '练习原文',
      refinedText: '练习成果。',
      durationMs: 1_200,
      detectedLanguage: 'zh',
      wordCount: 4,
    });
    await flushPromises();

    expect(hub.webContents.mainFrame.send).not.toHaveBeenCalled();
    expect(hub.webContents.insertText).not.toHaveBeenCalled();
    expect(windowManager.send).toHaveBeenCalledWith(
      'onboarding',
      'onboarding:practice-result',
      expect.objectContaining({ refinedText: '练习成果。', destination: 'field' }),
    );

    // The results of the run do not get recorded in the own window, even if they are delivered to the delivery portal.
    controller.practice.run = {
      runId: 'run-current',
      practiceId: 'practice-test',
      target: 'editable',
    };
    controller.state = activeState();
    await deliver('练习成果。');

    expect(hub.webContents.insertText).not.toHaveBeenCalled();
  });

  it('成功与失败的日志、诊断都不含成果正文，属性全部活过脱敏器', async () => {
    const hub = focusHub();
    await deliver('绝不能进日志的成果');
    hub.webContents.insertText.mockRejectedValueOnce(new Error('绝不能进日志的成果'));
    await deliver('绝不能进日志的成果');

    expect(JSON.stringify([logger.log.mock.calls, logger.event.mock.calls])).not.toContain(
      '绝不能进日志的成果',
    );
    const injections = (
      logger.event.mock.calls as unknown as [
        string,
        { eventName: string; operationId?: string; attrs?: Record<string, unknown> },
      ][]
    )
      .map(([, event]) => event)
      .filter((event) => event.eventName === 'voice.delivery.injection');

    expect(injections.map((event) => event.attrs)).toEqual([
      { 'voice.injection_outcome': 'injected', 'voice.injection_reader_app': 'pressay' },
      {
        'voice.injection_outcome': 'failed',
        'voice.injection_reader_app': 'pressay',
        'voice.injection_reason': 'insert-failed',
      },
    ]);
    for (const event of injections) {
      expect(event.operationId).toBe('run-current');
      expect(Object.keys(sanitizeDevlogAttributes(event.attrs ?? {}) ?? {}).sort()).toEqual(
        Object.keys(event.attrs ?? {}).sort(),
      );
    }
  });
});

/**
 * Delivery Diagnosis: Pre-check snapshots, injection results, and final state judgments must be recorded as available for diagnosis.
 * "Available" has two levels: it can only be concatenated into a timeline during this run; the attribute names are only discarded as empty shells if they fall into the masking word list.
 */
describe('交付诊断', () => {
  interface LoggedEvent {
    readonly eventName: string;
    readonly operationId?: string;
    readonly decision?: string;
    readonly decisionReason?: string;
    readonly attrs?: Record<string, unknown>;
  }

  function eventsNamed(name: string): LoggedEvent[] {
    return (logger.event.mock.calls as unknown as [string, LoggedEvent][])
      .map(([, event]) => event)
      .filter((event) => event.eventName === name);
  }

  function expectAttributesSurviveRedaction(event: LoggedEvent | undefined): void {
    const attrs = event?.attrs ?? {};
    expect(Object.keys(sanitizeDevlogAttributes(attrs) ?? {}).sort()).toEqual(
      Object.keys(attrs).sort(),
    );
  }

  it('预检、注入与终态都挂在本次 run 上，属性全部活过脱敏器', async () => {
    nativeHelper.insertText.mockResolvedValueOnce({
      inserted: true,
      reason: null,
      precheckMs: 3,
      readWaitMs: 262,
      readerApp: 'claude',
      skippedReaderApp: 'msrdc',
      renderFailures: 1,
      renderError: 1418,
    } as never);
    await deliver('写进去的字');
    // "Complete the audio before displaying the screen" can be distinguished by these two paragraphs: whether the security check is slow, or whether the target text is read slowly; the reader should distinguish between the target program and the bypass program.
    // The submission failed (1418: The reading session has ended). It was delivered after retries, with the number of retries and error code recorded in the disk.
    expect(eventsNamed('voice.delivery.injection')[0]?.attrs).toMatchObject({
      'voice.injection_outcome': 'paste_read',
      'voice.injection_precheck_ms': 3,
      'voice.injection_read_wait_ms': 262,
      'voice.injection_reader_app': 'claude',
      'voice.injection_skipped_reader_app': 'msrdc',
      'voice.injection_render_failure_count': 1,
      'voice.injection_render_win32_status_code': 1418,
    });

    for (const name of [
      'voice.delivery.preflight',
      'voice.delivery.injection',
      'voice.delivery.completed',
    ]) {
      const [event] = eventsNamed(name);
      expect(event).toMatchObject({ operationId: 'run-current' });
      expectAttributesSurviveRedaction(event);
    }

    expect(eventsNamed('voice.delivery.preflight')[0]?.attrs).toEqual({
      'voice.delivery_frontmost_app': 'com.example.start',
      'voice.delivery_block_reason': 'none',
      'voice.delivery_frozen_app': 'com.example.start',
      'voice.is_target_editable': true,
    });
  });

  it.each([
    ['aborted', () => voiceRunController.handleGlobalEscape()],
    ['voided', () => voiceRunController.voidActiveWorkForAuthChange()],
  ] as const)('没有结局的交付记下退出原因：%s', async (cause, interrupt) => {
    controller.state = activeState({ phase: 'refining' });
    let completeFocus!: (value: typeof startFocusRaw) => void;
    nativeHelper.focusContext.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeFocus = resolve;
        }),
    );
    const pending = deliver('预检还没回来');

    interrupt();
    completeFocus(startFocusRaw);

    await expect(pending).resolves.toEqual({ outcome: 'aborted' });
    await flushPromises();
    const [completed] = eventsNamed('voice.delivery.completed');

    expect(completed).toMatchObject({
      operationId: 'run-current',
      decision: 'aborted',
      decisionReason: cause,
      attrs: { 'voice.delivery_reason': cause },
    });
    expectAttributesSurviveRedaction(completed);
  });

  it('交付中被忽略的迟到失败留痕并挂到本次 run 上', async () => {
    controller.state = activeState({ phase: 'refining' });
    let completeFocus!: (value: typeof startFocusRaw) => void;
    nativeHelper.focusContext.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          completeFocus = resolve;
        }),
    );
    const pending = deliver('迟到失败不影响交付');

    voiceRunController.reportRendererFailure();
    completeFocus(startFocusRaw);

    await expect(pending).resolves.toEqual({ outcome: 'inserted' });
    const [ignored] = eventsNamed('voice.run.failure_ignored');

    expect(ignored).toMatchObject({
      operationId: 'run-current',
      decisionReason: 'delivery-in-flight',
    });
    expectAttributesSurviveRedaction(ignored);
  });

  it('历史没落下时留痕并挂到本次 run 上', async () => {
    controller.ownerGuard = { ownerId: 'owner-test', valid: () => false };

    await deliver('账户代次已变');

    expect(historyStore.append).not.toHaveBeenCalled();
    const [skipped] = eventsNamed('voice.history.skipped');

    expect(skipped).toMatchObject({
      operationId: 'run-current',
      decisionReason: 'owner-changed',
      attrs: { 'history.status': 'inserted', 'history.skip_reason': 'owner-changed' },
    });
    expectAttributesSurviveRedaction(skipped);
  });
});

describe('历史字数', () => {
  it('终态把服务端字数原样带进历史', async () => {
    // Server-side text is stored as is and not recalculated on the local machine.
    await deliver('顺稿文本。', { wordCount: 42 });
    await flushPromises();

    expect(historyStore.append).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'inserted', text: '顺稿文本。', wordCount: 42 }),
    );
  });
});

describe('交付计时：客户端交付计时', () => {
  it('renderer 时钟原点偏移数分钟时，分段仍由同进程时长计算', async () => {
    let clock = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    voiceRunController.arm();
    voiceRunController.tap();
    clock = 500;
    const shiftedOrigin = performance.timeOrigin - 4_029_266;
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '测试',
      refinedText: '结果',
      durationMs: 1000,
      detectedLanguage: 'zh',
      wordCount: 2,
      stopSentToFinalReceivedMs: 250,
      asrFinishedAt: shiftedOrigin + 150,
      stopSentAt: shiftedOrigin + 200,
      finalReceivedAt: shiftedOrigin + 450,
    });
    nativeHelper.insertText.mockImplementationOnce(async () => {
      clock = 600;
      return { inserted: true, reason: null };
    });
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        stopKeyToDeliveryMs: 500,
        stopKeyToAsrFinishedMs: 100,
        asrFinishedToStopSentMs: 50,
        finalReceivedToDeliveryMs: 100,
      }),
    );
  });

  it.each(['inserted', 'clipboard', 'failed'] as const)(
    '编辑区 %s 在交付动作完成时冻结，不计历史写入及上报等待',
    async (kind) => {
      let clock = 100;
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
      voiceRunController.arm(); // End key pressed during recording
      clock = 130;
      voiceRunController.tap();
      clock = 500;
      nativeHelper.insertText.mockImplementationOnce(async () => {
        clock = 600;
        return { inserted: kind === 'inserted', reason: null };
      });
      if (kind !== 'inserted')
        clipboard.writeText.mockImplementationOnce(() => {
          clock = 700;
          if (kind === 'failed') throw new Error('clipboard');
        });
      historyStore.append.mockImplementationOnce(() => {
        clock = 900;
        return true;
      });
      voiceRunController.reportResult({
        runId: 'run-current',
        serverRunId: 'wire-run-current',
        transcript: '测试',
        refinedText: '结果',
        durationMs: 1000,
        detectedLanguage: 'zh',
        wordCount: 2,
        stopSentToFinalReceivedMs: 250,
        asrFinishedAt: performance.timeOrigin + 150,
        stopSentAt: performance.timeOrigin + 200,
        finalReceivedAt: performance.timeOrigin + 450,
      });
      await flushPromises();

      expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
        'access-token',
        expect.objectContaining({
          stopKeyToDeliveryMs: kind === 'inserted' ? 500 : 600,
          stopSentToFinalReceivedMs: 250,
          stopKeyToStopSentMs: 150,
          finalReceivedToDeliveryMs: kind === 'inserted' ? 100 : 200,
          stopKeyToAsrFinishedMs: 100,
          asrFinishedToStopSentMs: 50,
          serverRunId: 'wire-run-current',
        }),
      );
    },
  );

  it('非编辑区等到窗口可见才上报，包含通知显示等待', async () => {
    onPlatform('darwin');
    let clock = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    voiceRunController.arm();
    voiceRunController.tap();
    nativeHelper.focusContext.mockResolvedValueOnce({ ...startFocusRaw, editable: false });
    nativeHelper.insertText.mockResolvedValueOnce({ inserted: false, reason: 'injection_failed' });
    desktopNotifications.showDeliveryCopied.mockReturnValueOnce('result-notice');
    let visible!: (at: number) => void;
    windowManager.whenAlertVisible.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          visible = resolve;
        }),
    );
    clock = 400;
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '测试',
      refinedText: '结果',
      durationMs: 1000,
      detectedLanguage: 'zh',
      wordCount: 2,
      stopSentToFinalReceivedMs: 250,
      stopSentAt: performance.timeOrigin + 100,
      finalReceivedAt: performance.timeOrigin + 350,
    });
    await flushPromises();

    expect(apiClient.recordClientEvent).not.toHaveBeenCalled();
    visible(800);
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        stopKeyToDeliveryMs: 700,
        stopKeyToStopSentMs: 50,
        finalReceivedToDeliveryMs: 400,
      }),
    );
  });

  it.each([undefined, NaN, Infinity])(
    '缺少或非法 IPC 时刻保持未知，不由总差值反推：%s',
    async (at) => {
      let clock = 100;
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
      voiceRunController.arm();
      voiceRunController.tap();
      clock = 500;
      voiceRunController.reportResult({
        runId: 'run-current',
        serverRunId: 'wire-run-current',
        transcript: '测试',
        refinedText: '结果',
        durationMs: 1000,
        detectedLanguage: 'zh',
        wordCount: 2,
        stopSentToFinalReceivedMs: 250,
        stopSentAt: at,
        finalReceivedAt: at,
        asrFinishedAt: at,
      });
      await flushPromises();

      expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
        'access-token',
        expect.objectContaining({
          stopKeyToStopSentMs: null,
          finalReceivedToDeliveryMs: null,
          stopKeyToAsrFinishedMs: null,
          asrFinishedToStopSentMs: null,
        }),
      );
      const body = apiClient.recordClientEvent.mock.calls[0]?.[1];

      expect(body).not.toHaveProperty('stopSentAt');
      expect(body).not.toHaveProperty('finalReceivedAt');
      expect(body).not.toHaveProperty('asrFinishedAt');
    },
  );

  it.each(['run_cancelled', 'run_failed', 'run_empty'] as const)(
    '%s 保留独立 ASR 完成里程碑，未完成时保持未知',
    async (name) => {
      let clock = 100;
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
      voiceRunController.arm();
      voiceRunController.tap();
      clock = 300;
      voiceRunController.reportAsrFinished('run-current');
      clock = 500;
      if (name === 'run_cancelled') voiceRunController.handleGlobalEscape();
      else
        voiceRunController.reportFailure(
          'run-current',
          '终止',
          false,
          name === 'run_empty' ? 'no_speech_detected' : 'upstream_unavailable',
        );
      await flushPromises();

      expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
        'access-token',
        expect.objectContaining({
          name,
          stopKeyToDeliveryMs: 400,
          stopKeyToAsrFinishedMs: 200,
          stopKeyToStopSentMs: null,
          asrFinishedToStopSentMs: null,
          finalReceivedToDeliveryMs: null,
        }),
      );
      clock = 600;
      voiceRunController.reportAsrFinished('run-current');

      expect(controller.finalTiming?.asrFinishedAt).toBe(300);
    },
  );

  it.each(['run_cancelled', 'run_failed', 'run_empty'] as const)(
    '%s 未完成 ASR 不虚构计时',
    async (name) => {
      voiceRunController.arm();
      voiceRunController.tap();
      voiceRunController.reportAsrFinished('stale-run');
      if (name === 'run_cancelled') voiceRunController.handleGlobalEscape();
      else
        voiceRunController.reportFailure(
          'run-current',
          '终止',
          false,
          name === 'run_empty' ? 'no_speech_detected' : 'upstream_unavailable',
        );
      await flushPromises();

      expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
        'access-token',
        expect.objectContaining({
          name,
          stopKeyToAsrFinishedMs: null,
        }),
      );
    },
  );

  it('正常结果未附带计时时仍保留已收到的 ASR 里程碑', async () => {
    let clock = 100;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    voiceRunController.arm();
    voiceRunController.tap();
    clock = 300;
    voiceRunController.reportAsrFinished('run-current');
    clock = 500;
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '测试',
      refinedText: '结果',
      durationMs: 1000,
      detectedLanguage: 'zh',
      wordCount: 2,
    });
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        stopKeyToAsrFinishedMs: 200,
        asrFinishedToStopSentMs: null,
      }),
    );
  });

  it('未按结束键的 ASR 完成不生成尾批延迟，新 run 清空里程碑', async () => {
    voiceRunController.reportAsrFinished('run-current');
    voiceRunController.handleGlobalEscape();
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({
        name: 'run_cancelled',
        stopKeyToAsrFinishedMs: null,
      }),
    );
    controller.state = idleState();
    voiceRunController.arm();

    expect(controller.finalTiming).toBeNull();
  });

  it.each([
    { scenario: '尚未按下结束快捷键', pressStopKey: false, elapsedFromStopMs: null },
    { scenario: '在第 100 毫秒按下结束快捷键', pressStopKey: true, elapsedFromStopMs: 400 },
  ])(
    '$scenario时第 500 毫秒失败，按本轮是否按键记录交付耗时',
    async ({ pressStopKey, elapsedFromStopMs }) => {
      let clock = 100;
      vi.spyOn(performance, 'now').mockImplementation(() => clock);
      if (pressStopKey) {
        voiceRunController.arm();
        voiceRunController.tap();
      }

      clock = 500;
      voiceRunController.reportFailure('run-current', '失败', true, 'upstream_unavailable');
      await flushPromises();

      expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
        'access-token',
        expect.objectContaining({
          name: 'run_failed',
          stopKeyToDeliveryMs: elapsedFromStopMs,
        }),
      );
    },
  );

  it('自动停止没有快捷键计时', async () => {
    voiceRunController.stop();
    voiceRunController.reportFailure('run-current', '失败', true, 'upstream_unavailable');
    await flushPromises();

    expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
      'access-token',
      expect.objectContaining({ stopKeyToDeliveryMs: null }),
    );
  });
});

it('交付计时：取消与新 run 不会借用上一轮的结束按键', async () => {
  voiceRunController.handleGlobalEscape();
  await flushPromises();

  expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
    'access-token',
    expect.objectContaining({ name: 'run_cancelled', stopKeyToDeliveryMs: null }),
  );
  controller.deliveryTiming = { runId: 'old-run', pressedAt: 1, completedAt: 100 };
  controller.state = idleState();
  voiceRunController.arm();

  expect(controller.deliveryTiming).toBeNull();
});

it('交付计时：可写练习在 DOM 完成回执前不上报耗时', async () => {
  let clock = 50;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  controller.practice.run = {
    runId: 'run-current',
    practiceId: 'practice-test',
    target: 'editable',
  };
  voiceRunController.arm();
  voiceRunController.tap();
  clock = 300;
  voiceRunController.reportResult({
    runId: 'run-current',
    serverRunId: 'wire-run-current',
    transcript: '测试',
    refinedText: '结果',
    durationMs: 1000,
    detectedLanguage: 'zh',
    wordCount: 2,
    stopSentToFinalReceivedMs: 250,
  });
  await flushPromises();

  expect(apiClient.recordClientEvent).not.toHaveBeenCalled();
  voiceRunController.reportPracticeDelivered('wrong-run');
  await flushPromises();

  expect(apiClient.recordClientEvent).not.toHaveBeenCalled();
  expect(recordingStore.remove).not.toHaveBeenCalled();
  clock = 700;
  voiceRunController.reportPracticeDelivered('run-current');
  await flushPromises();

  expect(apiClient.recordClientEvent).toHaveBeenCalledWith(
    'access-token',
    expect.objectContaining({ stopKeyToDeliveryMs: 650 }),
  );
  expect(recordingStore.remove).not.toHaveBeenCalled();
});

/**
 * Oral context archived:
 * Writing historical records involves capturing the context of the last iteration sent to the model (including any supplementary changes made in the process); no instructions are written, and they will not be carried over to the next iteration.
 */
describe('口述上下文入历史', () => {
  const SENT = {
    input: { before: '初始输入' },
    visibleText: '星澜项目',
    relatedBefore: '周围文字',
  };

  /** Obtain the actual path: Start with initial input, then supplement once; return to runId, and run pauses in preparation. */
  async function dictateWithContext(): Promise<string> {
    controller.state = idleState();
    controller.session = null;
    nativeHelper.dictationContext.mockResolvedValueOnce({ input: { before: '初始输入' } });
    voiceRunController.arm();
    await flushPromises();
    await voiceRunController.start();
    const runId = voiceRunController.getState().runId!;
    nativeHelper.dictationContext
      .mockResolvedValueOnce({ visibleText: '星澜项目' })
      .mockResolvedValueOnce({ relatedBefore: '周围文字' })
      .mockResolvedValueOnce(null);
    await voiceRunController.supplementContext(runId);
    controller.state = activeState({ phase: 'refining', runId });
    return runId;
  }

  function finalResult(runId: string) {
    return {
      runId,
      serverRunId: `wire-${runId}`,
      transcript: '明天开会',
      refinedText: '明天开会。',
      durationMs: 800,
      detectedLanguage: 'zh',
      wordCount: 4,
    };
  }

  it('成功交付的行带上下文且含中途补充，上下文不进任何日志', async () => {
    const runId = await dictateWithContext();
    voiceRunController.reportResult(finalResult(runId));
    await flushPromises();
    await flushPromises();

    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: 'inserted',
        text: '明天开会。',
        context: expect.objectContaining({ _encrypted: true }),
      }),
    );
    expect(
      readContext((historyStore.append.mock.calls[0]?.[0] as { context: unknown }).context),
    ).toEqual(SENT);
    expect(JSON.stringify([logger.log.mock.calls, logger.event.mock.calls])).not.toMatch(
      /星澜项目|初始输入|周围文字/u,
    );
  });

  it('翻译任务完成后，历史记录保存可解密的原始上下文', async () => {
    const runId = await dictateWithContext();
    controller.inputMode = 'translation';
    voiceRunController.reportResult(finalResult(runId));
    await flushPromises();
    await flushPromises();

    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        inputMode: 'translation',
        context: expect.objectContaining({ _encrypted: true }),
      }),
    );
    expect(
      readContext((historyStore.append.mock.calls[0]?.[0] as { context: unknown }).context),
    ).toEqual(SENT);
  });

  it('失败保全的行带上下文：终态先清运行态，写历史当刻仍取得到', async () => {
    const runId = await dictateWithContext();
    voiceRunController.reportRecovery(recovery({ runId, serverRunId: `wire-${runId}` }));
    voiceRunController.reportFailure(
      runId,
      'connection lost after partial text',
      true,
      'upstream_unavailable',
    );
    await flushPromises();

    expect(controller.context).toBeNull();
    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: 'closed',
        text: '已经形成的文字。',
        context: expect.objectContaining({ _encrypted: true }),
      }),
    );
    expect(
      readContext((historyStore.append.mock.calls[0]?.[0] as { context: unknown }).context),
    ).toEqual(SENT);
  });

  it('中止保全的行带上下文，结算后不留快照', async () => {
    const runId = await dictateWithContext();
    voiceRunController.reportRecovery(recovery({ runId, serverRunId: `wire-${runId}` }));
    voiceRunController.abortActiveTasks();

    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: 'closed',
        text: '已经形成的文字。',
        context: expect.objectContaining({ _encrypted: true }),
      }),
    );
    expect(
      readContext((historyStore.append.mock.calls[0]?.[0] as { context: unknown }).context),
    ).toEqual(SENT);
    expect(controller.sentContext).toBeNull();
  });

  it('空终稿只剩原始转录时封存的行带上下文', async () => {
    const runId = await dictateWithContext();
    voiceRunController.reportResult({ ...finalResult(runId), refinedText: '' });
    await flushPromises();

    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: 'closed',
        text: '明天开会',
        context: expect.objectContaining({ _encrypted: true }),
      }),
    );
    expect(
      readContext((historyStore.append.mock.calls[0]?.[0] as { context: unknown }).context),
    ).toEqual(SENT);
  });

  it('本轮没有取得任何上下文时不写该字段', async () => {
    controller.state = idleState();
    controller.session = null;
    voiceRunController.arm();
    await flushPromises();
    await voiceRunController.start();
    const runId = voiceRunController.getState().runId!;
    await voiceRunController.supplementContext(runId);
    controller.state = activeState({ phase: 'refining', runId });
    voiceRunController.reportResult(finalResult(runId));
    await flushPromises();
    await flushPromises();

    expect(historyStore.append).toHaveBeenCalledOnce();
    expect(historyStore.append.mock.calls[0]?.[0]).not.toHaveProperty('context');
  });

  it('指令行不带上下文，即使本轮留有快照', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.inputMode = 'command';
    controller.selection = '原来的句子';
    controller.sentContext = { runId: 'run-current', context: SENT };
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '翻译成英文',
      refinedText: '翻译成英文',
      durationMs: 1_500,
      detectedLanguage: 'zh',
      wordCount: 4,
      purpose: 'dictation',
    });
    await flushPromises();
    await flushPromises();

    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ mode: 'command' }),
    );
    expect(historyStore.append.mock.calls[0]?.[0]).not.toHaveProperty('context');
  });

  it('上一轮的上下文不串到下一轮的历史行', async () => {
    const first = await dictateWithContext();
    voiceRunController.reportResult(finalResult(first));
    await flushPromises();
    await flushPromises();
    historyStore.append.mockClear();

    // Second round: nothing read; clear the snapshot from the previous round upon start.
    controller.state = idleState();
    controller.session = null;
    voiceRunController.arm();
    await flushPromises();

    expect(controller.sentContext).toBeNull();
    await voiceRunController.start();
    const second = voiceRunController.getState().runId!;

    expect(second).not.toBe(first);
    controller.state = activeState({ phase: 'refining', runId: second });
    voiceRunController.reportResult(finalResult(second));
    await flushPromises();
    await flushPromises();

    expect(historyStore.append).toHaveBeenCalledOnce();
    expect(historyStore.append.mock.calls[0]?.[0]).not.toHaveProperty('context');
  });

  it('快照只认同一条 run：别的 run 留下的上下文不写进本行', async () => {
    controller.state = activeState({ phase: 'refining' });
    controller.sentContext = { runId: 'run-other', context: SENT };
    voiceRunController.reportRecovery(recovery());
    voiceRunController.reportFailure(
      'run-current',
      'connection lost',
      true,
      'upstream_unavailable',
    );
    await flushPromises();

    expect(historyStore.append).toHaveBeenCalledOnce();
    expect(historyStore.append.mock.calls[0]?.[0]).not.toHaveProperty('context');
  });
});

/**
 * Oral text is now historical.
 * At the moment of writing the historical record, the ASR raw transcription of this run is also written into `transcript`; if it is not available, then this field will not exist.
 */
describe('口述原文入历史', () => {
  const appended = (): Record<string, unknown> =>
    historyStore.append.mock.calls.at(-1)![0] as Record<string, unknown>;
  const loggedText = (): string => JSON.stringify([logger.log.mock.calls, logger.event.mock.calls]);

  it('实时口述写入成功：历史行同时保存成稿与本机累积的 ASR 原文，原文不进任何日志', async () => {
    controller.state = activeState({ phase: 'refining' });
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '嗯那个明天下午三点开会',
      refinedText: '明天下午三点开会。',
      durationMs: 3_000,
      detectedLanguage: 'zh',
      wordCount: 8,
    });
    await flushPromises();
    await flushPromises();

    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: 'inserted',
        text: '明天下午三点开会。',
        transcript: '嗯那个明天下午三点开会',
      }),
    );
    expect(loggedText()).not.toContain('嗯那个明天下午三点开会');
  });

  it('复制结束与写入、复制都失败的出口同样带原文', async () => {
    controller.state = activeState({ phase: 'refining' });
    nativeHelper.insertText.mockResolvedValueOnce({ inserted: false, reason: 'injection_failed' });
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '竞态保护原话',
      refinedText: '竞态保护。',
      durationMs: 1_000,
      detectedLanguage: 'zh',
      wordCount: 4,
    });
    await flushPromises();
    await flushPromises();

    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: 'copied',
        text: '竞态保护。',
        transcript: '竞态保护原话',
      }),
    );
  });

  it('终稿到达后被 Esc 中止：保存关闭的行带原文', async () => {
    controller.state = activeState({ phase: 'refining' });
    nativeHelper.focusContext.mockImplementationOnce(() => new Promise(() => undefined));
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '口述原文',
      refinedText: '已经收到的完整终稿。',
      durationMs: 4_200,
      detectedLanguage: 'zh',
      wordCount: 10,
    });

    expect(voiceRunController.handleGlobalEscape()).toBe(true);

    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: 'closed',
        text: '已经收到的完整终稿。',
        transcript: '口述原文',
      }),
    );
  });

  it('中途失败留文字：正文是可见文字，原文取恢复快照里的 ASR 原文', async () => {
    controller.state = activeState({ phase: 'refining' });
    voiceRunController.reportRecovery(recovery());
    voiceRunController.reportFailure(
      'run-current',
      'connection lost after partial text',
      true,
      'upstream_unavailable',
    );
    await flushPromises();

    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: 'closed',
        text: '已经形成的文字。',
        transcript: '已经说出的原文',
      }),
    );
    expect(loggedText()).not.toContain('已经说出的原文');
  });

  it('空终稿封存原始转录：正文与原文是同一段', () => {
    controller.state = activeState({ phase: 'refining' });
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '本机已经听到这段话',
      refinedText: '',
      durationMs: 900,
      detectedLanguage: 'zh',
      wordCount: 9,
      purpose: 'dictation',
    });

    expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        status: 'closed',
        text: '本机已经听到这段话',
        transcript: '本机已经听到这段话',
      }),
    );
  });

  it('指令模式：transcript 是口述指令的 ASR 原文，不是模型结果', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '原来的句子';
    nativeHelper.selectedText.mockResolvedValue('原来的句子');
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '翻译成英文',
      refinedText: '翻译成英文',
      durationMs: 1_500,
      detectedLanguage: 'zh',
      wordCount: 4,
      purpose: 'dictation',
    });
    await flushPromises();
    await flushPromises();

    await vi.waitFor(() =>
      expect(historyStore.append).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          status: 'inserted',
          mode: 'command',
          text: '改写后的文字。',
          transcript: '翻译成英文',
          command: { original: '原来的句子', instruction: '翻译成英文' },
        }),
      ),
    );
  });

  it('取不到原文就不写该字段：指令退回服务端终态文字时没有本机 ASR 原文', async () => {
    controller.state = activeState({ phase: 'refining', mode: 'command' });
    controller.selection = '原来的句子';
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: '',
      refinedText: '翻译成英文',
      durationMs: 1_500,
      detectedLanguage: 'zh',
      wordCount: 4,
      purpose: 'dictation',
    });
    await flushPromises();
    await flushPromises();

    expect(historyStore.append).toHaveBeenCalledOnce();
    expect(appended()).toMatchObject({
      mode: 'command',
      command: { original: '原来的句子', instruction: '翻译成英文' },
    });
    expect(appended()).not.toHaveProperty('transcript');
  });

  it('取不到原文就不写该字段：原文为空或只有空白时不写空串冒充', async () => {
    controller.state = activeState({ phase: 'refining' });
    voiceRunController.reportResult({
      runId: 'run-current',
      serverRunId: 'wire-run-current',
      transcript: ' \n ',
      refinedText: '只有成稿。',
      durationMs: 1_000,
      detectedLanguage: 'zh',
      wordCount: 4,
    });
    await flushPromises();
    await flushPromises();

    expect(appended()).toMatchObject({ status: 'inserted', text: '只有成稿。' });
    expect(appended()).not.toHaveProperty('transcript');

    historyStore.append.mockClear();
    controller.state = activeState({ phase: 'refining' });
    voiceRunController.reportRecovery(recovery({ rawText: '' }));
    voiceRunController.reportFailure(
      'run-current',
      'connection lost',
      true,
      'upstream_unavailable',
    );
    await flushPromises();

    expect(appended()).toMatchObject({ status: 'closed', text: '已经形成的文字。' });
    expect(appended()).not.toHaveProperty('transcript');
  });
});
