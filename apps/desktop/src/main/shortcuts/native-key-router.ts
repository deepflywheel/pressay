import type { ShortcutBinding } from '../../shared/shortcuts.js';

import type { ShortcutEngine } from './shortcut-engine.js';
import type { NativeKeyTiming } from '../system/native-helper.js';

/**
 * Splitter for native keystreams.
 *
 * Doing one thing that an engine can't do: recognizing Esc.
 *
 * Pressay usually does not have the keyboard focus; the keydown events on the render layer that are attached to the document occur during the recording.
 * Never triggered—this is why "Record and Esc to Cancel" must work alongside the shortcut keys.
 * Reason for event tap.
 *
 * Hand gesture ending does not equal work completion: the recording period after the gesture and the preparation period after stopping.
 * The engines have all returned to idle, but the run is still ongoing, and the keyboard is in the hands of the target application. This gap...
 * Esc is preferentially passed to onGlobalEscape for termination; even if the window remains open, it is not possible to discard the candidate and leave run alone.
 * Candidates are destroyed by the engine only when there are no sessions, without changing the standby behavior.
 *
 * After canceling, it takes for all keys to be released before the forwarding function is restored. When the user presses Esc, it's likely that the other hand is still holding Fn.
 * Feed the subsequent event back to the engine, and it will immediately restart the recording as it sees that the "shortcut key is still pressed."
 * The performance is like "Pressing Esc, the recording flickered and then returned."
 */
export function createNativeKeyRouter(options: {
  engine: ShortcutEngine;
  getBinding: () => ShortcutBinding;
  /** All in-transit conversations are terminated here; does the return truly terminate something? */
  onGlobalEscape?: () => boolean;
}): (pressedKeys: readonly string[], timing?: NativeKeyTiming) => void {
  const { engine, getBinding, onGlobalEscape } = options;
  let escapeWasDown = false;
  let suppressUntilRelease = false;

  return (pressedKeys: readonly string[], timing?: NativeKeyTiming): void => {
    const escapeDown = pressedKeys.includes('Escape');
    const escapePressed = escapeDown && !escapeWasDown;
    escapeWasDown = escapeDown;

    // Users can bind the Esc key as a shortcut. In that case, it acts as a trigger key and cannot also serve as a cancel key.
    if (escapePressed && !getBinding().includes('Escape')) {
      if (onGlobalEscape?.()) {
        // The pending window may be open (the bind key is pressed, the run is ongoing). If not reset, wait for this batch of keys.
        // When released, the engine will attempt to stop a previously aborted run once more.
        engine.reset();
        suppressUntilRelease = true;
        return;
      }
      if (engine.isActive) {
        engine.handleEscape();
        suppressUntilRelease = true;
        return;
      }
    }

    if (suppressUntilRelease) {
      if (pressedKeys.length > 0) return;
      suppressUntilRelease = false;
    }

    engine.handleKeys(pressedKeys, timing);
  };
}
