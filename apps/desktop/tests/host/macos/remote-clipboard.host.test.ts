import { execFileSync, spawn } from 'node:child_process';
import path from 'node:path';

import { describe, expect, inject, it, vi } from 'vitest';
import { desktopArtifacts, desktopRoot } from '../../../scripts/desktop-artifacts.mjs';

vi.mock('electron', () => ({ app: { getAppPath: () => desktopRoot } }));
const { NativeHelper, helperBinaryRelativePath } =
  await import('../../../src/main/system/native-helper.js');
const binary = path.join(desktopArtifacts, ...helperBinaryRelativePath());

it('合成粘贴完整配对左 Command 状态，遇到按住的修饰键时不发送任何事件', () => {
  execFileSync(inject('hostSwiftProbes').chord, [], { timeout: 10_000 });
});

it('剪贴板多项多格式和空内容均可还原，新复制不被覆盖，部分格式缺失时拒绝备份', () => {
  execFileSync(inject('hostSwiftProbes').archive, [], { timeout: 10_000 });
}, 90_000);

// The host gate also supports a local fallback. This fixture takes over the guest clipboard.
const inGuest = path.resolve(desktopRoot) === '/Users/admin/work/pressay-host/apps/desktop';
describe('macOS 隔离客机中原生文本框遇到远端剪贴板', () => {
  const text = '你好🌏\n第二行';
  it.for([
    { action: '在光标处插入一次且不触碰原剪贴板', mode: '' },
    { action: '替换选区一次且不触碰原剪贴板', mode: '--replace' },
    {
      action: '已绑定左 Command + V 时合成粘贴不触发快捷键，写入一次并还原剪贴板',
      mode: '--paste',
    },
    { action: '取正文前用户复制，不覆盖新内容', mode: '--copy-before' },
    { action: '取正文后用户复制，不恢复旧内容', mode: '--copy-after' },
    { action: '目标未取正文，超时后普通文本首次粘贴即可使用', mode: '--unread' },
    { action: '发键后取消，保留中转项且不再发布普通复制', mode: '--cancel' },
  ])('$action', { timeout: 35_000 }, async ({ mode }, { skip }) => {
    if (!inGuest) skip('剪贴板测试仅在一次性隔离客机运行');
    const helper = new NativeHelper({ command: binary, args: [], entry: binary });
    const shortcut = vi.fn();
    const selected = mode === '--replace' ? '旧🦉文' : '';
    const direct = !mode || mode === '--replace';
    const target = spawn(inject('hostSwiftProbes').clipboard, mode ? [mode] : [], {
      timeout: 25_000,
    });
    let output = '';
    let error = '';
    target.stdout.on('data', (chunk) => (output += chunk));
    target.stderr.on('data', (chunk) => {
      error += chunk;
      if (mode === '--cancel' && error.includes('cancel-pending-paste')) helper.cancelInsertion();
    });
    target.on('error', (cause) => (error += cause.message));
    const closed = new Promise<number | null>((resolve) => target.once('close', resolve));
    try {
      await helper.start();
      if (mode === '--paste') {
        await helper.configureKeyMonitor([['LeftCommand', 'V']]);
        expect(await helper.startKeyMonitor()).toBe(true);
        helper.on('keys', shortcut);
      }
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
      if (mode === '--paste') expect(shortcut).not.toHaveBeenCalled();
      const inserted = !['--unread', '--copy-before', '--cancel'].includes(mode);
      expect(JSON.parse(output)).toEqual({
        text: inserted ? `前🍀${text}后` : '前🍀后',
        requests: direct ? 0 : 1,
        clipboardUnchanged: direct,
        ...(mode === '--paste' ? { restored: true } : {}),
        ...(mode.startsWith('--copy-') ? { clipboard: '新复制' } : {}),
        ...(mode === '--unread'
          ? { clipboard: text, newGeneration: true, transient: false, manualPaste: `前🍀${text}后` }
          : {}),
        ...(mode === '--cancel' ? { sameGeneration: true, transient: true } : {}),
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
