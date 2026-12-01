import { expect, test } from '../fixtures';
import { billingCatalog, mockBilling } from '../billing-fixture';
for (const width of [1728, 1280, 800, 390]) {
  for (const prefix of ['en', 'zh-hans', 'zh-hant']) {
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`${prefix} 定价页 ${width}px ${colorScheme} 三卡布局与购买层级`, async ({
        page,
      }, testInfo) => {
        await mockBilling(page);
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`/${prefix}/pricing/`, { waitUntil: 'domcontentloaded' });

        await expect(page.locator('[data-plan-cta="pro"]')).toBeEnabled();
        await expect(page.locator('main picture.scene-backdrop')).toHaveCount(0);
        const cards = page.locator('[data-plan]');

        await expect(cards).toHaveCount(3);
        for (const cta of await page.locator('[data-plan-cta]').all()) {
          expect((await cta.boundingBox())!.height).toBeGreaterThanOrEqual(48);
          await expect(cta).toHaveCSS('font-size', '16px');
        }
        for (const card of await cards.all()) {
          await expect(card).toHaveCSS('border-top-width', '1px');
          await expect(card).toHaveCSS('border-top-style', 'solid');
        }
        const surfaces = await cards.evaluateAll((nodes) =>
          nodes.map((node) => {
            const style = getComputedStyle(node);
            return { border: style.borderTopColor, background: style.backgroundColor };
          }),
        );

        expect(surfaces[0]).toEqual(surfaces[2]);
        expect(surfaces[1]!.border).not.toBe(surfaces[0]!.border);
        expect(surfaces[1]!.background).not.toBe(surfaces[0]!.background);
        await expect(cards.locator(':scope > .bg-surface-secondary')).toHaveCount(0);
        if (width >= 1280) {
          const card = await cards.first().boundingBox();
          expect(card!.width).toBeGreaterThan(340);
          const hero = await page.locator('.page-hero').boundingBox();
          expect(card!.y - (hero!.y + hero!.height)).toBeGreaterThanOrEqual(0);
        }
        const boxes = await Promise.all(
          ['free', 'pro', 'enterprise'].map((id) =>
            page.locator(`[data-plan="${id}"] [data-plan-action]`).boundingBox(),
          ),
        );
        if (width >= 1024)
          for (const box of boxes) expect(Math.abs(box!.y - boxes[0]!.y)).toBeLessThanOrEqual(1);
        else {
          expect(boxes[0]!.y).toBeLessThan(boxes[1]!.y);
          expect(boxes[1]!.y).toBeLessThan(boxes[2]!.y);
        }

        await expect(page.locator('[data-price-primary]')).toHaveText('$10.00');
        await expect(page.locator('[data-price-yearly]')).toHaveText(
          prefix === 'en'
            ? '/ month, billed yearly'
            : prefix === 'zh-hans'
              ? '/ 月，按年计费'
              : '/ 月，按年計費',
        );
        await expect(page.locator('[data-billing-tax]')).toHaveCount(0);
        await expect(page.locator('[data-price-monthly] strong')).toHaveText('$15.00');
        await expect(page.locator('[data-price-monthly]')).toContainText('$15.00');
        await expect(page.locator('[data-plan="enterprise"] [data-plan-price]')).toContainText(
          prefix === 'en' ? 'Custom pricing' : prefix === 'zh-hans' ? '定制定价' : '客製定價',
        );
        if (prefix === 'en')
          await expect(page.locator('[data-plan="enterprise"] [data-plan-price]')).toContainText(
            'Let’s discuss the right plan for your team.',
          );
        const enterprise = page.locator('[data-plan="enterprise"] [data-plan-features]');

        await expect(enterprise.locator('p')).toHaveText(
          prefix === 'en'
            ? 'Let’s discuss your team’s needs:'
            : prefix === 'zh-hans'
              ? '围绕团队需求，共同讨论：'
              : '圍繞團隊需求，共同討論：',
        );
        await expect(enterprise.locator('[data-feature="team"]')).toHaveText(
          prefix === 'en'
            ? 'Team size and workflows'
            : prefix === 'zh-hans'
              ? '团队使用规模与场景'
              : '團隊使用規模與情境',
        );
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        await expect(page.locator('[data-plan-cta="pro"]')).toHaveAttribute(
          'href',
          `/${prefix}/subscribe/`,
        );
        await expect(page.locator('[data-plan-cta="enterprise"]')).toBeEnabled();
        await page.screenshot({ path: testInfo.outputPath('pricing.png'), fullPage: true });
        await page.locator('[data-plan-cta="pro"]').focus();

        await expect(page.locator('[data-plan-cta="pro"]')).toBeFocused();
      });
    }
  }
}

test('Pro 牌价来自目录，读取失败不伪造金额或阻断周期页入口', async ({ page }) => {
  await mockBilling(page);
  await page.route('**/api/v1/billing/offers', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        ...billingCatalog,
        offers: billingCatalog.offers.map((offer) => ({
          ...offer,
          amountMinor: offer.interval === 'year' ? 14400 : 2000,
        })),
      }),
    }),
  );
  await page.goto('/en/pricing/');

  await expect(page.locator('[data-price-primary]')).toHaveText('$12.00');
  await expect(page.locator('[data-price-yearly]')).toHaveText('/ month, billed yearly');
  await expect(page.locator('[data-price-monthly]')).toContainText('$20.00');
  await page.route('**/api/v1/billing/offers', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: '{"code":"upstream_unavailable"}',
    }),
  );
  await page.reload();

  await expect(page.locator('[data-plan="pro"] [data-plan-price]')).toHaveText(
    'Pricing is temporarily unavailable.',
  );
  await expect(page.locator('[data-plan-cta="pro"]')).toBeEnabled();
  await expect(page.locator('[data-plan-cta="pro"]')).toHaveAttribute('href', '/en/subscribe/');
});

test('定价页使用现有套餐接口直接显示新版权益和额度解释', async ({ page }) => {
  await mockBilling(page);
  await page.goto('/zh-hans/pricing/');
  const free = page.locator('[data-plan="free"]');
  const pro = page.locator('[data-plan="pro"]');

  await expect(pro.locator('[data-plan-cta="pro"]')).toBeEnabled();
  await expect(free.locator('[data-feature="unlimited-words"]')).toContainText('无限字数');
  await expect(
    free.locator('[data-feature="standard-accuracy"], [data-feature="standard-access"]'),
  ).toHaveCount(0);
  await expect(pro.locator('[data-feature="unlimited-realtime"]')).toHaveText('不限量实时处理');
  await expect(pro.locator('[data-feature="enhanced-accuracy"]')).toHaveText(
    '更高的语音识别准确率',
  );
  await expect(pro.locator('[data-feature="peak-priority"]')).toHaveText('高峰时段优先处理');

  const info = free.getByRole('button', { name: '了解免费版额度' });
  const explanation = page.getByRole('dialog', { name: '了解免费版额度' });
  await info.hover();

  await expect(explanation).toHaveText('每周有 5,000 字额度。用完仍可继续使用，结果可能会慢一些。');
  await expect(page.locator('.popover').filter({ has: explanation })).not.toHaveCSS(
    'background-color',
    'rgba(0, 0, 0, 0)',
  );
  await expect(explanation).toHaveCSS('padding', '16px');
  await expect(explanation).toHaveCSS('outline-style', 'none');

  await page.getByRole('heading', { level: 1 }).hover();

  await expect(explanation).toBeHidden();
  await info.click();
  await page.getByRole('heading', { level: 1 }).hover();

  await expect(explanation).toBeVisible();

  await page.keyboard.press('Escape');

  await expect(explanation).toBeHidden();
  await info.focus();
  await page.keyboard.press('Enter');

  await expect(explanation).toBeVisible();
  await page.keyboard.press('Escape');
  const difference = page.getByRole('button', { name: 'Free 和 Pro 有什么区别？' });
  await difference.scrollIntoViewIfNeeded();
  await difference.click();

  await expect(page.getByText('Free 每周有 5,000 字额度。', { exact: false })).toBeVisible();
  const backup = page.getByRole('button', { name: '额度用完后会怎样？' });
  await backup.click();

  await expect(
    page.getByText('额度用完后，仍可继续口述、翻译和使用指令，结果可能会慢一些。', {
      exact: false,
    }),
  ).toBeVisible();
});
