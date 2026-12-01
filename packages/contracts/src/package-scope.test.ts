import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Storage Access Control (the contract verification rules "Judgment Principles")
 * This package only accepts projections of `contracts/` — wires and persistent facts.
 * Desktop IPC, shape setting, local storage, and other non-wire facts cannot be included; create a separate package when sharing is required.
 * (Local storage fact resides in `@pressay/local-storage`).
 */
describe('contracts package scope', () => {
  it('src 顶层只允许 wire 投影目录', () => {
    const srcDir = path.dirname(fileURLToPath(import.meta.url));
    const entries = readdirSync(srcDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();

    expect(entries).toEqual(['common', 'http', 'realtime']);
  });
});
