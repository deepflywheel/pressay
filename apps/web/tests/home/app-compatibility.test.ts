import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';
import AppCompatibility from '../../src/components/app-compatibility.astro';
import Home from '../../src/components/home-page.astro';
import PlatformList from '../../src/components/platform-list.astro';
import { createContainer } from '../support/container';

const container = await createContainer();
const download = '/zh-hans/download/';

it('构建未提供品牌素材时，两排滚动区显示应用名称', async () => {
  vi.stubEnv('DF_PRESSAY_WEB_APP_ICONS', undefined);
  try {
    const html = await container.renderToString(AppCompatibility, {
      props: { locale: 'zh-CN', download },
    });
    const document = new JSDOM(html).window.document;
    const marquee = document.querySelector('[data-app-marquee]')!;
    expect(marquee.querySelectorAll('.app-tile span')).toHaveLength(56);
    expect(marquee.querySelector('[data-app="gmail"]')?.textContent).toBe('Gmail');
    expect(marquee.querySelector('[data-app="telegram"]')?.textContent).toBe('Telegram');
    expect(marquee.querySelector('img')).toBeNull();
  } finally {
    vi.unstubAllEnvs();
  }
});

it('构建仅提供 Figma 素材时，两份滚动图组均使用该图片，Slack 仍显示名称', async () => {
  const source =
    'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=';
  vi.stubEnv('DF_PRESSAY_WEB_APP_ICONS', JSON.stringify({ figma: source }));
  try {
    const html = await container.renderToString(AppCompatibility, {
      props: { locale: 'zh-CN', download },
    });
    const document = new JSDOM(html).window.document;
    const icons = [...document.querySelectorAll('[data-app="figma"] img[alt="Figma"]')];
    expect(icons.map((icon) => icon.getAttribute('src'))).toEqual([source, source]);
    expect(document.querySelector('[data-app="slack"] span')?.textContent).toBe('Slack');
  } finally {
    vi.unstubAllEnvs();
  }
});

it('首页 iOS 下载链接显示 Apple 标志，其他平台使用各自图标', async () => {
  const html = await container.renderToString(PlatformList, { props: { download } });
  const document = new JSDOM(html).window.document;
  const ios = document.querySelector('a[data-ios-download]')!;
  expect(ios.getAttribute('href')).toBe(download);
  expect(ios.querySelector('img')?.getAttribute('src')).toBe('/platform-icons/apple-logo.svg');
  expect(document.querySelector('[data-mac-download] img')?.getAttribute('src')).toBe(
    '/platform-icons/apple.svg',
  );
  expect(document.querySelector('[data-windows-download] img')?.getAttribute('src')).toBe(
    '/platform-icons/windows.svg',
  );
  expect(document.querySelector('[data-android-download] img')?.getAttribute('src')).toBe(
    '/platform-icons/android.svg',
  );
});

it('开发预览优先显示旧版原图，构建仍使用官网素材', async () => {
  const source = 'data:image/webp;base64,UklGRg==';
  vi.stubEnv('DF_PRESSAY_WEB_PREVIEW_ICON_GMAIL', source);
  try {
    const render = () =>
      container.renderToString(AppCompatibility, {
        props: { locale: 'zh-CN', download },
      });
    const preview = new JSDOM(await render()).window.document;
    expect(preview.querySelector('[data-app="gmail"] img')?.getAttribute('src')).toBe(source);
    vi.stubEnv('DEV', false);
    const build = new JSDOM(await render()).window.document;
    expect(build.querySelector('[data-app="gmail"] span')?.textContent).toBe('Gmail');
  } finally {
    vi.unstubAllEnvs();
  }
});

it('未激活官网 APK 时，首屏显示 Android 待发布状态，iOS 下载入口仍可用', async () => {
  vi.stubEnv('PRESSAY_ANDROID_RELEASE_VERSION', '');
  try {
    const html = await container.renderToString(Home, { props: { locale: 'zh-CN' } });
    const document = new JSDOM(html).window.document;
    const platforms = document.querySelector('.hero-platforms')!;
    expect(platforms.querySelector('.hero-platform-pending')?.textContent).toMatch(/^Android /u);
    expect(platforms.querySelector('a[href$="#ios"]')?.textContent).toBe('iOS');
  } finally {
    vi.unstubAllEnvs();
  }
});
