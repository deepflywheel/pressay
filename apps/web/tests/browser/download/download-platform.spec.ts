import { DOWNLOAD_CTA } from '../../../src/content/download';
import { LOCALES } from '../../support/site';
import { expect, test } from '../fixtures';

const devices = [
  {
    name: '荣耀 Android 微信',
    platform: 'Linux aarch64',
    ua: 'Mozilla/5.0 (Linux; Android 14; HONOR PGT-AN10) AppleWebKit/537.36 Chrome/112.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.49',
    touch: 5,
    expected: 'android',
  },
  {
    name: 'iPhone',
    platform: 'iPhone',
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile Safari/604.1',
    touch: 5,
    expected: 'ios',
  },
  {
    name: 'iPad 桌面模式',
    platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/18.0 Safari/605.1.15',
    touch: 5,
    expected: 'ios',
  },
  {
    name: 'iOS Client Hints 标准平台名',
    platform: '',
    hints: 'iOS',
    ua: '',
    touch: 5,
    expected: 'ios',
  },
  {
    name: 'Windows',
    platform: 'Win32',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    touch: 0,
    expected: 'windows',
  },
  {
    name: 'Mac',
    platform: 'MacIntel',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    touch: 0,
    expected: 'mac',
  },
  {
    name: 'macOS Client Hints 与 Windows UA 冲突',
    platform: 'Win32',
    hints: 'macOS',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    touch: 0,
    expected: 'mac',
  },
  {
    name: 'Linux Client Hints 与 Mac UA 冲突',
    platform: 'MacIntel',
    hints: 'Linux',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    touch: 0,
    expected: 'generic',
  },
  {
    name: 'iPad 缺少旧平台字段',
    platform: '',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    touch: 5,
    expected: 'ios',
  },
  {
    name: 'Android 桌面模式 Client Hints',
    platform: 'Linux x86_64',
    hints: 'Android',
    ua: 'Mozilla/5.0 (X11; Linux x86_64)',
    touch: 5,
    expected: 'android',
  },
  {
    name: 'Linux',
    platform: 'Linux x86_64',
    ua: 'Mozilla/5.0 (X11; Linux x86_64)',
    touch: 0,
    expected: 'generic',
  },
] as const;

for (const { locale, prefix } of LOCALES) {
  for (const device of devices) {
    test(`${prefix} 下载入口识别 ${device.name}`, async ({ context, page }) => {
      const signals = { ...device, hints: 'hints' in device ? device.hints : undefined };
      await context.addInitScript(({ platform, ua, touch, hints }) => {
        Object.defineProperty(navigator, 'userAgentData', {
          value: hints ? { platform: hints } : undefined,
        });
        Object.defineProperty(navigator, 'platform', { value: platform });
        Object.defineProperty(navigator, 'userAgent', { value: ua });
        Object.defineProperty(navigator, 'maxTouchPoints', { value: touch });
      }, signals);
      await page.goto(`/${prefix}/`);
      const labels = page.locator('[data-download-label]');

      await expect(labels).toHaveText(Array(3).fill(DOWNLOAD_CTA[device.expected][locale]));
      const trigger = {
        mac: /Fn/u,
        windows: /右 Alt|right Alt/u,
        android: /Pressay (键盘|鍵盤|Keyboard)/u,
        ios: /Pressay (键盘|鍵盤|Keyboard)/u,
        generic: /你说|你說|You say/u,
      }[device.expected];
      await expect(page.locator('[data-reply-hint]')).toHaveText(trigger);
      const hint = page.locator('[data-device-hint]');
      await expect(hint).toContainText(/Pressay (键盘|鍵盤|keyboard)/u);
      if (device.expected === 'mac') await expect(hint).toContainText('Fn');
      else if (device.expected === 'windows') await expect(hint).toContainText(/右 Alt|right Alt/u);
      else await expect(hint).toContainText(/快捷键|快速鍵|shortcut/u);
      for (const link of await page.locator('a:has([data-download-label])').all()) {
        await expect(link).toHaveAttribute('href', `/${prefix}/download/`);
      }
    });
  }

  test(`${prefix} 禁用 JavaScript 使用通用下载入口`, async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
    try {
      const page = await context.newPage();
      await page.goto(`/${prefix}/`);

      await expect(page.locator('[data-download-label]')).toHaveText(
        Array(3).fill(DOWNLOAD_CTA.generic[locale]),
      );
      await expect(page.locator('[data-device-hint]')).toContainText(/快捷键|快速鍵|shortcut/u);
    } finally {
      await context.close();
    }
  });
}

for (const { prefix } of LOCALES) {
  test(`${prefix} 宽屏对齐两种设备的下载入口，窄屏优先展示手机应用`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/${prefix}/download/`);
    await page.evaluate(() => document.fonts.ready);
    const desktop = page.locator('#macos');
    const mobile = page.locator('#ios');
    const qr = page.locator('[data-download-qr]');

    await expect(qr).toBeVisible();
    const left = (await desktop.boundingBox())!;
    const right = (await mobile.boundingBox())!;
    expect(left.x + left.width).toBeLessThan(right.x);
    expect(Math.abs(left.y - right.y)).toBeLessThanOrEqual(1);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(qr).toBeHidden();
    await expect(mobile).toBeInViewport({ ratio: 1 });
    await expect(page.locator('#android')).toBeInViewport({ ratio: 1 });
    expect((await desktop.boundingBox())!.y).toBeGreaterThan((await mobile.boundingBox())!.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
  });
}
