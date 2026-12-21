import {
  DEFAULT_VOICE_SHORTCUT,
  expandShortcutBindingSides,
  WINDOWS_DEFAULT_VOICE_SHORTCUT,
} from '../../shared/shortcuts.js';

import { createNativeKeyRouter } from './native-key-router.js';
import { deviceStore } from '../storage/device-store.js';
import { ShortcutEngine, type ShortcutEngineEvent } from './shortcut-engine.js';
import { nativeHelper, type NativeKeyTiming } from '../system/native-helper.js';
import { voiceRunController } from '../voice/voice-run-controller.js';

/**
 * Connect the shortcut engine to the native keystream and voice run arrangement.
 *
 * A separate file is created to ensure that `shortcut-engine.ts` remains purely logical and can be tested independently of Electron.
 * All connections to the external world are gathered here. The engine uniformly adjudicates three modes, only reporting the pressed facts;
 * What it means for the same fact to be in different conversation phases is determined by `voiceRunController`.
 */
// The module will be evaluated by ESM before running at the Profile entry point. Reading userData here is prohibited.
// Actually bound within the startShortcutRuntime boundary, read after the Profile has been applied.
const bootstrapBinding =
  process.platform === 'win32' ? WINDOWS_DEFAULT_VOICE_SHORTCUT : DEFAULT_VOICE_SHORTCUT;
export const shortcutEngine = new ShortcutEngine(
  bootstrapBinding,
  () => voiceRunController.observingShortcutDemo,
);

let syncNativePolicy: ((force?: boolean) => void) | null = null;

export function syncShortcutBindings(): void {
  const device = deviceStore.get();
  shortcutEngine.setBindings({
    dictation: device.voiceShortcut,
    ...(device.translationShortcut ? { translation: device.translationShortcut } : {}),
    ...(device.commandShortcut ? { command: device.commandShortcut } : {}),
  });
}

export function startShortcutRuntime(): void {
  // The module may be evaluated before it is ready, and the deviceStore can only read the correct file after the Profile application is launched.
  // Read the boundary again after actual wiring to avoid using the shortcut keys from the migration process.
  if (syncNativePolicy) {
    syncNativePolicy(true);
    return;
  }

  const routeKeys = createNativeKeyRouter({
    engine: shortcutEngine,
    getBinding: () =>
      [
        deviceStore.get().voiceShortcut,
        deviceStore.get().translationShortcut,
        deviceStore.get().commandShortcut,
      ].flatMap((binding) => binding ?? []),
    onGlobalEscape: () => voiceRunController.handleGlobalEscape(),
  });
  nativeHelper.on('keys', (keys: string[], timing: NativeKeyTiming) => routeKeys(keys, timing));

  let bindingSignature: string | undefined;
  syncNativePolicy = (force = false): void => {
    const device = deviceStore.get();
    const bindings = [device.voiceShortcut, device.translationShortcut, device.commandShortcut];
    // Saving onboarding progress must not reset held keys in the helper or the engine.
    const signature = JSON.stringify(bindings);
    if (!force && signature === bindingSignature) return;
    bindingSignature = signature;
    syncShortcutBindings();
    void nativeHelper.configureKeyMonitor(
      bindings.flatMap((binding) => (binding ? expandShortcutBindingSides(binding) : [])),
    );
  };
  syncNativePolicy();
  deviceStore.on('changed', () => syncNativePolicy?.());

  // After the helper restarts, the button state must be dirty, and the engine must be reset accordingly.
  // Otherwise, it may remain in a state of "thinking that it is still pressed" and never trigger again.
  nativeHelper.on('restarted', () => {
    shortcutEngine.invalidate();
    syncNativePolicy?.(true);
  });

  shortcutEngine.on('intent', (event: ShortcutEngineEvent) => {
    switch (event.type) {
      case 'arm':
        voiceRunController.arm(
          event.timing,
          event.mode ?? 'dictation',
          event.replacesExpiredCandidate,
        );
        return;
      case 'tap':
        voiceRunController.tap(event.timing, event.mode ?? 'dictation');
        return;
      case 'hint':
        voiceRunController.holdHint();
        return;
      case 'holdRelease':
        voiceRunController.holdRelease(event.timing);
        return;
      case 'discard':
        voiceRunController.discard(event.rejected === true);
        return;
    }
  });
}
