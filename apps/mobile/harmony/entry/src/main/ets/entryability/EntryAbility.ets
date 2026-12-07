/**
 * Copyright (c) 2025 Huawei Technologies Co., Ltd.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { RNAbility } from '@rnoh/react-native-openharmony';
import { AbilityConstant, Want } from '@kit.AbilityKit';
import emitter from '@ohos.events.emitter';
import hilog from '@ohos.hilog';
import { APP_FOREGROUND_EVENT_ID, BROWSER_CALLBACK_EVENT_ID } from '../pressay/PressayMobileRuntimeModule';
import { keyboardCaptureHost } from '../pressay/KeyboardCaptureHost';
import {
  KEYBOARD_CAPTURE_ACTION,
  KEYBOARD_CAPTURE_RUN_PARAM,
  validRunId,
} from '../pressay/KeyboardCapturePolicy';

/** Longest wait for the window to reach the foreground before handing it back to the app the user was in. */
const FOREGROUND_WAIT_MS = 3000;
/** Set by the system on every want: the bundle that started this ability. */
const CALLER_BUNDLE_PARAM = 'ohos.aafwk.param.callerBundleName';

export default class EntryAbility extends RNAbility {
  private foreground = false;

  override getPagePath() {
    return 'pages/Index';
  }

  override getRNOHWorkerScriptUrl() {
    return "entry/ets/workers/RNOHWorker.ets"
  }

  override onCreate(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    super.onCreate(want, launchParam);
    this.handleKeyboardCapture(want);
  }

  /**
   * A website login redirect (pressay:// / pressay-dev://) brings the app back to the foreground: forward the raw
   * URI to PressayMobileRuntime.
   */
  override onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    super.onNewWant(want, launchParam);
    if (this.handleKeyboardCapture(want)) return;
    if (want.uri) emitter.emit({ eventId: BROWSER_CALLBACK_EVENT_ID }, { data: { uri: want.uri } });
  }

  /** Website sign-in: coming back without a redirect means the user closed the page (PressayMobileRuntime). */
  override onForeground(): void {
    this.foreground = true;
    super.onForeground();
    emitter.emit({ eventId: APP_FOREGROUND_EVENT_ID }, { data: { foreground: true } });
  }

  override onBackground(): void {
    this.foreground = false;
    super.onBackground();
    emitter.emit({ eventId: APP_FOREGROUND_EVENT_ID }, { data: { foreground: false } });
  }

  /**
   * The keyboard confirmed a dictation and asks the app to own capture (KeyboardCaptureHost). The system brings
   * this window up for the request; once capture runs it goes back to the background so the app and keyboard the
   * user was in return. If Pressay was already in front (the keyboard is used inside Pressay), it stays.
   */
  private handleKeyboardCapture(want: Want): boolean {
    if (want.action !== KEYBOARD_CAPTURE_ACTION) return false;
    // EntryAbility is exported: only Pressay's own input method may make it open the microphone.
    const caller = String(want.parameters?.[CALLER_BUNDLE_PARAM] ?? '');
    if (caller !== this.context.abilityInfo.bundleName) {
      hilog.warn(0x5052, 'PressayKeyboardCapture', 'capture request from %{public}s refused', caller);
      return true;
    }
    const runId = String(want.parameters?.[KEYBOARD_CAPTURE_RUN_PARAM] ?? '');
    if (!validRunId(runId)) return true;
    const returnToCaller = !this.foreground;
    hilog.info(0x5052, 'PressayKeyboardCapture', 'capture requested (in front: %{public}s)', String(!returnToCaller));
    void keyboardCaptureHost.start(this.context, runId).finally(() => {
      if (returnToCaller) void this.returnToCaller();
    });
    return true;
  }

  private async returnToCaller(): Promise<void> {
    const deadline = Date.now() + FOREGROUND_WAIT_MS;
    while (!this.foreground && Date.now() < deadline)
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    try {
      await this.context.moveAbilityToBackground();
    } catch (error) {
      hilog.warn(0x5052, 'PressayKeyboardCapture', 'moveAbilityToBackground failed: %{public}s', JSON.stringify(error));
    }
  }
}
