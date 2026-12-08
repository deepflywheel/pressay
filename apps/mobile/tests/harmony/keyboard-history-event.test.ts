import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The HarmonyOS keyboard runs in its own process, so a row it appends to its history log reaches the main app only
 * through a common event. Without it, rows written while Pressay stays in front (the onboarding practice) show up
 * as "transcription not finished" recordings until a trip to the background (QA F-11). Android and iOS send the
 * same `PressayKeyboardHistoryChanged` device event.
 */
const ets = path.resolve(__dirname, '../../harmony/entry/src/main/ets');
const read = (file: string) => readFileSync(path.join(ets, file), 'utf8');

describe('HarmonyOS keyboard history event', () => {
  it('announces every appended keyboard history row to the main app', () => {
    const controller = read('ime/ImeController.ts');
    const append = controller.indexOf('if (this.store.appendKeyboardHistory(ownerId, entry)) {');
    expect(append).toBeGreaterThan(0);
    expect(controller.slice(append, append + 200)).toContain('this.announceHistoryChanged();');
    expect(controller).toMatch(
      /commonEventManager\.publish\(\s*KEYBOARD_HISTORY_CHANGED_EVENT,\s*\{ bundleName: self \}/u,
    );
  });

  it('turns the common event into the shared PressayKeyboardHistoryChanged device event', () => {
    const runtime = read('pressay/PressayMobileRuntimeModule.ts');
    expect(runtime).toMatch(
      /events: \[KEYBOARD_RUN_INSERTED_EVENT, KEYBOARD_HISTORY_CHANGED_EVENT\],\s*publisherBundleName: self/u,
    );
    expect(runtime).toContain("this.emit('PressayKeyboardHistoryChanged', {});");
  });
});
