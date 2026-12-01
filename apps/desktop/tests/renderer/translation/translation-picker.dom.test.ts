// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TranslationPicker } from '../../../src/renderer/translation/picker.js';
import { t } from '../../../src/shared/i18n.js';
import { findLanguage, type DisplayLocale } from '@pressay/contracts';
import type { DesktopBridge, TranslationSetupResult } from '../../../src/shared/ipc-contract.js';
const state = vi.hoisted(() => ({ locale: 'zh-CN' as DisplayLocale }));
vi.mock('../../../src/renderer/shared/i18n.js', () => ({
  useDesktopLocalization: () => ({
    locale: state.locale,
    t: (key: Parameters<typeof t>[1]) => t(state.locale, key),
  }),
}));
vi.mock('../../../src/renderer/shared/surface.js', () => ({ useSurfaceSize: vi.fn() }));
let root: Root;
let host: HTMLDivElement;
const select = vi.fn<(id: string, language: string) => Promise<TranslationSetupResult>>();
const cancel = vi.fn();
const flush = async () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  state.locale = 'zh-CN';
  select.mockResolvedValue({ ok: true });
  Object.defineProperty(window, 'pressay', {
    configurable: true,
    value: {
      translationSetup: { get: async () => ({ requestId: 'request-1' }), select, cancel },
    } as unknown as DesktopBridge,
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
async function render(): Promise<void> {
  act(() => root.render(createElement(TranslationPicker)));
  await flush();
}
const button = (name: string) =>
  [...host.querySelectorAll('button')].find((node) => node.textContent === name)!;
it.each(['zh-CN', 'en-US', 'zh-TW'] as const)(
  '[pressay-rf-2026-11-03-2] 首次翻译选择框 %s 没有底部快捷键或胶囊，选择即提交',
  async (locale) => {
    state.locale = locale;
    await render();

    expect(host.querySelector('h1')?.textContent).toBe(t(locale, 'translation_setup.title'));
    expect(host.textContent).toContain(t(locale, 'translation_setup.description'));
    expect(host.querySelector('.kbd')).toBeNull();
    expect(host.querySelector('.capsule')).toBeNull();
    expect(host.querySelector('footer')).toBeNull();

    await act(async () => userEvent.click(button(findLanguage('en-US')!.native)));

    expect(select).toHaveBeenCalledExactlyOnceWith('request-1', 'en-US');
  },
);
it('支持按界面语言搜索，找不到时显示空状态', async () => {
  await render();
  const search = host.querySelector('input')!;
  await act(async () => userEvent.type(search, '日'));

  expect(button('日本語')).toBeDefined();
  expect(button(findLanguage('en-US')!.native)).toBeUndefined();

  await act(async () => {
    await userEvent.clear(search);
    await userEvent.type(search, 'zz-nomatch');
  });

  expect(host.textContent).toContain(t('zh-CN', 'translation_setup.empty'));
});
it('保存失败显示原因，保留候选并允许重新选择', async () => {
  select.mockResolvedValueOnce({ ok: false, reason: 'save_failed' });
  await render();
  await act(async () => userEvent.click(button(findLanguage('en-US')!.native)));

  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    t('zh-CN', 'translation_setup.save_failed'),
  );

  await act(async () => userEvent.click(button(findLanguage('en-US')!.native)));

  expect(select).toHaveBeenCalledTimes(2);
});
it('保存期间冻结候选，取消仍可撤销请求', async () => {
  let resolve!: (result: TranslationSetupResult) => void;
  select.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  await render();
  await act(async () => userEvent.click(button(findLanguage('en-US')!.native)));

  expect(button('日本語').disabled).toBe(true);

  await act(async () => userEvent.keyboard('{Escape}'));

  expect(cancel).toHaveBeenCalledWith('request-1');
  expect(select).toHaveBeenCalledOnce();
  await act(async () => {
    resolve({ ok: false, reason: 'expired' });
  });
});
it('关闭和 Esc 只取消，不提交任何语言', async () => {
  await render();
  await act(async () => userEvent.keyboard('{Escape}'));
  await act(async () => userEvent.click(host.querySelector('[aria-label="关闭语言选择"]')!));

  expect(cancel).toHaveBeenCalledWith('request-1');
  expect(select).not.toHaveBeenCalled();
});
