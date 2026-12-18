import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { _electron as electron, expect, test } from '@playwright/test';

import {
  cleanupE2eResources,
  e2eAppEntry,
  e2eEnvironment,
  e2eExecutablePath,
  visualSnapshotStylePath,
  writeHelperScenario,
  writeSignedInState,
} from './runtime.js';

const screenshots = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../artifacts/desktop/dictionary-manual',
);

test('手动加词从 Hub IPC 到落盘，浅深色与窄窗可操作且没有导入入口', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-dictionary-e2e-'));
  const account = writeSignedInState(directory, {
    token: 'e2e-csv-token-0123456789abcdef0123456789abcdef',
    user: {
      id: '6e2e0000-0000-4000-8000-000000000003',
      email: 'dev@df.test',
      createdAt: '2026-01-01T00:00:00Z',
    },
    device: { localeOverride: 'zh-CN' },
  });
  writeHelperScenario(directory, { accessibility: true, microphone: 'granted' });
  const app = await electron.launch({
    executablePath: e2eExecutablePath,
    args: [e2eAppEntry, '--no-sandbox'],
    env: e2eEnvironment(directory),
  });
  try {
    await expect
      .poll(() => app.windows().some((page) => page.url().includes('hub.html')))
      .toBe(true);
    const hub = app.windows().find((page) => page.url().includes('hub.html'))!;
    await hub.setViewportSize({ width: 1040, height: 720 });
    await hub.getByRole('button', { name: '词典', exact: true }).click();
    for (const scheme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, target) => {
        nativeTheme.themeSource = target;
      }, scheme);
      await hub.emulateMedia({ colorScheme: scheme });
      await expect(hub).toHaveScreenshot(`hub-dictionary-${scheme}.png`, {
        animations: 'disabled',
        caret: 'hide',
        maxDiffPixelRatio: 0.005,
        scale: 'css',
        stylePath: visualSnapshotStylePath,
        threshold: 0.18,
      });
    }
    mkdirSync(screenshots, { recursive: true });

    await expect(hub.getByRole('button', { name: '导入 CSV', exact: true })).toHaveCount(0);
    const addEntry = hub.getByRole('button', { name: '添加词条', exact: true });
    await expect(addEntry).toBeInViewport();
    await addEntry.click();
    const modal = hub.getByRole('dialog');

    await expect(modal.getByRole('heading', { name: '添加到词典' })).toBeVisible();
    await expect(modal.getByRole('textbox', { name: '添加新词' })).toBeFocused();
    for (const scheme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, target) => {
        nativeTheme.themeSource = target;
      }, scheme);
      await hub.emulateMedia({ colorScheme: scheme });
      await expect(hub).toHaveScreenshot(`hub-dictionary-add-${scheme}.png`, {
        animations: 'disabled',
        caret: 'hide',
        maxDiffPixelRatio: 0.005,
        scale: 'css',
        stylePath: visualSnapshotStylePath,
        threshold: 0.18,
      });
      await hub.screenshot({ path: path.join(screenshots, `add-word-${scheme}.png`) });
    }
    await hub.setViewportSize({ width: 900, height: 620 });
    await hub.emulateMedia({ reducedMotion: 'reduce' });

    await expect(modal.getByRole('button', { name: '添加词条' })).toBeInViewport();
    await hub.screenshot({ path: path.join(screenshots, 'add-word-narrow.png') });
    await modal.getByRole('textbox').fill('保留草稿');

    await expect(modal.getByRole('button', { name: '导入 CSV' })).toHaveCount(0);

    await hub.keyboard.press('Escape');

    await expect(modal).toHaveCount(0);
    await expect(addEntry).toBeFocused();
    await addEntry.click();
    await modal.getByRole('textbox').fill('手动专名');
    await modal.getByRole('textbox').press('Enter');

    await expect(modal).toHaveCount(0);
    await expect(hub.getByText('手动专名', { exact: true })).toBeVisible();
    const cell = hub.getByTestId('dictionary-cell');
    await expect(cell).toHaveCount(1);
    await expect(cell.getByRole('checkbox')).toHaveCount(0);
    await cell.getByRole('button', { name: '编辑 手动专名', exact: true }).click();
    await expect(modal.getByRole('textbox')).toHaveValue('手动专名');
    await expect(modal.getByRole('button', { name: '保存' })).toBeDisabled();
    await hub.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);
    await hub.getByRole('button', { name: '批量选择', exact: true }).click();
    await cell.getByText('手动专名', { exact: true }).click();
    await expect(cell.getByRole('checkbox', { name: '手动专名' })).toBeChecked();
    await hub.getByRole('button', { name: '删除 1 条', exact: true }).click();
    await expect(modal.getByText('手动专名', { exact: true })).toBeVisible();
    await modal.getByRole('button', { name: '取消', exact: true }).click();
    await expect(cell.getByRole('checkbox')).toBeChecked();
    await hub.getByRole('button', { name: '完成', exact: true }).click();
    await expect(cell.getByRole('checkbox')).toHaveCount(0);

    const persisted = JSON.parse(readFileSync(path.join(account, 'dictionary.json'), 'utf8')) as {
      entries: { word: string; source: string }[];
    };

    expect(persisted.entries).toEqual([
      expect.objectContaining({ word: '手动专名', source: 'manual' }),
    ]);
  } finally {
    await cleanupE2eResources({ app, userDataDirectory: directory });
  }
});
