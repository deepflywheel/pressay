import { deletionCopy } from '@pressay/contracts';
import { expect, test } from '../fixtures';
import { mockBilling } from '../billing-fixture';
import { BILLING_COPY } from '../../../src/content/billing';
import { PAGE_SLUGS } from '../../../src/lib/site-pages';
import type { Locator } from '@playwright/test';

/** WCAG 2.2 1.4.3: The browser parses colors, synthesizes the ancestral surface, and then calculates the actual contrast based on the relative brightness of sRGB. */
function readableTextFailures(scope: Locator) {
  return scope.evaluate((root) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    type Color = [red: number, green: number, blue: number, alpha: number];
    const colors = new Map<string, Color>();
    const rgba = (color: string): Color => {
      const cached = colors.get(color);
      if (cached) return cached;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 1, 1);
      const pixels = ctx.getImageData(0, 0, 1, 1).data;
      const alpha = pixels[3]! / 255;
      const premultiplied: Color = [
        pixels[0]! * alpha,
        pixels[1]! * alpha,
        pixels[2]! * alpha,
        alpha,
      ];
      colors.set(color, premultiplied);
      return premultiplied;
    };
    const over = ([r, g, b, a]: Color, [br, bg, bb, ba]: Color): Color => {
      const remaining = 1 - a;
      return [r + br * remaining, g + bg * remaining, b + bb * remaining, a + ba * remaining];
    };
    const opacity = ([r, g, b, a]: Color, factor: number): Color => [
      r * factor,
      g * factor,
      b * factor,
      a * factor,
    ];
    const luminance = (rgb: number[]) =>
      rgb
        .slice(0, 3)
        .map((c) => c / 255)
        .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
        .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i]!, 0);
    const result = [];
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (
        !(el instanceof HTMLElement) ||
        el.closest(
          '[hidden], [aria-hidden="true"], .sr-only, :disabled, [aria-disabled="true"], .button, .chip, .field-error, .label, .eyebrow',
        )
      )
        continue;
      const text = [...el.childNodes]
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent)
        .join('')
        .trim();
      if (!text || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const style = getComputedStyle(el);
      let fg = rgba(style.color);
      if (fg[3] === 0) continue;
      let bg: Color = [0, 0, 0, 0];
      let scale = 1;
      // CSS opacity affects the entire element, including its synthesized descendants.
      for (let parent: HTMLElement | null = el; parent; parent = parent.parentElement) {
        const css = parent === el ? style : getComputedStyle(parent);
        const surface = rgba(css.backgroundColor);
        const factor = Number(css.opacity);
        fg = opacity(over(fg, surface), factor);
        bg = opacity(over(bg, surface), factor);
        if (css.transform !== 'none') {
          const m = new DOMMatrix(css.transform);
          scale *= Math.hypot(m.a, m.b);
        }
      }
      const white: Color = [255, 255, 255, 1];
      const a = luminance(over(fg, white));
      const b = luminance(over(bg, white));
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      const size = parseFloat(style.fontSize) * scale;
      const required =
        size >= 24 || (size >= 18.667 && parseFloat(style.fontWeight) >= 700) ? 3 : 4.5;
      if (ratio < required)
        result.push({ text: text.slice(0, 80), class: el.className, ratio, required });
    }
    return result;
  });
}

async function expectReadableText(scope: Locator) {
  expect(
    await readableTextFailures(scope),
    '自有正文须达到 WCAG AA；HeroUI 控件与品牌眉题另验上游默认配色',
  ).toEqual([]);
}

/** User decision to retain HeroUI default colors: Even if the upstream combination does not achieve the required contrast, the colors should not be changed. */
async function expectDefaultControls(scope: Locator) {
  const failures = await scope.evaluate((root) => {
    const result = [];
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const normalized = (color: string) => {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data].join(',');
    };
    for (const el of [root, ...root.querySelectorAll('*')]) {
      if (!(el instanceof HTMLElement) || !el.checkVisibility({ checkVisibilityCSS: true }))
        continue;
      const css = getComputedStyle(el);
      const variable = (name: string) => css.getPropertyValue(`--${name}`).trim();
      let expectedColor: string | undefined;
      let expectedBackground: string | undefined;
      if (el.matches('.button--primary, .button--secondary, .button--danger')) {
        const color = el.matches('.button--primary')
          ? 'accent'
          : el.matches('.button--danger')
            ? 'danger'
            : 'default';
        const active = el.matches(':hover, :active, [data-hovered="true"], [data-pressed="true"]');
        expectedBackground = variable(active ? `${color}-hover` : color);
        expectedColor = variable(
          color === 'default' ? 'accent-soft-foreground' : `${color}-foreground`,
        );
      } else if (
        el.matches(
          '.field-error, .label--invalid, [data-invalid="true"] .label, [aria-invalid="true"] .label',
        )
      ) {
        expectedColor = variable('danger');
      } else if (el.matches('.eyebrow')) expectedColor = variable('accent');
      else if (el.matches('.chip--accent.chip--soft .chip__label'))
        expectedColor = variable('accent-soft-foreground');
      if (expectedColor && normalized(css.color) !== normalized(expectedColor))
        result.push({ class: el.className, actual: css.color, expected: expectedColor });
      if (expectedBackground && normalized(css.backgroundColor) !== normalized(expectedBackground))
        result.push({
          class: el.className,
          actual: css.backgroundColor,
          expected: expectedBackground,
        });
    }
    return result;
  });
  expect(failures, 'HeroUI 控件普通、悬停与错误状态保留默认配色').toEqual([]);
}

test('正文对比度计入文字和祖先的透明度', async ({ page }) => {
  await page.setContent(`
    <body style="background: white; color: black">
      <p>opaque text</p>
      <p style="opacity: 0.1">faded text</p>
      <div style="opacity: 0.5">
        <p style="background: white; opacity: 0.5">faded group</p>
      </div>
    </body>
  `);
  const failures = await readableTextFailures(page.locator('body'));

  expect(failures.map(({ text }) => text)).toEqual(['faded text', 'faded group']);
  expect(failures[0]?.ratio).toBeCloseTo(1.25, 2);
  expect(failures[1]?.ratio).toBeCloseTo(1.83, 2);
});

for (const [prefix, locale] of [
  ['en', 'en-US'],
  ['zh-hans', 'zh-CN'],
  ['zh-hant', 'zh-TW'],
] as const) {
  for (const width of [390, 1440])
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`pressay-rf-2026-11-05-12：官网文字 ${prefix} ${width}px ${colorScheme}：页面字阶与对比度`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await mockBilling(page);
        const paths = [
          '',
          ...PAGE_SLUGS.filter(
            (slug) => !['login', 'login-complete', 'desktop-login', 'claim-pro'].includes(slug),
          ),
          'download/ready',
          'download/windows/ready',
          '404',
        ];
        for (const path of paths) {
          await page.goto(`/${prefix}/${path}${path ? '/' : ''}`);
          if (path === 'subscribe') {
            await expect(page.getByRole('radiogroup')).toBeVisible();
            await expect(page.locator('[data-billing-page] .button--primary')).toBeDisabled();
          }
          if (path === 'pricing') {
            await expect(page.locator('[data-price-primary]')).toBeVisible();
            const trigger = page.locator('[data-faq] button').first();
            // Hydration replaces the disabled, expanded FAQ with the interactive accordion.
            await expect(trigger).toBeEnabled();
            await trigger.scrollIntoViewIfNeeded();
            await trigger.click();
            await expect(trigger).toHaveAttribute('aria-expanded', 'true');
          }
          await expectReadableText(page.locator('body'));
          await expectDefaultControls(page.locator('body'));
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            path,
          ).toBe(true);
          if (path === 'help') {
            const mobile = width === 390;
            const answer = page.locator('main h3 + p').first();
            await expect(page.locator('main h2').first()).toHaveCSS(
              'font-size',
              mobile ? '27px' : '41.76px',
            );
            await expect(page.locator('main h3').first()).toHaveCSS(
              'font-size',
              mobile ? '19px' : '23px',
            );
            await expect(answer).toHaveCSS('font-size', mobile ? '16px' : '17px');
            await expect(answer).toHaveCSS('line-height', mobile ? '28px' : '29.75px');
          }
          if (path.startsWith('download/') && path.endsWith('ready')) {
            await expect(page.locator('.install-ready-caption').first()).toHaveCSS(
              'font-size',
              '16px',
            );
            await expect(page.locator('.install-ready-caption').first()).toHaveCSS(
              'line-height',
              '27.2px',
            );
          }
          if (path === 'updates') {
            // Each year is a heading above the current and historical releases.
            await expect(page.locator('.year > h2').first()).toHaveCSS(
              'font-size',
              width <= 800 ? '20px' : '24px',
            );
            const releases = page.locator('[data-release-version]');
            await expect(releases.first().locator('h3')).toHaveCSS(
              'font-size',
              width <= 800 ? '21px' : '26px',
            );
            await expect(releases.nth(1).locator('h3')).toHaveCSS(
              'font-size',
              width <= 800 ? '18px' : '20px',
            );
            await expect(releases.first().locator('time')).toHaveCSS(
              'font-size',
              width <= 800 ? '13px' : '14px',
            );
            await expect(releases.first().locator('li').first()).toHaveCSS(
              'font-size',
              width <= 800 ? '15px' : '16px',
            );
          }
        }
      });

      test(`pressay-rf-2026-11-05-12：登录与错码 ${prefix} ${width}px ${colorScheme}：输入、错误、冷却与重试可读`, async ({
        page,
      }, info) => {
        await page.setViewportSize({ width, height: 1000 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.route('**/api/**', (route) =>
          route.fulfill({ status: 401, json: { code: 'unauthorized' } }),
        );
        await page.route('**/api/v1/browser/auth/email-otp/challenges', (route) =>
          route.fulfill({
            json: { challengeToken: 'typography-challenge', resendAfterSeconds: 60 },
          }),
        );
        await page.route('**/api/v1/auth/website-sessions', (route) =>
          route.fulfill({ status: 400, json: { code: 'otp_invalid' } }),
        );
        await page.goto(`/${prefix}/login/`);

        await expect(page.locator('[data-send]')).toBeEnabled();
        await expectReadableText(page.locator('body'));
        await expectDefaultControls(page.locator('body'));
        await page.locator('[data-google]').hover();
        await expectDefaultControls(page.locator('[data-google]'));
        await page.locator('[data-email-form] button[type=submit]').click();

        await expect(page.locator('[data-email-form] input:invalid')).toBeVisible();
        await expectReadableText(page.locator('body'));
        await expectDefaultControls(page.locator('body'));
        await page.locator('input[name=email]').fill('owner@example.com');
        await page.locator('[data-email-form] button[type=submit]').click();

        await expect(page.locator('[data-code-form]')).toBeVisible();
        await expect(page.locator('[data-resend]')).toBeDisabled();
        await page.locator('input[name=code]').fill('123456');
        await page.locator('[data-code-form] button[type=submit]').click();

        await expect(page.locator('[data-code-error]')).toBeVisible();
        await expect(page.locator('input[name=code]')).toBeFocused();
        await expectReadableText(page.locator('body'));
        await expectDefaultControls(page.locator('body'));
        await page.screenshot({ path: info.outputPath('otp-error.png'), fullPage: true });
        await page.locator('input[name=code]').fill('654321');

        await expect(page.locator('[data-code-error]')).toBeHidden();
        await page.route('**/api/v1/auth/website-sessions', (route) =>
          route.fulfill({ status: 503, json: { code: 'upstream_unavailable' } }),
        );
        await page.locator('[data-code-form] button[type=submit]').click();

        await expect(page.locator('[data-message]')).not.toBeEmpty();
        await expectReadableText(page.locator('body'));
        await expectDefaultControls(page.locator('body'));
      });

      test(`pressay-rf-2026-11-05-12：账单弹窗 ${prefix} ${width}px ${colorScheme}：账户、删号验证码与失败可读`, async ({
        page,
      }, info) => {
        await mockBilling(page, true);
        await page.setViewportSize({ width, height: 1000 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.route('**/api/v1/browser/auth/email-otp/challenges', (route) =>
          route.fulfill({
            json: { challengeToken: 'typography-challenge', resendAfterSeconds: 60 },
          }),
        );
        await page.route('**/api/v1/me/deletion-auth', (route) =>
          route.fulfill({
            json:
              route.request().postDataJSON().action === 'options'
                ? { kind: 'options', current: 'email_otp', methods: ['email_otp'] }
                : { kind: 'verified', proof: 'x'.repeat(43) },
          }),
        );
        await page.route('**/api/v1/me', (route) =>
          route.fulfill({ status: 503, json: { code: 'upstream_unavailable' } }),
        );
        let release!: () => void;
        const loading = new Promise<void>((resolve) => {
          release = resolve;
        });
        await page.route('**/api/v1/billing/account', async (route) => {
          await loading;
          await route.fallback();
        });
        await page.goto(`/${prefix}/billing-subscription/`);
        const panel = page.locator('[data-billing-page]');

        await expect(panel.locator('p[role="status"]')).toBeVisible();
        await expectReadableText(page.locator('body'));
        release();
        await page.unroute('**/api/v1/billing/account');

        await expect(panel.locator('[data-billing-payment]')).toBeVisible();
        await expect(panel.locator('h1')).toHaveCSS('font-size', width === 390 ? '32px' : '48px');
        await expect(panel.locator('.billing-section h2').first()).toHaveCSS('font-size', '20px');
        await expectReadableText(page.locator('body'));
        await expectDefaultControls(page.locator('body'));
        await panel
          .getByRole('button', { name: BILLING_COPY.deleteAccount[locale], exact: true })
          .click();
        const dialog = page.getByRole('alertdialog');
        const ui = deletionCopy(locale);
        await dialog.getByRole('button', { name: BILLING_COPY.sendCode[locale] }).click();
        await dialog.getByLabel(BILLING_COPY.code[locale], { exact: true }).fill('123456');
        await dialog.getByRole('button', { name: ui.verify, exact: true }).click();
        await dialog.getByRole('button', { name: ui.remove, exact: true }).click();

        await expect(dialog.getByRole('alert')).toBeVisible();
        await expectReadableText(dialog);
        await expectDefaultControls(dialog);

        expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        await page.screenshot({ path: info.outputPath('delete-error.png'), fullPage: true });
        await dialog
          .getByRole('button', { name: BILLING_COPY.dismiss[locale], exact: true })
          .focus();
        await page.keyboard.press('Enter');

        await expect(dialog).toBeHidden();
        await page.route('**/api/v1/billing/portal-sessions', (route) =>
          route.fulfill({ status: 503, json: { code: 'upstream_unavailable' } }),
        );
        await panel
          .getByRole('button', { name: BILLING_COPY.receipt[locale], exact: true })
          .click();

        await expect(panel.getByRole('alert')).toBeVisible();
        await expectReadableText(page.locator('body'));
        await expectDefaultControls(page.locator('body'));
      });
    }
}
