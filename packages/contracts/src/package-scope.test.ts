import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import ts from 'typescript';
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

it('协议投影不调度定时任务，也不公开仅用于客户端的本地状态和同步操作', async () => {
  const api = await import('./index.js');
  const forbidden = [
    'ClientPolicySession',
    'CLIENT_POLICY_SNAPSHOT_SCHEMA',
    'mergeDictionaryPull',
    'applyDictionaryReceipt',
    'hedgeTicketRequest',
    'awaitPrimarySpeechReady',
  ];
  expect(forbidden.filter((name) => name in api)).toEqual([]);

  const root = path.dirname(fileURLToPath(import.meta.url));
  const timers: string[] = [];
  for (const file of readdirSync(root, { recursive: true })) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
    const source = ts.createSourceFile(
      file,
      readFileSync(path.join(root, file), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    );
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee;
        if (ts.isIdentifier(name) && ['setTimeout', 'setInterval'].includes(name.text))
          timers.push(file + ': ' + name.text);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  expect(timers).toEqual([]);
});
