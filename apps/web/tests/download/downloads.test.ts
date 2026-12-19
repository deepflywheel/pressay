import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import MacDownload from '../../src/components/mac-download.astro';
import WindowsReady from '../../src/components/windows-ready.astro';
import DownloadPage from '../../src/components/download-page.astro';
import { FOOTER } from '../../src/content/chrome';
import { DOWNLOAD_PAGE } from '../../src/content/download';
import { pick } from '../../src/content/locale-copy';
import { SITE_LOCALES, PREFIXES } from '../../src/lib/site-locale';
import {
  androidDownload,
  desktopDownloads,
  googlePlayDownloadUrl,
  HARMONYOS_BETA_URL,
  harmonyOSDownloadUrl,
  iosDownloadTarget,
  iosDownloadUrl,
  iosListed,
  iosTestFlightUrl,
} from '../../src/lib/downloads';
import { createContainer } from '../support/container';

afterEach(() => vi.unstubAllEnvs());

describe('官网下载版本', () => {
  it('Google Play 取实体表登记的公开产品页，缺登记时阻断构建', () => {
    expect(googlePlayDownloadUrl()).toBe(
      'https://play.google.com/store/apps/details?id=com.deepflywheel.pressay',
    );
    expect(() => googlePlayDownloadUrl([])).toThrow('实体表缺少 Android Google Play 条目');
  });

  it('uses local download defaults when no feed is provided', () => {
    vi.stubEnv('PRESSAY_MACOS_RELEASE_VERSION', undefined);
    vi.stubEnv('PRESSAY_WINDOWS_RELEASE_VERSION', undefined);

    expect(desktopDownloads()).toMatchObject({ macVersion: '1.7.0', windowsVersion: '1.7.0' });
    vi.stubEnv('PRESSAY_ANDROID_RELEASE_VERSION', undefined);

    expect(androidDownload()?.version).toBe('1.7.0');
    expect(iosListed).toBe(false);
  });

  it('Android 只用注入的已激活版本构造版本化 APK 地址；下载页卡片随之给出链接与版本', async () => {
    vi.stubEnv('PRESSAY_ANDROID_RELEASE_VERSION', '1.0.4');

    expect(androidDownload()).toEqual({
      version: '1.0.4',
      url: 'https://pressay.ai/releases/android/1.0.4/Pressay-1.0.4.apk',
    });
    const container = await createContainer();
    const html = await container.renderToString(DownloadPage, {
      props: { locale: 'zh-CN' },
      request: new Request('https://pressay.ai/zh-hans/download/'),
    });
    const page = new JSDOM(html).window.document;
    const apk = page.querySelector<HTMLAnchorElement>('a[data-download-apk]');

    expect(apk?.href).toBe('https://pressay.ai/releases/android/1.0.4/Pressay-1.0.4.apk');
    expect(apk?.hasAttribute('download')).toBe(true);
    expect(apk?.hasAttribute('data-download-ready-href')).toBe(false);
    expect(page.querySelector('[data-download-pending="android"]')).toBeNull();
    const ios = iosDownloadUrl();

    expect(page.querySelector('a[data-download-store="ios"]')?.getAttribute('href') ?? null).toBe(
      ios,
    );
    // Unlisted: the same button opens the public TestFlight beta instead of staying pending.
    expect(page.querySelector('[data-download-pending="ios"]')).toBeNull();
    expect(
      page.querySelector('a[data-download-store="testflight"]')?.getAttribute('href') ?? null,
    ).toBe(iosTestFlightUrl());
  });

  it('鸿蒙测试邀请链接未配置时为空；配置后必须是 HTTPS', () => {
    expect(HARMONYOS_BETA_URL).toBeNull();
    expect(harmonyOSDownloadUrl()).toBeNull();
    expect(harmonyOSDownloadUrl('https://appgallery.huawei.com/link/x')).toBe(
      'https://appgallery.huawei.com/link/x',
    );
    expect(() => harmonyOSDownloadUrl('http://appgallery.huawei.com/link/x')).toThrow('HTTPS');
  });

  it('Android 尚无激活版本时卡片标明即将推出，不给任何 APK 链接', async () => {
    vi.stubEnv('PRESSAY_ANDROID_RELEASE_VERSION', '');

    expect(androidDownload()).toBeNull();
    const container = await createContainer();
    const html = await container.renderToString(DownloadPage, {
      props: { locale: 'en-US' },
      request: new Request('https://pressay.ai/en/download/'),
    });
    const page = new JSDOM(html).window.document;

    expect(page.querySelector('[data-download-pending="android"]')).not.toBeNull();
    expect(page.querySelector('a[data-download-apk]')).toBeNull();
    expect(html).not.toMatch(/\.apk"/u);
  });

  it('iPhone 入口只在已上架时取实体表登记的 App Store 条目；未上架不给地址，缺登记时构建失败而不是渲染空链接', () => {
    expect(iosDownloadUrl(false)).toBeNull();
    expect(iosTestFlightUrl(false)).toBe('https://testflight.apple.com/join/gNFpgVwc');
    expect(iosTestFlightUrl(true)).toBeNull();
    expect(iosDownloadUrl(true)).toBe('https://apps.apple.com/app/id6793432219');
    expect(iosDownloadTarget(false)).toEqual({
      store: 'testflight',
      href: 'https://testflight.apple.com/join/gNFpgVwc',
      name: 'TestFlight',
      caption: DOWNLOAD_PAGE.iosTestFlight,
    });
    expect(iosDownloadTarget(true)).toEqual({
      store: 'ios',
      href: 'https://apps.apple.com/app/id6793432219',
      name: 'App Store',
      caption: DOWNLOAD_PAGE.iosAppStore,
    });
    expect(() =>
      iosDownloadUrl(true, [{ platform: 'android', url: 'https://example.com' }]),
    ).toThrow('实体表缺少 iOS App Store 条目');
  });

  it('两平台分别使用注入的已激活 feed 版本构造下载地址', () => {
    vi.stubEnv('PRESSAY_MACOS_RELEASE_VERSION', '0.9.2');
    vi.stubEnv('PRESSAY_WINDOWS_RELEASE_VERSION', '0.9.1');

    expect(desktopDownloads()).toEqual({
      macVersion: '0.9.2',
      windowsVersion: '0.9.1',
      macUrl: 'https://pressay.ai/releases/desktop/macos/0.9.2/Pressay-0.9.2.dmg',
      windowsUrl: 'https://pressay.ai/releases/desktop/windows/0.9.1/Pressay-0.9.1-windows.exe',
    });
  });
});

describe('下载到安装的三语路径', () => {
  it('两平台卡片直接下载并进入各自就绪页', async () => {
    const container = await createContainer();
    for (const locale of SITE_LOCALES) {
      const prefix = PREFIXES[locale];
      const render = async (component: Parameters<typeof container.renderToString>[0]) =>
        new JSDOM(
          await container.renderToString(component, {
            props: { locale },
            request: new Request(`https://pressay.ai/${prefix}/download/`),
          }),
        ).window.document;
      const choice = await render(DownloadPage);
      const buttons = choice.querySelectorAll<HTMLAnchorElement>('a[data-download-ready-href]');
      expect(buttons).toHaveLength(2);
      for (const link of buttons) {
        expect(link.classList.contains('download-platform-button')).toBe(true);
        expect(link.querySelector('.download-platform-icon')).not.toBeNull();
      }
      expect(
        choice.querySelector('.download-platform-button a, .download-platform-button button'),
      ).toBeNull();
      expect(choice.querySelector('#ios')?.getAttribute('aria-disabled')).toBeNull();
      expect(choice.querySelector('#harmonyos')?.getAttribute('aria-disabled')).toBe('true');
      for (const group of ['desktop', 'mobile'] as const) {
        const header = choice.querySelector(
          `[aria-labelledby="download-${group}"] .download-group-header`,
        )!;
        expect(header.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
        expect(header.querySelector('h2')?.textContent).toBe(
          pick(locale, DOWNLOAD_PAGE[`${group}Group`]),
        );
        expect(header.querySelector('p')?.textContent).toBe(
          pick(locale, DOWNLOAD_PAGE[`${group}Description`]),
        );
      }
      const mobile = choice.querySelector('[aria-labelledby="download-mobile"]')!;
      expect(
        [...mobile.querySelectorAll('.download-platform-button')].map((button) => button.id),
      ).toEqual(['ios', 'android']);
      expect([...mobile.querySelectorAll('.download-more-link')].map((link) => link.id)).toEqual([
        'apk',
        'harmonyos',
      ]);
      const play = mobile.querySelector('a[data-download-store="google-play"]')!;
      expect(play.getAttribute('href')).toBe(googlePlayDownloadUrl());
      expect(play.hasAttribute('download')).toBe(false);
      expect(play.hasAttribute('data-download-ready-href')).toBe(false);
      expect(mobile.querySelector('a[data-download-apk]')?.hasAttribute('download')).toBe(true);
      expect(choice.querySelector('iframe[name="pressay-download"]')).toBeNull();
      expect(buttons[0]?.href).toBe(desktopDownloads().macUrl);
      expect(buttons[0]?.hasAttribute('download')).toBe(true);
      expect(buttons[0]?.getAttribute('data-download-ready-href')).toBe(
        `/${prefix}/download/ready/`,
      );
      expect(buttons[1]?.href).toBe(desktopDownloads().windowsUrl);
      expect(buttons[1]?.hasAttribute('download')).toBe(true);
      expect(buttons[1]?.getAttribute('data-download-ready-href')).toBe(
        `/${prefix}/download/windows/ready/`,
      );
      for (const component of [MacDownload, WindowsReady]) {
        const ready = await render(component);
        expect(ready.querySelector('[data-download-file]')?.getAttribute('href')).toBe(
          component === MacDownload ? desktopDownloads().macUrl : desktopDownloads().windowsUrl,
        );
        expect(ready.querySelector('[data-download-file]')?.hasAttribute('download')).toBe(true);
        const help = ready.querySelector(`.install-ready-retry a[href="/${prefix}/help/"]`);
        expect(help?.textContent).toBe(pick(locale, FOOTER.help));
        expect(help?.hasAttribute('download')).toBe(false);
        expect(ready.querySelector('meta[name="robots"]')?.getAttribute('content')).toContain(
          'noindex',
        );
        expect(ready.querySelector('main')?.textContent).not.toMatch(
          /下载完成|下載完成|Download complete|安装成功|安裝成功/iu,
        );
      }
      // Ready-to-use pages with reference products: macOS in three steps, Windows in two steps. Each step includes one interface diagram and a description.
      // The first step's description should include the actual file names in the download list. The file names in the diagram do not include version numbers.
      for (const [component, url, shots] of [
        [MacDownload, desktopDownloads().macUrl, ['mac-dock', 'mac-dmg', 'mac-applications']],
        [WindowsReady, desktopDownloads().windowsUrl, ['windows-downloads', 'windows-setup']],
      ] as const) {
        const ready = await render(component);
        const steps = [...ready.querySelectorAll('[data-install-step]')];
        expect(
          steps.map((step) =>
            step.querySelector('.install-shot[aria-hidden="true"]')?.getAttribute('data-shot'),
          ),
        ).toEqual(shots);
        const file = url.split('/').pop()!;
        expect(
          [...steps[0]!.querySelectorAll('.install-ready-caption strong')].map(
            (strong) => strong.textContent,
          ),
        ).toContain(file);
        if (component === WindowsReady)
          expect(steps[0]?.querySelector('.win-file-name')?.textContent).toBe(
            'Pressay-windows.exe',
          );
        // The header contains only a single line of text and a title; re-download after completing all steps.
        const retry = ready.querySelector('[data-download-file]')!;
        expect(steps.every((step) => step.compareDocumentPosition(retry) & 4)).toBe(true);
      }
    }
  });
});
