import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { desktopArtifacts, desktopRoot } from '../../../scripts/desktop-artifacts.mjs';

vi.mock('electron', () => ({ app: { getAppPath: () => desktopRoot } }));
const { NativeHelper, helperBinaryRelativePath } =
  await import('../../../src/main/system/native-helper.js');
const binary = path.join(desktopArtifacts, ...helperBinaryRelativePath());

it('剪贴板多项多格式和空内容均可还原，新复制不被覆盖，部分格式缺失时拒绝备份', () => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'pressay-archive-'));
  try {
    const probe = path.join(temporary, 'probe');
    execFileSync(
      'xcrun',
      [
        'swiftc',
        path.join(desktopRoot, 'native/mac-helper/Sources/PasteboardArchive.swift'),
        path.join(desktopRoot, 'tests/host/macos/fixtures/pasteboard-archive.swift'),
        '-o',
        probe,
      ],
      { timeout: 60_000 },
    );
    execFileSync(probe, [], { timeout: 10_000 });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}, 90_000);

// The host gate also supports a local fallback. This fixture takes over the guest clipboard.
const inGuest = path.resolve(desktopRoot) === '/Users/admin/work/pressay-host/apps/desktop';
describe('macOS 隔离客机中原生文本框遇到远端剪贴板', () => {
  let directory: string;
  let executable: string;
  beforeAll(() => {
    directory = mkdtempSync(path.join(tmpdir(), 'pressay-remote-clipboard-'));
    executable = path.join(directory, 'target');
    const source = path.join(
      desktopRoot,
      'tests/host/macos/fixtures/remote-clipboard-target.swift',
    );
    execFileSync('xcrun', ['swiftc', source, '-o', executable], { timeout: 60_000 });
  }, 90_000);

  afterAll(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  const text = '你好🌏\n第二行';
  it.for([
    { action: '在光标处插入一次且不触碰原剪贴板', mode: '' },
    { action: '替换选区一次且不触碰原剪贴板', mode: '--replace' },
    { action: '在不满足直写条件的控件中粘贴一次并还原原剪贴板', mode: '--paste' },
    { action: '取正文前用户复制，不覆盖新内容', mode: '--copy-before' },
    { action: '取正文后用户复制，不恢复旧内容', mode: '--copy-after' },
    { action: '目标未取正文，超时仍可手动粘贴且不重复写剪贴板', mode: '--unread' },
  ])('$action', { timeout: 35_000 }, async ({ mode }, { skip }) => {
    if (!inGuest) skip('剪贴板测试仅在一次性隔离客机运行');
    const helper = new NativeHelper({ command: binary, args: [], entry: binary });
    const selected = mode === '--replace' ? '旧🦉文' : '';
    const direct = !mode || mode === '--replace';
    const target = spawn(executable, mode ? [mode] : [], { timeout: 25_000 });
    let output = '';
    let error = '';
    target.stdout.on('data', (chunk) => (output += chunk));
    target.stderr.on('data', (chunk) => (error += chunk));
    target.on('error', (cause) => (error += cause.message));
    const closed = new Promise<number | null>((resolve) => target.once('close', resolve));
    try {
      await helper.start();
      const expectedTargetId = await vi.waitFor(
        async () => {
          const context = await helper.focusContext();
          expect(context, error).toMatchObject({
            appPid: target.pid,
            editable: true,
            secure: false,
          });
          const id = context['focusTargetId'];
          if (typeof id !== 'string' || !id.startsWith(`${target.pid}:`)) {
            throw new Error('原生文本框尚未取得焦点');
          }
          expect(await helper.selectedText()).toBe(selected || null);
          return id;
        },
        { timeout: 10_000, interval: 100 },
      );
      const result = await helper.insertText(text, {
        expectedTargetId,
        ...(selected ? { expectedSelection: selected } : { requireEmptySelection: true }),
      });
      target.stdin.end();
      expect(await closed, error).toBe(0);
      const inserted = mode !== '--unread' && mode !== '--copy-before';
      expect(JSON.parse(output)).toEqual({
        text: inserted ? `前🍀${text}后` : '前🍀后',
        requests: direct ? 0 : 1,
        clipboardUnchanged: direct,
        ...(mode === '--paste' ? { restored: true } : {}),
        ...(mode.startsWith('--copy-') ? { clipboard: '新复制' } : {}),
        ...(mode === '--unread' ? { clipboard: text, sameGeneration: true } : {}),
      });
      if (inserted) {
        expect(result).toMatchObject({ inserted: true, reason: null });
      } else if (mode === '--unread') {
        expect(result).toMatchObject({
          inserted: false,
          reason: 'paste_not_consumed',
          clipboardCopied: true,
        });
      } else {
        expect(result).toMatchObject({ inserted: false, reason: 'clipboard_protected' });
      }
    } finally {
      helper.stop();
      if (target.exitCode === null && target.signalCode === null) target.kill();
      await closed;
    }
  });
});
