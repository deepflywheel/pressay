import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * HarmonyOS keeps the keyboard's history in its own log, written only by the input method. Applying a shorter
 * retention must delete expired keyboard rows too, through tombstones in the app's log (the same way a single
 * delete works). Before, only the app's rows were pruned: keyboard rows were merely hidden under "don't save" and
 * came back once "forever" was chosen again.
 */
const store = readFileSync(
  path.resolve(__dirname, '../../harmony/entry/src/main/ets/pressay/PressayStore.ts'),
  'utf8',
);

describe('HarmonyOS history retention', () => {
  it('tombstones expired keyboard rows when the retention is applied', () => {
    const start = store.indexOf('pruneHistory(ownerId: string, retention: string): void {');
    expect(start).toBeGreaterThan(0);
    const prune = store.slice(start, store.indexOf('\n  }\n', start));
    expect(prune).toContain('this.readText(this.keyboardHistoryFile(ownerId))');
    expect(prune).toContain('rows.tombstones.push({ id: entry.id, deletedAt });');
    expect(prune).toContain('this.saveHistory(ownerId, rows);');
  });
});
