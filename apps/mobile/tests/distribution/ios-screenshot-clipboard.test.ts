import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { screenshotClipboard } from '../../scripts/store/ios-screenshot-clipboard.mjs';
import { iosScreenshotHost, matchesDraft } from '../../scripts/store/ios-screenshot-host.mjs';

const { execFileSync, spawnSync } = vi.hoisted(() => ({
  execFileSync: vi.fn(),
  spawnSync: vi.fn(),
}));
vi.mock('node:child_process', () => ({ execFileSync, spawnSync }));
vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }));

describe('iOS 截图剪贴板', () => {
  const udid = 'isolated-device';
  const draft = '¿移动到明天？\n\nI’ll send it. ';
  let scratch: string;
  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), 'pressay-ios-clipboard-'));
  });
  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  it('模拟器剪贴板逐字节一致时直接使用，不安装辅助程序', async () => {
    spawnSync.mockReturnValue({ status: 0, stdout: Buffer.from(draft) });
    await screenshotClipboard(udid, scratch)(draft);
    expect(spawnSync.mock.calls.map(([cmd, args]) => [cmd, ...args])).toEqual([
      ['xcrun', 'simctl', 'pbcopy', udid],
      ['xcrun', 'simctl', 'pbpaste', udid],
    ]);
    expect(spawnSync.mock.calls[0][2].input).toEqual(Buffer.from(draft));
    expect(execFileSync).not.toHaveBeenCalled();
  });

  it.each(['', draft.trimEnd(), draft + '\n'])(
    '假成功时离线写入并复核，后续草稿复用同一设备上的安装 %j',
    async (wrong) => {
      const next = '週五前把報帳單交給財務';
      spawnSync.mockReturnValueOnce({ status: 0 });
      for (const text of [wrong, wrong, draft, next]) {
        spawnSync.mockReturnValueOnce({ status: 0, stdout: Buffer.from(text) });
      }
      const write = screenshotClipboard(udid, scratch);
      await write(draft);
      await write(next);
      const installs = execFileSync.mock.calls.filter(([, args]) => args[1] === 'install');
      expect(installs).toHaveLength(1);
      expect(installs[0][1].slice(0, 3)).toEqual(['simctl', 'install', udid]);
      const launches = execFileSync.mock.calls.filter(([, args]) => args[1] === 'launch');
      expect(
        launches.map(([, args, opts]) => [args[3], opts.env.SIMCTL_CHILD_PRESSAY_SCREENSHOT_TEXT]),
      ).toEqual([
        [udid, draft],
        [udid, next],
      ]);
      expect(spawnSync.mock.calls.slice(1).map(([, args]) => args)).toEqual(
        Array(4).fill(['simctl', 'pbpaste', udid]),
      );
    },
  );

  it('离线回读仍不一致时拒绝截图', async () => {
    let time = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => (time += 30_000));
    spawnSync.mockReturnValue({ status: 1, stdout: Buffer.from(draft) });
    await expect(screenshotClipboard(udid, scratch)(draft)).rejects.toThrow('完整文案不一致');
  });

  it('只接受目标输入框中的完整草稿，拒绝相同开头的截断、追加及改写', () => {
    const matches = matchesDraft(({ type }: { type: string }) => type === 'TextField', draft);
    expect(matches({ type: 'TextField', AXValue: draft })).toBe(true);
    expect(matches({ type: 'StaticText', AXValue: draft })).toBe(false);
    for (const value of [draft.slice(0, 8), draft + ' ', draft.replace('’', "'")]) {
      expect(matches({ type: 'TextField', AXValue: value })).toBe(false);
    }
  });

  it.each([
    ['en-US', 'en-US', 'Messages', 'Reminders', 'Title', 'Paste', 'Select All'],
    ['zh-CN', 'zh-Hans', '信息', '提醒事项', '标题', '粘贴', '全选'],
    ['zh-TW', 'zh-Hant', '訊息', '提醒事項', '標題', '貼上', '全選'],
  ])(
    '%s 的系统标题和编辑菜单使用商店语言',
    (app, language, messages, reminders, title, paste, selectAll) => {
      expect(iosScreenshotHost(app)).toMatchObject({
        args: ['-AppleLanguages', `(${language})`, '-AppleLocale', app.replace('-', '_')],
        messages,
        reminders,
        title,
        paste,
        selectAll,
      });
    },
  );
});
