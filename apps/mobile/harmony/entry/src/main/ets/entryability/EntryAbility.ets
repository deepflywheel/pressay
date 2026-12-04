/**
 * Copyright (c) 2025 Huawei Technologies Co., Ltd.
 *
 * This source code is licensed under the MIT license found in the
 * LICENSE file in the root directory of this source tree.
 */

import { RNAbility } from '@rnoh/react-native-openharmony';
import { AbilityConstant, Want } from '@kit.AbilityKit';
import emitter from '@ohos.events.emitter';
import { APP_FOREGROUND_EVENT_ID, BROWSER_CALLBACK_EVENT_ID } from '../pressay/PressayMobileRuntimeModule';

export default class EntryAbility extends RNAbility {
  override getPagePath() {
    return 'pages/Index';
  }

  override getRNOHWorkerScriptUrl() {
    return "entry/ets/workers/RNOHWorker.ets"
  }

  /**
   * A website login redirect (pressay:// / pressay-dev://) brings the app back to the foreground: forward the raw
   * URI to PressayMobileRuntime.
   */
  override onNewWant(want: Want, launchParam: AbilityConstant.LaunchParam): void {
    super.onNewWant(want, launchParam);
    if (want.uri) emitter.emit({ eventId: BROWSER_CALLBACK_EVENT_ID }, { data: { uri: want.uri } });
  }

  /** Website sign-in: coming back without a redirect means the user closed the page (PressayMobileRuntime). */
  override onForeground(): void {
    super.onForeground();
    emitter.emit({ eventId: APP_FOREGROUND_EVENT_ID }, { data: { foreground: true } });
  }

  override onBackground(): void {
    super.onBackground();
    emitter.emit({ eventId: APP_FOREGROUND_EVENT_ID }, { data: { foreground: false } });
  }
}
