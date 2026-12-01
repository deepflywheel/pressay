// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

import { ADMIN_DARK_SCHEME_QUERY, installAdminColorScheme } from './color-scheme.js';

afterEach(() => {
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubMedia(matches: boolean) {
  let onChange: ((event: MediaQueryListEvent) => void) | undefined;
  const removeEventListener = vi.fn();
  const media = {
    matches,
    addEventListener: vi.fn((_type: string, listener: (event: MediaQueryListEvent) => void) => {
      onChange = listener;
    }),
    removeEventListener,
  } as unknown as MediaQueryList;
  const matchMedia = vi.fn(() => media);
  vi.stubGlobal('matchMedia', matchMedia);
  return {
    matchMedia,
    removeEventListener,
    change: (next: boolean) => onChange?.({ matches: next } as MediaQueryListEvent),
    listener: () => onChange,
  };
}

describe('Admin 系统外观切换', () => {
  it('初次加载按系统 scheme 挂 HeroUI 的 light / dark 类，并随系统变化实时互换', () => {
    const media = stubMedia(false);

    const uninstall = installAdminColorScheme();

    const { classList } = document.documentElement;

    expect(media.matchMedia).toHaveBeenCalledWith(ADMIN_DARK_SCHEME_QUERY);
    expect(classList.contains('light')).toBe(true);
    expect(classList.contains('dark')).toBe(false);

    media.change(true);

    expect(classList.contains('dark')).toBe(true);
    expect(classList.contains('light')).toBe(false);

    media.change(false);

    expect(classList.contains('light')).toBe(true);
    expect(classList.contains('dark')).toBe(false);

    const listener = media.listener();
    uninstall();

    expect(media.removeEventListener).toHaveBeenCalledWith('change', listener);
  });

  it('深色系统首帧前即挂 dark 类，且不把任何色值写成内联变量', () => {
    stubMedia(true);

    installAdminColorScheme();

    expect(document.documentElement.classList.contains('dark')).toBe(true);
    // The theme variable is only declared by @heroui/styles; inline variables will override the .dark value of HeroUI.
    expect(document.documentElement.getAttribute('style')).toBeNull();
  });

  it('没有 matchMedia 的环境退回浅色，不抛错', () => {
    vi.stubGlobal('matchMedia', undefined);

    const uninstall = installAdminColorScheme();

    expect(document.documentElement.classList.contains('light')).toBe(true);
    expect(() => uninstall()).not.toThrow();
  });
});
