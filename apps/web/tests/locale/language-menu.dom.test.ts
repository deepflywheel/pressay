// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  LOCALE_MENU_ORDER,
  LOCALE_NATIVE_NAMES,
  LOCALE_STORAGE_KEY,
  PREFIXES,
  SITE_LOCALES,
  localeTag,
} from '../../src/lib/site-locale';
import LanguageMenu, { type LanguageMenuProps } from '../../src/react/language-menu';
import { click, mount, prerender, settle, type Mounted } from '../support/react-dom';

/**
 * Language menu: The first item is "Follow System" and displays the parsing result of the browser language.
 * Three languages are listed in a fixed order (each written in its own language, with arrival markers); click outside the menu or press Esc to hide it, after which the focus returns to the language button.
 */
const props: LanguageMenuProps = {
  label: 'Language',
  followSystemTemplate: 'Follow system ({value})',
  pageLanguageName: LOCALE_NATIVE_NAMES['en-US'],
  nativeNamesByPrefix: Object.fromEntries(
    SITE_LOCALES.map((item) => [PREFIXES[item], LOCALE_NATIVE_NAMES[item]]),
  ) as LanguageMenuProps['nativeNamesByPrefix'],
  storageKey: LOCALE_STORAGE_KEY,
  items: LOCALE_MENU_ORDER.map((item) => ({
    href: `/${PREFIXES[item]}/pricing/#lang`,
    lang: localeTag(item),
    name: LOCALE_NATIVE_NAMES[item],
  })),
};

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  vi.restoreAllMocks();
  localStorage.clear();
});

const trigger = () =>
  mounted!.container.querySelector<HTMLButtonElement>('[data-language-trigger]')!;
const items = () => [
  ...document.querySelectorAll<HTMLAnchorElement>('[data-language-menu] [role="menuitem"]'),
];

describe('语言菜单', () => {
  it('首位「跟随系统」按浏览器首选语言标注，其后三种语言按固定顺序、各带到达标记', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['zh-TW', 'en']);
    // Only available after the menu is activated: The language button is disabled before activation, and no click is required.
    expect(
      prerender(LanguageMenu, props)
        .querySelector('[data-language-trigger]')
        ?.hasAttribute('disabled'),
    ).toBe(true);
    mounted = await mount(LanguageMenu, props);

    expect(trigger().disabled).toBe(false);
    expect(trigger().textContent).toBe(props.pageLanguageName);
    expect(trigger().getAttribute('aria-label')).toBe('Language · English');
    await click(trigger());
    const [follow, ...explicit] = items();

    expect(follow!.hasAttribute('data-follow-system')).toBe(true);
    expect(follow!.getAttribute('href')).toBe('/');
    expect(follow!.textContent).toBe(`Follow system (${LOCALE_NATIVE_NAMES['zh-TW']})`);
    expect(explicit.map((item) => item.textContent)).toEqual(
      LOCALE_MENU_ORDER.map((item) => LOCALE_NATIVE_NAMES[item]),
    );
    expect(explicit.map((item) => item.getAttribute('href'))).toEqual(
      LOCALE_MENU_ORDER.map((item) => `/${PREFIXES[item]}/pricing/#lang`),
    );
    expect(explicit.map((item) => item.querySelector('[lang]')?.getAttribute('lang'))).toEqual(
      LOCALE_MENU_ORDER.map(localeTag),
    );
  });

  it('浏览器没有语言列表时按 navigator.language，再没有时按英文', async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue([]);
    const language = vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-CN');
    mounted = await mount(LanguageMenu, props);
    await click(trigger());

    expect(items()[0]!.textContent).toBe(`Follow system (${LOCALE_NATIVE_NAMES['zh-CN']})`);
    await mounted.unmount();
    language.mockReturnValue('');
    mounted = await mount(LanguageMenu, props);
    await click(trigger());

    expect(items()[0]!.textContent).toBe(`Follow system (${LOCALE_NATIVE_NAMES['en-US']})`);
  });

  it('选「跟随系统」删除偏好键（存储不可用时照常回网关）；显式语言项不写偏好', async () => {
    localStorage.setItem(LOCALE_STORAGE_KEY, 'zh-hant');
    mounted = await mount(LanguageMenu, props);
    await click(trigger());
    await click(items()[1]!);

    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBe('zh-hant');
    await click(trigger());
    await click(items()[0]!);

    expect(localStorage.getItem(LOCALE_STORAGE_KEY)).toBeNull();
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('denied');
    });
    await click(trigger());

    await expect(click(items()[0]!)).resolves.toBeUndefined();
  });

  it('按 Esc 收起菜单并把焦点还给语言图标；点菜单外收起', async () => {
    mounted = await mount(LanguageMenu, props);
    await click(trigger());

    expect(items()).toHaveLength(4);
    await vi.waitFor(async () => {
      await settle();
      expect(document.querySelector('[data-language-menu]')?.contains(document.activeElement)).toBe(
        true,
      );
    });
    await act(async () => {
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    await vi.waitFor(async () => {
      await settle();
      expect(items()).toHaveLength(0);
      expect(document.activeElement).toBe(trigger());
    });
    await click(trigger());

    expect(items()).toHaveLength(4);
    await act(async () => {
      const init = {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
      };
      document.body.dispatchEvent(new PointerEvent('pointerdown', init));
      document.body.dispatchEvent(new PointerEvent('pointerup', init));
      document.body.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, detail: 1 }),
      );
    });
    await vi.waitFor(async () => {
      await settle();
      expect(items()).toHaveLength(0);
    });
  });
});
