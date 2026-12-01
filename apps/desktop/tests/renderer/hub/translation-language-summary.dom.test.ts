// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TranslationLanguageSummary } from '../../../src/renderer/hub/settings/translation-language-summary.js';
let root: Root;
let host: HTMLDivElement;
let width = 200;
let resize: () => void;
beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  width = 200;
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe(): void {}
      disconnect(): void {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const size = this.hasAttribute('title')
      ? width
      : this.hasAttribute('data-prefix')
        ? (this.textContent?.length ?? 0) * 8
        : this.hasAttribute('data-badge')
          ? 32
          : 0;
    return {
      x: 0,
      y: 0,
      width: size,
      height: 24,
      top: 0,
      left: 0,
      right: size,
      bottom: 24,
      toJSON: () => ({}),
    };
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
it('空间不足显示首个完整语言名与 +N，变宽后恢复完整列表', () => {
  act(() =>
    root.render(
      createElement(TranslationLanguageSummary, {
        languages: ['en-US', 'ja', 'de'],
        emptyLabel: '选择语言',
      }),
    ),
  );

  expect(host.querySelector('[data-testid="translation-language-overflow"]')?.textContent).toBe(
    '+2',
  );
  width = 600;
  act(() => resize());

  expect(host.querySelector('[data-testid="translation-language-overflow"]')).toBeNull();
  expect(host.querySelector('[title]')?.textContent).toContain('日本語');
  width = 200;
  act(() => resize());

  expect(host.querySelector('[data-testid="translation-language-overflow"]')?.textContent).toBe(
    '+2',
  );
});
it('空列表显示选择语言，单项不产生 +0', () => {
  act(() =>
    root.render(
      createElement(TranslationLanguageSummary, { languages: [], emptyLabel: '选择语言' }),
    ),
  );

  expect(host.textContent).toContain('选择语言');
  expect(host.querySelector('[data-testid="translation-language-overflow"]')).toBeNull();
  act(() =>
    root.render(
      createElement(TranslationLanguageSummary, { languages: ['ja'], emptyLabel: '选择语言' }),
    ),
  );

  expect(host.querySelector('[data-testid="translation-language-overflow"]')).toBeNull();
});
