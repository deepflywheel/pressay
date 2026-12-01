// @vitest-environment jsdom

import { afterEach, expect, it, vi } from 'vitest';

import { followSystemColorScheme } from '../../../src/renderer/shared/color-scheme.js';

/**
 * Follow the system depth (product constitution "system appearance"): HeroUI only recognizes `<html class="dark">`.
 * The rendering layer adds or removes this class according to the system appearance. It changes when the system switches, and it does not change after cancellation.
 */
afterEach(() => {
  document.documentElement.classList.remove('dark');
  Reflect.deleteProperty(window, 'matchMedia');
});

function systemAppearance(dark: boolean): { flip: (next: boolean) => void } {
  let matches = dark;
  const listeners = new Set<() => void>();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((query: string) => ({
      media: query,
      get matches() {
        return matches;
      },
      addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
    })),
  });
  return {
    flip: (next) => {
      matches = next;
      for (const listener of listeners) listener();
    },
  };
}

it('首次调用即按系统外观落 dark 类，系统切换时跟随，退订后不再改', () => {
  const system = systemAppearance(true);
  const stop = followSystemColorScheme();

  expect(window.matchMedia).toHaveBeenCalledWith('(prefers-color-scheme: dark)');
  expect(document.documentElement.classList.contains('dark')).toBe(true);

  system.flip(false);

  expect(document.documentElement.classList.contains('dark')).toBe(false);
  system.flip(true);

  expect(document.documentElement.classList.contains('dark')).toBe(true);

  stop();
  system.flip(false);

  expect(document.documentElement.classList.contains('dark')).toBe(true);
});

it('浅色系统不加 dark 类：HeroUI 的 :root 本身就是浅色主题', () => {
  systemAppearance(false);
  followSystemColorScheme();

  expect(document.documentElement.classList.contains('dark')).toBe(false);
});
