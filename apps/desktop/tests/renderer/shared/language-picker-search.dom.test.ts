// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OUTPUT_LANGUAGES } from '@pressay/contracts';
import { LanguagePicker } from '../../../src/renderer/shared/language-picker.js';
import { t } from '../../../src/shared/i18n.js';

vi.mock('../../../src/renderer/shared/i18n.js', () => ({
  useDesktopLocalization: () => ({
    locale: 'zh-CN',
    t: (key: Parameters<typeof t>[1], values?: Parameters<typeof t>[2]) => t('zh-CN', key, values),
  }),
}));
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(window, 'pressay', {
    configurable: true,
    value: { app: { getPlatform: () => 'darwin' } },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(window, 'pressay');
});

it('[pressay-rf-2026-11-03-5] 首页与设置共用选择器可用中文找到并选择母语名称', async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      createElement(LanguagePicker, {
        open: true,
        title: t('zh-CN', 'modes.target'),
        selected: [],
        max: 3,
        catalog: OUTPUT_LANGUAGES,
        onClose: vi.fn(),
        onChange,
      }),
    ),
  );
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  const input = dialog.querySelector('input:not([type="checkbox"])')!;
  await act(async () => userEvent.type(input, '法语'));
  const options = [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];

  expect(options.map((option) => option.value)).toEqual(
    OUTPUT_LANGUAGES.filter((item) => item.code.startsWith('fr')).map((item) => item.code),
  );
  expect(dialog.textContent).toContain('français (France)');
  expect(dialog.textContent).not.toContain('Deutsch');

  await act(async () => userEvent.click(options.find((option) => option.value === 'fr-FR')!));

  expect(onChange).toHaveBeenCalledWith(['fr-FR']);

  await act(async () => {
    await userEvent.clear(input);
    await userEvent.type(input, '繁體');
  });

  expect(
    [...dialog.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].map(
      (option) => option.value,
    ),
  ).toEqual(['zh-HK', 'zh-TW']);
  expect(dialog.textContent).toContain('繁體中文（香港）');
  expect(dialog.textContent).toContain('繁體中文（台灣）');
});
