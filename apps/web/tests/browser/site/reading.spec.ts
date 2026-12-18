import { expect, test } from '../fixtures';

for (const prefix of ['en', 'zh-hans', 'zh-hant']) {
  for (const width of [390, 1280]) {
    test(`${prefix} ${width}px 帮助与政策目录按回车直达对应章节，当前章节可辨且标题不被页头遮挡`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 860 });
      await page.emulateMedia({
        reducedMotion: 'reduce',
        colorScheme: width < 600 ? 'dark' : 'light',
      });
      for (const [pagePath, id] of [
        ['help', 'troubleshoot'],
        ['privacy', 'retention'],
        ['terms', 'plans-and-allowance'],
        ['data-controls', 'local-data'],
      ] as const) {
        await page.goto(`/${prefix}/${pagePath}/`);
        const nav = page.locator('.reading-index');
        await expect(nav).toBeVisible();
        const link = nav.locator(`a[href="#${id}"]`);
        await link.focus();
        await page.keyboard.press('Enter');
        await expect(page).toHaveURL(new RegExp(`/${pagePath}/#${id}$`));
        await expect(link).toHaveAttribute('aria-current', 'location');
        await expect(nav.locator('[aria-current]')).toHaveCount(1);
        await expect(page.locator('#' + id)).toBeInViewport();
        const header = (await page.locator('.site-header-bar').boundingBox())!;
        expect((await page.locator('#' + id).boundingBox())!.y).toBeGreaterThan(
          header.y + header.height,
        );
        if (width === 1280) await expect(nav).toBeInViewport();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      }
      await page.goto(`/${prefix}/help/`);
      const question = page.locator('#silent-microphone a');
      await question.focus();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/help\/#silent-microphone$/);
      await page.reload();
      await expect(page.locator('#silent-microphone')).toBeInViewport();
      await expect(page.locator('.reading-index [aria-current]')).toHaveAttribute(
        'href',
        '#troubleshoot',
      );
      await page.evaluate(() => scrollTo(0, 0));
      await expect(page.locator('.reading-index [aria-current]')).toHaveAttribute(
        'href',
        '#install',
      );
    });
  }
}
