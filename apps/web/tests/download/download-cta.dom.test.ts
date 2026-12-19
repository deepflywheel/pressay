// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOWNLOAD_CTA } from '../../src/content/download';
import { LOCALES, pageHtml } from '../support/site';

function scriptContaining(html: string, marker: string): string {
  const scripts = [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gu)].map(
    (match) => match[1] ?? '',
  );
  const script = scripts.find((value) => value.includes(marker));
  if (!script) throw new Error(`构建产物缺少运行脚本：${marker}`);
  return script;
}

function loadPage(html: string): void {
  document.open();
  // jsdom will execute inline scripts immediately when using document.write; this suite should handle fetch/localStorage.
  // The dummy is ready to execute the target script accurately, so first remove all scripts, and then manually evaluate the script once.
  document.write(html.replaceAll(/<script(?:\s[^>]*)?>[\s\S]*?<\/script>/gu, ''));
  document.close();
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.innerHTML = '<head></head><body></body>';
});

/**
 * The build artifact still contains inline scripts. The login process, footer language menu, and account menu have been moved to the HeroUI interaction island.
 * Its behavior is covered by three sets of test cases: login-flow.dom, language-menu-dom, and account-menu-dom, each covering different components.
 */
describe('网站构建产物的 DOM 行为', () => {
  const cases = [
    {
      name: '荣耀 Android Chrome',
      platform: 'Linux armv8l',
      ua: 'Mozilla/5.0 (Linux; Android 14; HONOR PGT-AN10) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36',
      expected: 'android',
    },
    {
      name: '荣耀微信内嵌浏览器，无 Client Hints',
      platform: 'Linux aarch64',
      ua: 'Mozilla/5.0 (Linux; Android 12; ANY-AN00 Build/HONORANY-AN00) AppleWebKit/537.36 Version/4.0 Chrome/112.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.49',
      expected: 'android',
    },
    {
      name: 'Android Client Hints',
      platform: 'Linux x86_64',
      hints: 'Android',
      expected: 'android',
    },
    {
      name: 'Android UA 优先于 Windows 特征',
      platform: 'Win32',
      hints: 'Windows',
      ua: 'Mozilla/5.0 (Linux; Android 14) Mobile',
      expected: 'android',
    },
    {
      name: 'iPhone Safari',
      platform: 'iPhone',
      ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari/604.1',
      expected: 'ios',
    },
    {
      name: 'iPad 移动模式',
      platform: 'iPad',
      ua: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) Mobile Safari/604.1',
      expected: 'ios',
    },
    { name: 'iPod', platform: 'iPod', expected: 'ios' },
    {
      name: 'iPad 桌面模式',
      platform: 'MacIntel',
      touch: 5,
      ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15',
      expected: 'ios',
    },
    { name: 'Windows 平台', platform: 'Win32', expected: 'windows' },
    { name: 'Windows Client Hints', hints: 'Windows', expected: 'windows' },
    { name: 'Windows UA', ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', expected: 'windows' },
    { name: 'Mac 平台', platform: 'MacIntel', expected: 'mac' },
    { name: 'macOS Client Hints', hints: 'macOS', expected: 'mac' },
    { name: 'Mac UA', ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', expected: 'mac' },
    {
      name: 'Linux',
      platform: 'Linux x86_64',
      ua: 'Mozilla/5.0 (X11; Linux x86_64)',
      expected: 'generic',
    },
    { name: '空设备信息', expected: 'generic' },
    { name: '未知平台', platform: 'Unknown', hints: '', expected: 'generic' },
  ] as const;

  it.each(cases)(
    '使用 $name 访问首页时，三语下载文案与演示操作提示均与识别出的设备一致',
    (sample) => {
      const { expected } = sample;
      const device: { platform?: string; hints?: string; ua?: string; touch?: number } = sample;
      try {
        Object.defineProperty(navigator, 'platform', {
          configurable: true,
          value: device.platform ?? '',
        });
        Object.defineProperty(navigator, 'userAgent', {
          configurable: true,
          value: device.ua ?? '',
        });
        Object.defineProperty(navigator, 'maxTouchPoints', {
          configurable: true,
          value: device.touch ?? 0,
        });
        Object.defineProperty(navigator, 'userAgentData', {
          configurable: true,
          value: device.hints === undefined ? undefined : { platform: device.hints },
        });
        for (const { locale, prefix } of LOCALES) {
          const html = pageHtml(prefix, '');
          loadPage(html);
          window.eval(scriptContaining(html, 'const system = detectBrowserPlatform(navigator)'));
          const labels = [...document.querySelectorAll('[data-download-label]')];
          expect(labels).toHaveLength(3);
          const hint = document.querySelector('[data-reply-hint]')!.textContent;
          expect(document.querySelector('[data-device-hint]')).toBeNull();
          expect(document.querySelector('.other-platforms')?.getAttribute('href')).toBe(
            `/${prefix}/download/`,
          );
          if (expected === 'mac') expect(hint).toContain('Fn');
          else if (expected === 'windows') expect(hint).toMatch(/右 Alt|right Alt/u);
          else expect(hint).not.toMatch(/Fn|Alt/u);
          for (const label of labels) {
            expect(label.textContent, `${prefix} ${sample.name}`).toBe(
              DOWNLOAD_CTA[expected][locale],
            );
            expect(label.closest('a')?.getAttribute('href')).toBe(`/${prefix}/download/`);
          }
        }
      } finally {
        for (const key of ['platform', 'userAgent', 'maxTouchPoints', 'userAgentData'])
          Reflect.deleteProperty(navigator, key);
      }
    },
  );

  it.each(['Android', 'iPhone', 'Win32', 'MacIntel'])(
    '固定平台下载卡片不随 %s 访问设备变化',
    (platform) => {
      try {
        Object.defineProperty(navigator, 'platform', { configurable: true, value: platform });
        Object.defineProperty(navigator, 'userAgent', { configurable: true, value: '' });
        for (const { prefix } of LOCALES) {
          const html = pageHtml(prefix, 'download');
          loadPage(html);
          const before = document.querySelector('main')?.innerHTML;
          expect(before).toBeTruthy();
          window.eval(scriptContaining(html, 'const system = detectBrowserPlatform(navigator)'));
          expect(document.querySelector('main')?.innerHTML).toBe(before);
        }
      } finally {
        Reflect.deleteProperty(navigator, 'platform');
        Reflect.deleteProperty(navigator, 'userAgent');
      }
    },
  );

  it('无 JavaScript 时三语三个入口都显示通用文案', () => {
    expect(DOWNLOAD_CTA.generic).toEqual({
      'zh-CN': '下载 Pressay',
      'en-US': 'Download Pressay',
      'zh-TW': '下載 Pressay',
    });
    for (const { locale, prefix } of LOCALES) {
      loadPage(pageHtml(prefix, ''));
      const labels = [...document.querySelectorAll('[data-download-label]')];
      expect(labels).toHaveLength(3);
      for (const label of labels) expect(label.textContent).toBe(DOWNLOAD_CTA.generic[locale]);
    }
  });
});
