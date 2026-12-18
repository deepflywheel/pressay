import { expect, test } from '../fixtures';

test('窄屏通过无语言前缀的链接进入第三方服务清单，折叠面板启用后锚点仍可见，回车可展开整段恢复说明', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/trust/#third-party-services');
  await expect(page).toHaveURL(/\/(?:en|zh-hans|zh-hant)\/trust\/#third-party-services$/u);
  const recovery = page.locator('#data-use [data-slot="accordion-item"]').nth(1);
  const trigger = recovery.getByRole('button');
  // Check the anchor after activation has collapsed the panels above it.
  await expect(trigger).toBeEnabled();
  await expect(page.locator('#third-party-services h2')).toBeInViewport();
  await expect(recovery.locator('dl')).toBeHidden();
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(recovery.locator('dl')).toBeVisible();
  await expect(recovery.locator('dl')).toContainText('ElevenLabs');
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(390);
});

for (const [prefix, width, height] of [
  ['en', 320, 640],
  ['zh-hant', 390, 844],
  ['zh-hans', 1440, 900],
] as const) {
  test(`${prefix} ${width}px 两条音频路径的节点依次排布且不溢出，目录可用回车定位到页头下方的各节标题`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({
      reducedMotion: 'reduce',
      colorScheme: width === 390 ? 'dark' : 'light',
    });
    await page.goto(`/${prefix}/trust/`);
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator('[data-trust-scenarios] button').first()).toBeEnabled();
    const diagram = page.locator('.trust-compare');
    for (const kind of ['direct', 'relay']) {
      const nodes = diagram.locator(`[data-path="${kind}"] [data-node]`);
      await expect(nodes).toHaveCount(kind === 'direct' ? 2 : 3);
      const boxes = await nodes.evaluateAll((items) =>
        items.map((node) => {
          const { left, right, top, bottom } = node.getBoundingClientRect();
          return { left, right, top, bottom };
        }),
      );
      for (const [i, box] of boxes.entries()) {
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(width);
        expect(box.right).toBeGreaterThan(box.left);
        expect(box.bottom).toBeGreaterThan(box.top);
        const prev = boxes[i - 1];
        if (prev) expect(box.left >= prev.right - 1 || box.top >= prev.bottom - 1).toBe(true);
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);

    for (const id of ['data-use', 'third-party-services', 'your-controls']) {
      const link = page.locator(`nav.reading-index a[href="#${id}"]`);
      await link.focus();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(`/${prefix}/trust/#${id}`);
      const title = page.locator(`#${id} h2`);
      await expect(title).toBeInViewport({ ratio: 1 });
      const header = (await page.locator('.site-header').boundingBox())!;
      expect((await title.boundingBox())!.y).toBeGreaterThanOrEqual(header.y + header.height);
    }
  });
}

test.describe('禁用脚本', () => {
  test.use({ javaScriptEnabled: false });

  test('数据流向对比和五个使用场景的披露内容无需操作即可阅读', async ({ page }) => {
    await page.goto('/en/trust/');
    const paths = page.locator('.trust-compare [data-path]');
    await expect(paths).toHaveCount(2);
    for (const path of await paths.all()) await expect(path).toBeVisible();
    const bodies = page.locator('#data-use dl');
    await expect(bodies).toHaveCount(5);
    for (const body of await bodies.all()) {
      await expect(body).toBeVisible();
    }
  });
});
