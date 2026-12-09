import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';

import { inlineScripts } from '../../scripts/check-locale-routing.mjs';
import DownloadPage from '../../src/components/download-page.astro';
import { DOWNLOAD_PAGE } from '../../src/content/download';
import * as downloads from '../../src/lib/downloads';
import {
  MOBILE_APP_PATH,
  MOBILE_APP_REDIRECT_DELAY_MS,
  mobileAppLinkUrl,
  mobileAppQr,
  mobileAppStores,
  mobileAppTarget,
} from '../../src/lib/mobile-app-link';
import { SITE_LOCALES, PREFIXES } from '../../src/lib/site-locale';
import GetPage from '../../src/pages/get.astro';
import { createContainer } from '../support/container';
import { readBuild } from '../support/site';

/**
 * Mobile QR code entry: The QR code encodes a fixed physical address, and the landing page is divided by device to different stores.
 * The landing page behavior executes the inline script of the build product in the isolated context, and asserts where it actually goes.
 */

const GOOGLE_PLAY = 'https://play.google.com/store/apps/details?id=com.deepflywheel.pressay';
const APP_STORE = 'https://apps.apple.com/app/id6793432219';
const TESTFLIGHT = 'https://testflight.apple.com/join/gNFpgVwc';
/** Stand-in for the AppGallery beta invitation, which is not configured yet. */
const HARMONY_BETA = 'https://appgallery.huawei.com/link/invite-test-example';

const UA = {
  android:
    'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  wechatAndroid:
    'Mozilla/5.0 (Linux; Android 15; PJF110 Build/TP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.50',
  iphone:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1',
  harmony:
    'Mozilla/5.0 (Phone; OpenHarmony 5.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36 ArkWeb/4.1.6.1 Mobile HuaweiBrowser/5.0.4.300',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  windows:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
};

interface Scan {
  /** Draw the addresses received before `location.replace`. */
  replaced: string | null;
  /** Device-specific styling: Only the store button for this device is displayed. */
  platform: string | undefined;
  /** The unlisted iOS caption after localization; null when not replaced. */
  pendingCaption: string | null;
  /** The address is accessed after the page has been fully loaded and after an automatic delay; `leave` indicates that the store has been opened and the page has been transferred to the background. */
  settle: (options?: { leave?: boolean; restored?: boolean }) => string | null;
}

/** Execute the inline script of the build product in the role of a certain device within a isolated context. */
function scan(
  navigator: {
    userAgent: string;
    platform?: string;
    maxTouchPoints?: number;
    languages?: readonly string[];
  },
  saved: string | null = null,
): Scan {
  let replaced: string | null = null;
  let assigned: string | null = null;
  const listeners = new Map<string, Array<(event: { persisted?: boolean }) => void>>();
  const timers: Array<{ run: () => void; delay: number }> = [];
  const on = (type: string, listener: (event: { persisted?: boolean }) => void) => {
    listeners.set(type, [...(listeners.get(type) ?? []), listener]);
  };
  const emit = (type: string, event: { persisted?: boolean } = {}) => {
    for (const listener of listeners.get(type) ?? []) listener(event);
  };
  const caption = { textContent: null as string | null };
  const document = {
    hidden: false,
    documentElement: { dataset: {} as Record<string, string>, classList: { toggle: () => false } },
    addEventListener: on,
    querySelector: (selector: string) => (selector === '[data-localized-caption]' ? caption : null),
  };
  const location = {
    replace: (next: string) => {
      replaced = next;
    },
    set href(next: string) {
      assigned = next;
    },
  };
  const localStorage = { getItem: (key: string) => (key === 'pressay.site-locale' ? saved : null) };
  const context = {
    navigator: { languages: ['en-US'], ...navigator },
    location,
    document,
    localStorage,
    addEventListener: on,
    setTimeout: (run: () => void, delay: number) => {
      timers.push({ run, delay });
    },
  };
  runInNewContext(inlineScripts(readBuild('get/index.html')).join('\n;'), context);
  return {
    replaced,
    pendingCaption: caption.textContent,
    platform: document.documentElement.dataset.platform,
    settle: ({ leave = false, restored = false } = {}) => {
      emit('load');
      if (restored) emit('pageshow', { persisted: true });
      if (leave) {
        document.hidden = true;
        emit('visibilitychange');
        document.hidden = false;
      }
      for (const timer of timers) {
        expect(timer.delay).toBe(MOBILE_APP_REDIRECT_DELAY_MS);
        timer.run();
      }
      return assigned;
    },
  };
}

describe('手机扫码分流规则', () => {
  it('Android 去 Google Play，iPhone 上架前去 TestFlight、上架后去 App Store，其余设备去下载页', () => {
    const listed = {
      googlePlay: GOOGLE_PLAY,
      appStore: APP_STORE,
      testFlight: null,
      harmonyOS: null,
    };
    const beta = {
      googlePlay: GOOGLE_PLAY,
      appStore: null,
      testFlight: TESTFLIGHT,
      harmonyOS: null,
    };
    const none = { googlePlay: GOOGLE_PLAY, appStore: null, testFlight: null, harmonyOS: null };
    expect(mobileAppTarget('android', listed)).toBe(GOOGLE_PLAY);
    expect(mobileAppTarget('ios', listed)).toBe(APP_STORE);
    expect(mobileAppTarget('ios', beta)).toBe(TESTFLIGHT);
    // Neither App Store nor TestFlight: iPhone does not jump, stay on the landing page to see "Coming Soon".
    expect(mobileAppTarget('ios', none)).toBeNull();
    expect(mobileAppTarget('android', beta)).toBe(GOOGLE_PLAY);
    for (const platform of ['macos', 'windows', 'unknown'] as const) {
      expect(mobileAppTarget(platform, listed)).toBe('/download/');
    }
  });

  it('鸿蒙 5 及以上有测试邀请时去邀请链接，没有时去下载页', () => {
    const without = {
      googlePlay: GOOGLE_PLAY,
      appStore: null,
      testFlight: TESTFLIGHT,
      harmonyOS: null,
    };
    const withBeta = { ...without, harmonyOS: HARMONY_BETA };
    expect(mobileAppTarget('harmonyos', without)).toBe('/download/');
    expect(mobileAppTarget('harmonyos', withBeta)).toBe(HARMONY_BETA);
    expect(mobileAppTarget('android', withBeta)).toBe(GOOGLE_PLAY);
  });

  it('商店地址与下载页入口同源：App Store 只在已上架时给地址，上架前给 TestFlight 公开邀请', () => {
    expect(mobileAppStores()).toEqual({
      googlePlay: GOOGLE_PLAY,
      appStore: null,
      testFlight: TESTFLIGHT,
      harmonyOS: null,
    });
    expect(mobileAppStores(true)).toEqual({
      googlePlay: GOOGLE_PLAY,
      appStore: APP_STORE,
      testFlight: null,
      harmonyOS: null,
    });
  });
});

describe('手机扫码落地页', () => {
  it('App Store 上架后，扫码落地页和下载页均显示可打开的产品链接', async () => {
    const listed = downloads.iosDownloadTarget(true);
    const lookup = vi.spyOn(downloads, 'iosDownloadTarget').mockReturnValue(listed);
    try {
      const container = await createContainer();
      const gateway = await container.renderToString(GetPage);
      const download = await container.renderToString(DownloadPage, { props: { locale: 'en-US' } });
      for (const [html, selector, label] of [
        [gateway, '[data-store="ios"]', 'Download on the'],
        [download, '[data-download-store="ios"]', DOWNLOAD_PAGE.iphoneButton['en-US']],
      ]) {
        const link = new JSDOM(html).window.document.querySelector(selector);
        expect(link?.getAttribute('href')).toBe(APP_STORE);
        expect(link?.textContent).toContain(label);
        expect(link?.matches('[data-store-pending], [data-download-pending]')).toBe(false);
      }
      // Once listed, the TestFlight note is gone from the download page.
      expect(new JSDOM(download).window.document.querySelector('[data-download-note]')).toBeNull();
    } finally {
      lookup.mockRestore();
    }
  });

  it('鸿蒙测试邀请配置后，扫码落地页和下载页都给出邀请链接', async () => {
    const lookup = vi.spyOn(downloads, 'harmonyOSDownloadUrl').mockReturnValue(HARMONY_BETA);
    try {
      const container = await createContainer();
      const gateway = new JSDOM(await container.renderToString(GetPage)).window.document;
      const download = new JSDOM(
        await container.renderToString(DownloadPage, { props: { locale: 'zh-CN' } }),
      ).window.document;
      const button = gateway.querySelector('[data-store="harmonyos"]');
      expect(button?.getAttribute('href')).toBe(HARMONY_BETA);
      expect(button?.textContent).toContain('AppGallery');
      const entry = download.querySelector('#harmonyos');
      expect(entry?.getAttribute('href')).toBe(HARMONY_BETA);
      expect(entry?.getAttribute('data-download-store')).toBe('harmonyos');
      expect(entry?.hasAttribute('data-download-pending')).toBe(false);
      expect(entry?.textContent).toContain(DOWNLOAD_PAGE.harmonyOSBeta['zh-CN']);
    } finally {
      lookup.mockRestore();
    }
  });

  it('鸿蒙测试邀请未配置：鸿蒙 5 及以上扫码在绘制前换到下载页', () => {
    const visit = scan({ userAgent: UA.harmony });
    expect(visit.replaced).toBe('/download/');
    expect(visit.platform).toBeUndefined();
    expect(visit.settle()).toBeNull();
  });

  it('Android 留在只含 Google Play 按钮的页面，加载后自动前往 Google Play', () => {
    for (const navigator of [{ userAgent: UA.android }, { userAgent: UA.wechatAndroid }]) {
      const visit = scan(navigator);
      expect(visit.replaced, navigator.userAgent).toBeNull();
      expect(visit.platform, navigator.userAgent).toBe('android');
      expect(visit.settle(), navigator.userAgent).toBe(GOOGLE_PLAY);
    }
  });

  it('App Store 未上架：iPhone／iPad 留在只含 TestFlight 按钮的页面，加载后自动前往 TestFlight 公开邀请', () => {
    for (const navigator of [
      { userAgent: UA.iphone },
      { userAgent: UA.mac, platform: 'MacIntel', maxTouchPoints: 5 },
    ]) {
      const visit = scan(navigator);
      expect(visit.replaced, navigator.userAgent).toBeNull();
      expect(visit.platform, navigator.userAgent).toBe('ios');
      expect(visit.settle(), navigator.userAgent).toBe(TESTFLIGHT);
    }
  });

  it('「加入测试版」按访客语言替换：本地保存偏好优先，其次浏览器语言', () => {
    expect(scan({ userAgent: UA.iphone, languages: ['zh-CN'] }).pendingCaption).toBe('加入测试版');
    expect(scan({ userAgent: UA.iphone, languages: ['zh-HK'] }).pendingCaption).toBe('加入測試版');
    expect(scan({ userAgent: UA.iphone, languages: ['ja-JP'] }).pendingCaption).toBe(
      'Join the beta on',
    );
    expect(scan({ userAgent: UA.iphone, languages: ['en-US'] }, 'zh-hans').pendingCaption).toBe(
      '加入测试版',
    );
  });

  it('商店已被拉起、或从往返缓存回到本页时不再自动跳，留下按钮供手动点', () => {
    expect(scan({ userAgent: UA.android }).settle({ leave: true })).toBeNull();
    expect(scan({ userAgent: UA.android }).settle({ restored: true })).toBeNull();
  });

  it('认不出是手机的设备在绘制前换到下载页，不展示本页也不再定时跳转', () => {
    for (const navigator of [
      { userAgent: UA.mac, platform: 'MacIntel', maxTouchPoints: 0 },
      { userAgent: UA.windows },
      { userAgent: '' },
    ]) {
      const visit = scan(navigator);
      expect(visit.replaced, navigator.userAgent).toBe('/download/');
      expect(visit.platform, navigator.userAgent).toBeUndefined();
      expect(visit.settle(), navigator.userAgent).toBeNull();
    }
  });

  it('不承载正文、不进索引；脚本不可用时列 TestFlight、Google Play 与下载页，不给 App Store 产品页与 APK', () => {
    const html = readBuild('get/index.html');
    const page = new JSDOM(html).window.document;

    expect(page.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex');
    expect(
      [...page.querySelectorAll('nav [data-store]')].map((link) => [
        link.getAttribute('data-store'),
        link.getAttribute('href'),
      ]),
    ).toEqual([
      ['ios', TESTFLIGHT],
      ['google-play', GOOGLE_PLAY],
      ['all', '/download/'],
    ]);
    expect(page.querySelector('[data-store="ios"]')?.textContent).toContain('Join the beta on');
    expect(page.querySelector('[data-store="ios"]')?.textContent).toContain('TestFlight');
    expect(page.querySelector('[data-store-pending]')).toBeNull();
    expect(html).not.toContain('apps.apple.com');
    expect(html).not.toContain('.apk');
    expect(readBuild('sitemap-0.xml')).not.toContain('/get/');
  });
});

describe('下载页二维码', () => {
  it('二维码编码正式站点的固定落地地址，构建期生成、结果确定', () => {
    expect(MOBILE_APP_PATH).toBe('/get/');
    expect(mobileAppLinkUrl()).toBe('https://pressay.ai/get/');
    const qr = mobileAppQr();
    // 23 bytes, correction level M, in version 2 (25 modules), 4 modules with quiet areas on each side.
    expect(qr.size).toBe(33);
    expect(qr.path).toMatch(/^(?:M\d+ \d+h1v1h-1z)+$/u);
    expect(mobileAppQr()).toEqual(qr);
    expect(mobileAppQr('https://pressay.ai/other/').path).not.toBe(qr.path);
  });

  it('三语下载页的手机端卡片都带同一张二维码与本语言说明', async () => {
    const container = await createContainer();
    const captions = {
      'zh-CN': '手机扫码下载',
      'en-US': 'Scan to download',
      'zh-TW': '手機掃碼下載',
    };
    for (const locale of SITE_LOCALES) {
      const html = await container.renderToString(DownloadPage, {
        props: { locale },
        request: new Request(`https://pressay.ai/${PREFIXES[locale]}/download/`),
      });
      const page = new JSDOM(html).window.document;
      const figure = page.querySelector('[aria-labelledby="download-mobile"] [data-download-qr]');
      expect(figure?.getAttribute('data-download-qr'), locale).toBe('https://pressay.ai/get/');
      expect(figure?.querySelector('figcaption')?.textContent, locale).toBe(captions[locale]);
      expect(figure?.querySelector('svg path')?.getAttribute('d'), locale).toBe(mobileAppQr().path);
      expect(figure?.querySelector('svg')?.getAttribute('aria-label'), locale).toBeTruthy();
      expect(
        page.querySelector('[aria-labelledby="download-desktop"] [data-download-qr]'),
        locale,
      ).toBeNull();
    }
  });
});
