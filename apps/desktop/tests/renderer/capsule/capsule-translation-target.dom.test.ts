// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CapsuleTranslationTarget } from '../../../src/renderer/capsule/translation-target.js';
import { findLanguage } from '@pressay/contracts';
import { t } from '../../../src/shared/i18n.js';
vi.mock('../../../src/renderer/shared/i18n.js', () => ({
  useDesktopLocalization: () => ({
    t: (key: Parameters<typeof t>[1], params?: Record<string, string | number>) =>
      t('zh-CN', key, params),
  }),
}));
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
it('[pressay-rf-2026-11-03-4] [pressay-rf-2026-11-04-2] 默认折叠，手动展开保持设置顺序并选中最近目标，无勾号，选定后收起', async () => {
  const select = vi.fn(async () => true);
  act(() =>
    root.render(
      createElement(CapsuleTranslationTarget, {
        language: 'ja',
        languages: ['en-US', 'ja', 'zh-CN'],
        onSelect: select,
      }),
    ),
  );

  expect(host.querySelectorAll('[aria-pressed]')).toHaveLength(0);
  expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
  expect(host.textContent).toContain(findLanguage('ja')!.native);

  await act(async () => userEvent.click(host.querySelector('button')!));

  expect(host.querySelectorAll('[aria-pressed]')).toHaveLength(3);
  expect(host.querySelector('[aria-pressed="true"]')?.textContent).toBe(findLanguage('ja')!.native);
  expect([...host.querySelectorAll('[aria-pressed]')].map((button) => button.textContent)).toEqual(
    ['en-US', 'ja', 'zh-CN'].map((code) => findLanguage(code)!.native),
  );
  expect(host.querySelector('[aria-pressed="true"] svg')).toBeNull();
  const japanese = [...host.querySelectorAll('button')].find(
    (button) => button.textContent === '日本語',
  )!;
  await act(async () => userEvent.click(japanese));

  expect(select).toHaveBeenCalledExactlyOnceWith('ja');
  expect(host.querySelectorAll('[aria-pressed]')).toHaveLength(0);
  expect(host.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');

  await act(async () => userEvent.click(host.querySelector('button')!));

  expect(host.querySelectorAll('[aria-pressed]')).toHaveLength(3);
});
it('保存失败保留候选并允许重试', async () => {
  const select = vi.fn().mockRejectedValueOnce(new Error('disk')).mockResolvedValue(true);
  act(() =>
    root.render(
      createElement(CapsuleTranslationTarget, {
        language: 'en-US',
        languages: ['en-US', 'ja'],
        onSelect: select,
      }),
    ),
  );
  await act(async () => userEvent.click(host.querySelector('button')!));
  const japanese = () =>
    [...host.querySelectorAll('button')].find((button) => button.textContent === '日本語')!;
  await act(async () => userEvent.click(japanese()));

  expect(host.querySelector('[role="alert"]')).not.toBeNull();

  await act(async () => userEvent.click(japanese()));

  expect(select).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[role="group"]')).toBeNull();
});
