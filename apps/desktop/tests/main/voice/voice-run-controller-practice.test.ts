import { expect, it } from 'vitest';
import {
  controller,
  flushPromises,
  historyStore,
  idleState,
  nativeHelper,
  recordAppActivity,
  recordingStore,
  setOnboardingWindow,
  settings,
  setupVoiceRunControllerTest,
  voiceRunController,
  windowManager,
} from './voice-run-controller.fixture.js';

setupVoiceRunControllerTest();

it.each([
  ['dictation', 'translation'],
  ['dictation', 'command'],
  ['translation', 'dictation'],
  ['translation', 'command'],
  ['command', 'dictation'],
  ['command', 'translation'],
] as const)(
  '%s 练习先按口述前缀，松开时命中 %s，取消预录并回报实按模式，不确认、上传或交付',
  async (expected, actual) => {
    controller.state = idleState();
    voiceRunController.setOnboardingPracticeActive(true, 'editable', 'p1', expected);
    voiceRunController.arm(undefined, 'dictation');
    const runId = voiceRunController.getState().runId!;
    voiceRunController.reportCapturing(runId);
    await flushPromises();
    expect(voiceRunController.getState()).toMatchObject({ phase: 'preparing', confirmed: false });
    voiceRunController.tap(undefined, actual);
    await flushPromises();

    expect(voiceRunController.getState()).toEqual(idleState());
    expect(controller.practice.run).toBeNull();
    expect(windowManager.send).toHaveBeenCalledWith('audio', 'voice:cancel-requested');
    expect(windowManager.send).toHaveBeenCalledWith(
      'onboarding',
      'onboarding:practice-wrong-mode',
      'p1',
      actual,
    );
    expect(windowManager.openTranslationSetup).not.toHaveBeenCalled();
    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'voice:start-requested',
      expect.objectContaining({ preparing: false }),
    );
    expect(windowManager.send).not.toHaveBeenCalledWith(
      'audio',
      'voice:recording-confirmed',
      runId,
    );
    expect(recordingStore.begin).not.toHaveBeenCalled();
    expect(recordAppActivity).not.toHaveBeenCalled();
    expect(nativeHelper.insertText).not.toHaveBeenCalled();
    expect(historyStore.append).not.toHaveBeenCalled();
  },
);

it('没有翻译目标时，在口述练习直接误按翻译键，提示错键且不预录、不开设置', async () => {
  controller.state = idleState();
  voiceRunController.setOnboardingPracticeActive(true, 'editable', 'p1', 'dictation');
  voiceRunController.arm(undefined, 'translation');
  voiceRunController.tap(undefined, 'translation');
  await flushPromises();
  expect(windowManager.openTranslationSetup).not.toHaveBeenCalled();
  expect(windowManager.send).toHaveBeenCalledExactlyOnceWith(
    'onboarding',
    'onboarding:practice-wrong-mode',
    'p1',
    'translation',
  );
});

it('指令练习按下口述前缀后用 Esc 取消，不报错键，下一次正确点按仍可直接录音', async () => {
  controller.state = idleState();
  voiceRunController.setOnboardingPracticeActive(true, 'editable', 'p1', 'command');
  voiceRunController.arm();
  expect(voiceRunController.handleGlobalEscape()).toBe(true);
  expect(voiceRunController.getState()).toEqual(idleState());
  voiceRunController.arm(undefined, 'command');
  voiceRunController.tap(undefined, 'command');
  await flushPromises();
  expect(recordingStore.begin).toHaveBeenCalledExactlyOnceWith(
    expect.any(String),
    'command',
    'memory-only',
  );
  expect(windowManager.send).not.toHaveBeenCalledWith(
    'onboarding',
    'onboarding:practice-wrong-mode',
    'p1',
    expect.anything(),
  );
});

it.each(['translation', 'command'] as const)(
  '%s 练习从口述前缀补齐正确快捷键后沿用预录，录音中点按口述键只停止',
  async (mode) => {
    settings.translationLanguages = ['en-US'];
    controller.state = idleState();
    voiceRunController.setOnboardingPracticeActive(true, 'editable', 'p1', mode);
    voiceRunController.arm(undefined, 'dictation');
    const runId = voiceRunController.getState().runId!;
    voiceRunController.reportCapturing(runId);
    voiceRunController.tap(undefined, mode);
    await flushPromises();
    expect(recordingStore.begin).toHaveBeenCalledExactlyOnceWith(runId, mode, 'memory-only');
    expect(voiceRunController.getState()).toMatchObject({
      phase: 'sustained',
      inputMode: mode,
      runId,
    });
    voiceRunController.arm();
    voiceRunController.tap();
    expect(voiceRunController.getState()).toMatchObject({
      phase: 'refining',
      inputMode: mode,
      runId,
    });
    expect(windowManager.send).not.toHaveBeenCalledWith(
      'onboarding',
      'onboarding:practice-wrong-mode',
      'p1',
      expect.anything(),
    );
  },
);

it('在外部应用点按口述键，松开前回到翻译练习，仍按正常口述确认', async () => {
  controller.state = idleState();
  setOnboardingWindow({ isFocused: () => false });
  voiceRunController.setOnboardingPracticeActive(true, 'editable', 'p1', 'translation');
  voiceRunController.arm();
  setOnboardingWindow({ isFocused: () => true });
  voiceRunController.tap();
  await flushPromises();
  expect(recordAppActivity).toHaveBeenCalledWith('formal_run');
  expect(windowManager.send).not.toHaveBeenCalledWith(
    'onboarding',
    'onboarding:practice-wrong-mode',
    'p1',
    expect.anything(),
  );
});

it.each(['command', 'translation'] as const)(
  '在练习中按下 %s 后切换练习才松开，不向新页面发送提示或打开翻译设置',
  async (mode) => {
    controller.state = idleState();
    voiceRunController.setOnboardingPracticeActive(true, 'editable', 'p1', 'dictation');
    voiceRunController.arm(undefined, mode);
    voiceRunController.setOnboardingPracticeActive(false);
    voiceRunController.setOnboardingPracticeActive(true, 'editable', 'p2', 'dictation');
    voiceRunController.tap(undefined, mode);
    await flushPromises();
    expect(windowManager.openTranslationSetup).not.toHaveBeenCalled();
    expect(windowManager.send).not.toHaveBeenCalledWith(
      'onboarding',
      'onboarding:practice-wrong-mode',
      'p2',
      mode,
    );
    expect(recordingStore.begin).not.toHaveBeenCalled();
  },
);
