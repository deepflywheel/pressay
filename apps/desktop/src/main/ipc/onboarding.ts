import { ipcMain } from 'electron';

import { APP_VERSION } from '../app-version.js';
import { LATEST_PRODUCT_UPDATE_REVISION, productVersionLine } from '../../shared/product-update.js';
import { authStore } from '../account/auth-store.js';
import {
  readOnboardingSurveyEnabled,
  submitOnboardingSurveyAnswer,
} from '../onboarding/onboarding-survey.js';
import { shortcutEngine } from '../shortcuts/shortcut-runtime.js';
import { deviceStore } from '../storage/device-store.js';
import { voiceRunController } from '../voice/voice-run-controller.js';
import { windowManager } from '../windows/window-manager.js';
import type { RegisterInvokeHandler } from './register.js';

export function registerOnboardingHandlers(handle: RegisterInvokeHandler): void {
  handle('onboarding:get-survey-enabled', (event) => {
    const onboarding = windowManager.get('onboarding');
    if (!onboarding || onboarding.webContents.id !== event.sender.id) return false;
    return readOnboardingSurveyEnabled();
  });
  const clearShortcutDemo = () => voiceRunController.setOnboardingShortcutDemoActive(false);
  ipcMain.on('onboarding:set-shortcut-demo-active', (event, active: unknown) => {
    const onboarding = windowManager.get('onboarding');
    if (!onboarding || onboarding.webContents.id !== event.sender.id || typeof active !== 'boolean')
      return;
    voiceRunController.setOnboardingShortcutDemoActive(active);
    event.sender.off('destroyed', clearShortcutDemo);
    if (active) {
      shortcutEngine.observeHeldKeys();
      event.sender.once('destroyed', clearShortcutDemo);
    }
  });
  ipcMain.on('onboarding:practice-delivered', (event, runId: unknown, blocked: unknown) => {
    const onboarding = windowManager.get('onboarding');
    if (!onboarding || onboarding.webContents.id !== event.sender.id || typeof runId !== 'string')
      return;
    voiceRunController.reportPracticeDelivered(runId, blocked === true);
  });
  const clearPractice = () => voiceRunController.setOnboardingPracticeActive(false);
  ipcMain.on(
    'onboarding:set-practice-active',
    (event, active: unknown, target: unknown, practiceId: unknown, expectedMode: unknown) => {
      const onboarding = windowManager.get('onboarding');
      if (!onboarding || onboarding.webContents.id !== event.sender.id) return;
      if (
        typeof active !== 'boolean' ||
        (target !== undefined && target !== 'editable' && target !== 'readonly') ||
        (expectedMode !== undefined &&
          expectedMode !== 'dictation' &&
          expectedMode !== 'translation' &&
          expectedMode !== 'command')
      )
        return;
      if (
        active &&
        (typeof practiceId !== 'string' || practiceId.length === 0 || practiceId.length > 128)
      )
        return;
      voiceRunController.setOnboardingPracticeActive(
        active,
        target,
        typeof practiceId === 'string' ? practiceId : null,
        expectedMode,
      );
      event.sender.off('destroyed', clearPractice);
      if (active) event.sender.once('destroyed', clearPractice);
    },
  );
  // The selection for the practice box can only come from the guide window itself: it is in Pressay's window, and the accessibility feature does not read the own window.
  // Empty strings and non-string literals are considered to have no selection.
  ipcMain.on('onboarding:report-practice-selection', (event, selection: unknown) => {
    const onboarding = windowManager.get('onboarding');
    if (!onboarding || onboarding.webContents.id !== event.sender.id) return;
    voiceRunController.setOnboardingPracticeSelection(
      typeof selection === 'string' && selection.length > 0 ? selection : null,
    );
  });
  // The questionnaire answers are only submitted by guiding the form itself; the shape is re-verified by the contract package in the main process.
  ipcMain.on('onboarding:answer-survey', (event, reply: unknown) => {
    const onboarding = windowManager.get('onboarding');
    if (!onboarding || onboarding.webContents.id !== event.sender.id) return;
    void submitOnboardingSurveyAnswer(reply);
  });

  handle('windows:complete-onboarding', () => {
    voiceRunController.setOnboardingShortcutDemoActive(false);
    voiceRunController.setOnboardingPracticeActive(false);
    // Recommended completion only occurs on the language page, must be displayed first, and can be removed; no additional filling is done here.
    // Empty array saves "use product default"; parsed only when creating recognition tasks, does not modify the account language at the end.
    void authStore.updatePreferences({ onboardingCompleted: true });
    // After the new installation is completed, no update pop-up will appear; this field remains empty for old users during upgrades.
    // Therefore, you will see a summary of the current major version.
    // The guidance progress only increases or decreases within one guidance cycle; once completed, it resets to zero, and the "rerun guidance" will start from the first step.
    // Instead of being directly sent to the final page based on the previous progress.
    deviceStore.update({
      lastSeenProductUpdate: productVersionLine(APP_VERSION),
      lastSeenProductUpdateRevision: LATEST_PRODUCT_UPDATE_REVISION,
      onboardingStep: 0,
    });
    windowManager.close('onboarding');
    windowManager.openHub('/home');
    windowManager.ensureSurfaces();
  });
}
