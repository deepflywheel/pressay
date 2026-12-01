import type { BrowserWindow } from 'electron';

import {
  EDITABLE_FOCUS_PROBE_REPLY,
  EDITABLE_FOCUS_PROBE_REQUEST,
} from '../../shared/ipc-channels.js';
import { windowManager, type WindowKey } from '../windows/window-manager.js';

/**
 * The editable text box in Pressay's own window.
 *
 * The accessibility feature does not read or write to its own window, so pasting the path here does not work; however, the focus element of the own page can be directly accessed by the main process.
 * This response only addresses whether "focus" refers to a readable text input and passes the result to Chromium's input pipeline.
 * Do not read the control text, and the results will not be logged in any logs.
 */

/** A self-contained window that accepts text input; capsules, notifications, audio recording, and translation settings do not have a keyboard and are not listed. */
const TEXT_WINDOW_KEYS = ['hub', 'onboarding', 'login'] as const satisfies readonly WindowKey[];

/** No delivery when the page does not respond: If timeout occurs, the detection fails and a backup delivery is performed. */
const PROBE_TIMEOUT_MS = 1_500;
let nextProbeId = 0;

export type OwnWindowProbeFailure =
  /** No window that accepts text input has focus. */
  | 'no-focused-window'
  /** The focus element is not an editable text input (including disabled, readonly, password). */
  | 'not-editable'
  /** After writing, it will exceed the maxlength of the control: The host will silently truncate it, so it's better to deliver the entire segment as a backup. */
  | 'over-limit'
  /** No responses available for the page (not fully loaded, crashed, timed out). */
  | 'probe-failed';

export type OwnWindowProbe =
  | { readonly ok: true; readonly window: BrowserWindow }
  | { readonly ok: false; readonly reason: OwnWindowProbeFailure };

function focusedTextWindow(): BrowserWindow | null {
  for (const key of TEXT_WINDOW_KEYS) {
    const window = windowManager.get(key);
    if (window && window.isFocused()) return window;
  }
  return null;
}

/** The window remains open and has focus: rechecking after each wait between detection and writing. */
export function ownWindowStillFocused(window: BrowserWindow): boolean {
  try {
    return !window.isDestroyed() && window.isFocused();
  } catch {
    return false;
  }
}

/** In the current focus window, is the focus element an editable text input that can accommodate this result? */
export async function probeOwnEditableFocus(textLength: number): Promise<OwnWindowProbe> {
  try {
    const window = focusedTextWindow();
    if (!window) return { ok: false, reason: 'no-focused-window' };

    const frame = window.webContents.mainFrame;
    const ipc = frame.ipc;
    const requestId = ++nextProbeId;
    let timer: NodeJS.Timeout | undefined;
    let onReply:
      | ((event: Electron.IpcMainEvent, id: unknown, verdict: unknown) => void)
      | undefined;
    try {
      const verdict = await new Promise<unknown>((resolve) => {
        onReply = (_event, id, reply) => {
          if (id === requestId) resolve(reply);
        };
        ipc.on(EDITABLE_FOCUS_PROBE_REPLY, onReply);
        timer = setTimeout(() => resolve(null), PROBE_TIMEOUT_MS);
        frame.send(EDITABLE_FOCUS_PROBE_REQUEST, requestId, textLength);
      });
      if (window.isDestroyed() || window.webContents.mainFrame !== frame)
        return { ok: false, reason: 'probe-failed' };
      if (verdict === 'not-editable' || verdict === 'over-limit')
        return { ok: false, reason: verdict };
      if (verdict !== 'editable') return { ok: false, reason: 'probe-failed' };
      return { ok: true, window };
    } finally {
      if (timer) clearTimeout(timer);
      if (onReply) ipc.removeListener(EDITABLE_FOCUS_PROBE_REPLY, onReply);
    }
  } catch {
    return { ok: false, reason: 'probe-failed' };
  }
}

/**
 * Insert the result at the cursor position on the window page: The same input pipeline is entered by the user, and the controlled component receives the input event as usual.
 * Return false indicates that no credentials were written, and the caller proceeds with backup delivery.
 */
export async function insertIntoOwnWindow(window: BrowserWindow, text: string): Promise<boolean> {
  try {
    if (!ownWindowStillFocused(window)) return false;
    await window.webContents.insertText(text);
    return true;
  } catch {
    return false;
  }
}
