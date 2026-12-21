import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { DOWNLOAD_PAGE } from '../../src/content/download';
import { HOME_PRIVACY } from '../../src/content/home';
import { pick } from '../../src/content/locale-copy';
import { iosListed } from '../../src/lib/downloads';
import { SEO_ENTITY } from '../../src/lib/seo';
import { LOCALES, pageHtml, read, renders } from '../support/site';

describe('下载入口', () => {
  const source = read('src/components/download-page.astro');

  it('三语下载页标题下方直接显示源码与同语言数据流向链接', () => {
    for (const { locale, prefix } of LOCALES) {
      const doc = new JSDOM(pageHtml(prefix, 'download')).window.document;
      const links = doc.querySelectorAll('main h1 + .download-references a');
      expect([...links].map((link) => link.getAttribute('href'))).toEqual([
        'https://github.com/deepflywheel/pressay',
        `/${prefix}/trust/`,
      ]);
      expect([...links].map((link) => link.textContent?.trim())).toEqual([
        pick(locale, HOME_PRIVACY.github),
        pick(locale, HOME_PRIVACY.dataFlow),
      ]);
      expect(links[0]?.getAttribute('rel')).toContain('noopener');
    }
  });

  it('公开下载严格取已激活 feed 版本；iPhone 链实体表的 App Store 产品页，Android 分别提供 Google Play 与已激活的版本化 APK', () => {
    const downloadUrls = read('src/lib/downloads.ts');

    expect(source).toContain('desktopDownloads()');
    expect(downloadUrls).not.toContain('desktop/package.json');
    expect(downloadUrls).toContain('PRESSAY_MACOS_RELEASE_VERSION');
    expect(downloadUrls).toContain('PRESSAY_WINDOWS_RELEASE_VERSION');
    expect(downloadUrls).toContain('PRESSAY_ANDROID_RELEASE_VERSION');
    const appStore = SEO_ENTITY.stores.find((store) => store.platform === 'ios')?.url;

    expect(appStore).toBe('https://apps.apple.com/app/id6793432219');
    expect(source).not.toContain('PRESSAY_IOS_TESTFLIGHT_URL');
    for (const { prefix, locale } of LOCALES) {
      const html = pageHtml(prefix, 'download');
      expect(html, `${prefix} 下载页缺 macOS 版本化链接`).toContain('Pressay-1.8.0.dmg');
      expect(html, `${prefix} 下载页缺 macOS 就绪路径`).toContain(`/${prefix}/download/ready/`);
      expect(html, `${prefix} 下载页缺 Windows 就绪路径`).toContain(
        `/${prefix}/download/windows/ready/`,
      );
      expect(pageHtml(prefix, 'download/ready'), `${prefix} macOS 就绪页缺手动重试链接`).toContain(
        'Pressay-1.8.0.dmg',
      );
      expect(
        pageHtml(prefix, 'download/windows/ready'),
        `${prefix} Windows 就绪页缺手动重试链接`,
      ).toContain('Pressay-1.8.0-windows.exe');
      expect(html, `${prefix} 下载页缺 Windows 版本化链接`).toContain('Pressay-1.8.0-windows.exe');
      const doc = new JSDOM(html).window.document;
      // The product page cannot be opened before launching on the App Store: The iPhone button opens the public TestFlight beta instead, with a note on the beta.
      expect(
        [...doc.querySelectorAll('a[href*="apps.apple.com"]')].map((link) =>
          link.getAttribute('href'),
        ),
        `${prefix} iPhone 卡片`,
      ).toEqual(iosListed ? [appStore] : []);
      expect(
        doc.querySelector('[data-download-pending="ios"]'),
        `${prefix} iPhone 卡片`,
      ).toBeNull();
      expect(
        doc.querySelector('a[data-download-store="testflight"]')?.getAttribute('href') ?? null,
        `${prefix} iPhone TestFlight`,
      ).toBe(iosListed ? null : 'https://testflight.apple.com/join/gNFpgVwc');
      expect(
        doc.querySelector('[data-download-note="testflight"]')?.textContent?.trim() ?? null,
        `${prefix} TestFlight 说明`,
      ).toBe(iosListed ? null : pick(locale, DOWNLOAD_PAGE.iosTestFlightNote));
      const harmony = doc.querySelector('#harmonyos');
      expect(harmony?.getAttribute('data-download-pending'), `${prefix} 鸿蒙`).toBe('harmonyos');
      expect(harmony?.hasAttribute('href'), `${prefix} 鸿蒙不给链接`).toBe(false);
      expect(harmony?.classList.contains('download-more-link'), `${prefix} 鸿蒙是次要入口`).toBe(
        true,
      );
      expect(harmony?.textContent?.trim()).toBe(pick(locale, DOWNLOAD_PAGE.harmonyOSPending));
      const play = doc.querySelector('a[data-download-store="google-play"]');
      expect(play?.getAttribute('href')).toBe(
        'https://play.google.com/store/apps/details?id=com.deepflywheel.pressay',
      );
      expect(play?.hasAttribute('download')).toBe(false);
      // Store buttons carry one line of text, like the desktop buttons: no badge caption.
      expect(play?.textContent?.trim()).toBe(pick(locale, DOWNLOAD_PAGE.androidButton));
      const ios = doc.querySelector('#ios');
      expect(ios?.textContent?.trim()).toBe(
        pick(locale, iosListed ? DOWNLOAD_PAGE.iphoneButton : DOWNLOAD_PAGE.iphoneBetaButton),
      );
      for (const [id, icon] of Object.entries({
        macos: 'apple',
        windows: 'windows',
        ios: 'apple-logo',
        android: 'google-play',
        apk: 'android',
        harmonyos: 'harmonyos',
      })) {
        expect(doc.querySelector(`#${id} img`)?.getAttribute('src'), prefix).toBe(
          `/platform-icons/${icon}.svg`,
        );
      }
      expect(doc.querySelector('.download-store-badge'), `${prefix} 按钮不带小字`).toBeNull();
      const mobile = doc.querySelector('[aria-labelledby="download-mobile"]')!;
      expect(
        [...mobile.querySelectorAll('.download-platform-button')].map((button) => button.id),
      ).toEqual(['ios', 'android']);
      expect([...mobile.querySelectorAll('.download-more-link')].map((link) => link.id)).toEqual([
        'apk',
        'harmonyos',
      ]);
      expect(doc.querySelector('#apk')?.textContent?.trim()).toBe(
        `${pick(locale, DOWNLOAD_PAGE.apkLink)}›`,
      );
      // Snapshot taken when local build is not injected with feed: Android defaults to 1.8.0, cards directly given versioned APK.
      expect(
        doc.querySelector('[data-download-pending="android"]'),
        `${prefix} Android 已激活却标即将推出`,
      ).toBeNull();
      expect(
        doc.querySelector('a[data-download-apk]')?.getAttribute('href'),
        `${prefix} Android APK`,
      ).toBe('https://pressay.ai/releases/android/1.8.0/Pressay-1.8.0.apk');
      // Four equally weighted HeroUI outline lg buttons; the APK and HarmonyOS entries are quiet links below them.
      const buttons = [...doc.querySelectorAll('.download-platform-button')];
      expect(buttons, `${prefix} 下载页按钮数`).toHaveLength(4);
      expect(
        doc.querySelectorAll(
          '[data-download-file], [data-download-store], [data-download-apk], [data-download-pending]',
        ),
        `${prefix} 下载入口数`,
      ).toHaveLength(6);
      for (const button of buttons) {
        expect([...button.classList], `${prefix} 下载卡按钮形制`).toEqual(
          expect.arrayContaining(['button', 'button--outline', 'button--lg', 'button--full-width']),
        );
        expect(
          button.classList.contains('button--secondary'),
          `${prefix} 下载卡按钮不取 secondary`,
        ).toBe(false);
      }
    }
  });

  it('三语下载页仅显示选择下载标题并移除卡片下方备注', () => {
    for (const { locale, prefix } of LOCALES) {
      const html = pageHtml(prefix, 'download');
      expect(renders(html, pick(locale, DOWNLOAD_PAGE.heading)), `${prefix} 缺下载标题`).toBe(true);
      const doc = new JSDOM(html).window.document;
      expect(doc.querySelector('h1.site-title')?.textContent).toBe(
        pick(locale, DOWNLOAD_PAGE.heading),
      );
      expect(doc.querySelectorAll('.download-devices svg[aria-hidden]')).toHaveLength(2);
      expect(doc.querySelectorAll('.download-devices image')).toHaveLength(4);
      expect(doc.querySelector('.page-subtitle')).toBeNull();
      expect(doc.querySelector('.download-group-notes, .download-notes')).toBeNull();
      expect(doc.querySelector('main a[href$="/updates/"]')).toBeNull();
    }
  });
});
