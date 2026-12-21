// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { findLanguage } from '@pressay/contracts';
import type * as ReactAriaComponents from 'react-aria-components';
import {
  TranslationTargetManager,
  useTranslationTargetEditor,
} from '../../../src/renderer/shared/translation-target-manager.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';
import type { DesktopBridge } from '../../../src/shared/ipc-contract.js';
import { t } from '../../../src/shared/i18n.js';
const captured = vi.hoisted(() => ({
  callbacks: null as null | { onDragStart: () => void; onReorder: (event: unknown) => void },
}));
vi.mock('react-aria-components', async (importOriginal) => {
  const real = await importOriginal<typeof ReactAriaComponents>();
  return {
    ...real,
    useDragAndDrop: (options: Parameters<typeof real.useDragAndDrop>[0]) => {
      captured.callbacks = options as unknown as NonNullable<typeof captured.callbacks>;
      return real.useDragAndDrop(options);
    },
  };
});
vi.mock('../../../src/renderer/shared/i18n.js', () => ({
  useDesktopLocalization: () => ({
    t: (key: Parameters<typeof t>[1], params?: Record<string, string | number>) =>
      t('zh-CN', key, params),
  }),
}));
let inline = false;
let root: Root;
let host: HTMLDivElement;
let languages: string[];
const close = vi.fn();
const update = vi.fn<DesktopBridge['settings']['update']>();
beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  inline = false;
  languages = ['en-US', 'ja'];
  Object.defineProperty(window, 'pressay', {
    configurable: true,
    value: {
      app: { getPlatform: () => 'darwin' },
      settings: { update },
    } as unknown as DesktopBridge,
  });
  update.mockImplementation(async (patch) => {
    languages = patch.preferences?.translationLanguages ?? languages;
    render();
    return {
      ...defaultSettingsView('darwin'),
      preferences: {
        ...defaultSettingsView('darwin').preferences,
        translationLanguages: languages,
      },
    };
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
function Harness() {
  const editor = useTranslationTargetEditor(languages);
  return createElement(TranslationTargetManager, { editor, onClose: inline ? undefined : close });
}
function render(): void {
  root.render(createElement(Harness));
}
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')];
it('[pressay-rf-2026-11-03-6] 先显示已选顺序，添加目录与返回保持同一个弹窗，关闭归还给父入口', async () => {
  await act(async () => render());

  expect(document.querySelector('input[type="search"]')).toBeNull();
  expect(document.querySelector('[inert] [data-testid="capsule-abort"]')).not.toBeNull();
  expect(document.querySelector('[inert] [data-testid="capsule-finish"]')).not.toBeNull();
  expect(document.querySelectorAll('[role="dialog"] p')).toHaveLength(1);
  expect(
    [...document.querySelectorAll('[role="row"]')].map((row) => row.getAttribute('data-key')),
  ).toEqual(languages);

  await act(async () =>
    userEvent.click(buttons().find((button) => button.textContent?.includes('添加另一种语言'))!),
  );

  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(document.querySelectorAll('input[type="checkbox"]')).toHaveLength(109);

  await act(async () =>
    userEvent.click(buttons().find((button) => button.textContent === '返回')!),
  );

  expect(document.querySelector('[role="grid"]')).not.toBeNull();

  await act(async () => userEvent.keyboard('{Escape}'));

  expect(close).toHaveBeenCalledOnce();
});
it('拖放提交完整有序数组，移除后保持其余顺序', async () => {
  await act(async () => render());
  await act(async () => {
    captured.callbacks!.onDragStart();
    captured.callbacks!.onReorder({
      keys: new Set(['ja']),
      target: { type: 'item', key: 'en-US', dropPosition: 'before' },
    });
  });

  expect(update).toHaveBeenLastCalledWith({
    preferences: { translationLanguages: ['ja', 'en-US'] },
  });
  expect(
    [...document.querySelectorAll('[role="row"]')].map((row) => row.getAttribute('data-key')),
  ).toEqual(['ja', 'en-US']);

  await act(async () =>
    userEvent.click(document.querySelector(`[aria-label="移除 ${findLanguage('ja')!.native}"]`)!),
  );

  expect(update).toHaveBeenLastCalledWith({ preferences: { translationLanguages: ['en-US'] } });
});
it('拖动期间云端改变列表时丢弃旧拖动，不覆盖远端列表', async () => {
  await act(async () => render());
  captured.callbacks!.onDragStart();
  languages = ['de', 'ja'];
  await act(async () => render());
  await act(async () =>
    captured.callbacks!.onReorder({
      keys: new Set(['ja']),
      target: { type: 'item', key: 'en-US', dropPosition: 'before' },
    }),
  );

  expect(update).not.toHaveBeenCalled();
});
it('保存失败显示回执并保留顺序，可重试；三项时禁用添加', async () => {
  languages = ['en-US', 'ja', 'de'];
  await act(async () => render());

  expect(buttons().find((button) => button.textContent?.includes('添加另一种语言'))?.disabled).toBe(
    true,
  );
  update.mockRejectedValueOnce(new Error('disk'));
  const remove = () => document.querySelector(`[aria-label="移除 ${findLanguage('ja')!.native}"]`)!;
  await act(async () => userEvent.click(remove()));

  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  expect(document.querySelectorAll('[role="row"]')).toHaveLength(3);

  await act(async () => userEvent.click(remove()));

  expect(languages).toEqual(['en-US', 'de']);
});

it('onboarding 内联复用同一保存能力，无额外弹窗、录音预览或关闭动作', async () => {
  inline = true;
  languages = [];
  await act(async () => render());

  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(host.querySelector('[data-testid="capsule-abort"]')).toBeNull();
  await act(async () =>
    userEvent.click(
      [...host.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('添加另一种语言'),
      )!,
    ),
  );
  const english = document.querySelector<HTMLInputElement>('input[type="checkbox"][value="en-US"]');
  const label = [...document.querySelectorAll('label')].find(
    (label) => label.textContent?.trim() === 'English',
  );

  expect(english ?? label).not.toBeNull();

  await act(async () => userEvent.click((english ?? label)!));

  expect(update).toHaveBeenLastCalledWith({ preferences: { translationLanguages: ['en-US'] } });
  expect(languages).toEqual(['en-US']);
  expect(host.querySelector('[role="grid"]')).not.toBeNull();
});
