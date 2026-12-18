import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';
import Download from '../../src/components/download-page.astro';
import Home from '../../src/components/home-page.astro';
import PlatformList from '../../src/components/platform-list.astro';
import { createContainer } from '../support/container';

const container = await createContainer();
const download = '/zh-hans/download/';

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

it('未发布官网 APK 时，首页仍能进入下载页查看 Android 待发布状态与可用的 iOS 渠道', async () => {
  vi.stubEnv('PRESSAY_ANDROID_RELEASE_VERSION', '');
  try {
    const props = { locale: 'zh-CN' };
    const home = new JSDOM(await container.renderToString(Home, { props })).window.document;
    const page = new JSDOM(await container.renderToString(Download, { props })).window.document;
    expect(home.querySelector('.other-platforms')?.getAttribute('href')).toBe(download);
    expect(page.querySelector('[data-download-pending="android"]')).not.toBeNull();
    expect(page.querySelector('a#ios[href]')?.getAttribute('data-download-store')).toMatch(
      /^(ios|testflight)$/u,
    );
  } finally {
    vi.unstubAllEnvs();
  }
});
