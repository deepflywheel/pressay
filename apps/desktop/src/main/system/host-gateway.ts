import { appendFileSync, readFileSync } from 'node:fs';

import { nativeImage, clipboard, screen, shell } from 'electron';

import { isHostNeutralRuntime } from '../runtime/runtime-profile.js';

/**
 * Host exit.
 *
 * The native helper is already a explicit boundary, but it is not the only place it interacts with the host:
 * Opening external links, writing clipboard, reading cursor position all consume the unique resources of the entire machine. These calls are scattered throughout.
 * In the IPC, menu, prompt center, and window layers, "automation does not touch the host" can only be achieved through each new call point.
 * Consciousness— sooner or later, one will miss something, and the missed item will be automatically highlighted as the browser pops up and takes the focus.
 *
 * After converging into a single door, this constraint becomes one implementation plus one guard case.
 * `tests/guards/host-boundary.test.ts` corresponds to the verification rules.
 */

const JOURNAL_ENV = 'PRESSAY_HOST_GATEWAY_JOURNAL';
const SCENARIO_ENV = 'PRESSAY_HOST_GATEWAY_SCENARIO';

/** The host-neutral scenario only affects the proxy exit, and production/development never reads it. */
function clipboardWriteFails(): boolean {
  const scenario = process.env[SCENARIO_ENV];
  if (!scenario) return false;
  try {
    const value = JSON.parse(readFileSync(scenario, 'utf8')) as Record<string, unknown>;
    return value['clipboardWriteFails'] === true;
  } catch {
    return false;
  }
}

/**
 * Host-neutral landing point.
 *
 * Recording rather than discarding: External links and copying are definable product behaviors; in the past, they were impossible in automation.
 * Triggering cannot be verified; it can only be done manually. Streaming has turned them from "untestable" to "definable with certainty".
 */
function record(kind: string, payload: Record<string, unknown>): void {
  const journal = process.env[JOURNAL_ENV];
  if (!journal) return;
  try {
    appendFileSync(journal, `${JSON.stringify({ kind, ...payload })}\n`);
  } catch {
    // Flow is evidence, not a factual source; it cannot be written into and should not change the behavior to be tested.
  }
}

/**
 * Monitor where the surface anchor point is located. null indicates that there is no mouse selection fact yet.
 * After the first selection of the screen and after the screen is switched off, the current screen is used as the default. The next polling will include the new monitor ID.
 */
let surfaceAnchorDisplayId: number | null = null;

/**
 * The system bar (MacOS Dock / Windows taskbar) is currently located at the top edge of the screen, at the bottom of the surface.
 *
 * `null` indicates absence (not physically present); `undefined` indicates that there are no facts or native layer quantities available for geometry determination.
 * At this point, return to the lower edge of the available area of the system—on most machines, the system bar is located there. First, position yourself accordingly.
 * The first frame will not be pushed into the Dock first, and will still be visible and clickable even when the helper is not available for a long time.
 * Conversely, the standby entrance will be permanently placed under the Dock.
 */
let systemBarTop: number | null | undefined;

export const hostGateway = {
  /** Hand over to the system browser or system settings panel; this will offload the front-end to another application. */
  async openExternal(url: string): Promise<void> {
    if (isHostNeutralRuntime()) {
      record('open-external', { url });
      return;
    }
    await shell.openExternal(url);
  },

  copyCommunityCode(png: string): void {
    if (typeof png !== 'string' || png.length > 65536 || !png.startsWith('data:image/png;base64,'))
      throw new Error('Invalid community image');
    if (isHostNeutralRuntime()) {
      record('clipboard-write', { format: 'image/png' });
      if (clipboardWriteFails()) throw new Error('clipboard write failed by host scenario');
      return;
    }
    const image = nativeImage.createFromDataURL(png);
    if (image.isEmpty()) throw new Error('Cannot decode community image');
    clipboard.writeImage(image);
  },

  /** Write system clipboard. The clipboard has only one copy, and when you write something, it overwrites the content that the user is currently holding. */
  writeClipboard(text: string): void {
    if (isHostNeutralRuntime()) {
      record('clipboard-write', { text });
      if (clipboardWriteFails()) throw new Error('clipboard write failed by host scenario');
      return;
    }
    clipboard.writeText(text);
  },

  /** The mouse selection screen only reads from the host's output port; the host defaults to using the main display and does not read the actual mouse. */
  cursorDisplay(): Electron.Display {
    if (isHostNeutralRuntime()) return screen.getPrimaryDisplay();
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  },

  /** Surface anchor writes the mouse selection result; reverts to the screen where the mouse was before the first fact arrives and after the screen is pulled away. */
  surfaceDisplay(): Electron.Display {
    if (isHostNeutralRuntime()) return screen.getPrimaryDisplay();
    if (surfaceAnchorDisplayId !== null) {
      const anchored = screen
        .getAllDisplays()
        .find((display) => display.id === surfaceAnchorDisplayId);
      if (anchored) return anchored;
    }
    return this.cursorDisplay();
  },

  /** Anchor polling includes the latest anchor point display; only it can be written, and reading is done through surfaceDisplay. */
  setSurfaceAnchorDisplay(displayId: number): void {
    if (isHostNeutralRuntime()) return;
    if (surfaceAnchorDisplayId !== displayId) systemBarTop = undefined;
    surfaceAnchorDisplayId = displayId;
  },

  /**
   * The system bar is currently located at the top edge of the surface on the bottom screen; null indicates absence, with the surface falling to the physical bottom.
   *
   * Host neutrality is strictly non-presence: the bottom surface stabilizes at the physical base, and the E2E landing point must not depend on
   * Test case: Where does the machine running the test place the Dock, and does it automatically hide it?
   */
  systemBarTop(): number | null {
    if (isHostNeutralRuntime()) return null;
    if (systemBarTop !== undefined) return systemBarTop;
    // No facts available: Follow the system's instructions for positioning the drop, and the entrance should be slightly higher to prevent it from being hidden in the Dock.
    const { workArea } = this.surfaceDisplay();
    return workArea.y + workArea.height;
  },

  /** The same anchored subscription includes the latest system column facts; only it can write them. */
  setSystemBarTop(top: number | null | undefined): void {
    if (isHostNeutralRuntime()) return;
    systemBarTop = top;
  },
};
