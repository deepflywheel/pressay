import { expect, test } from '../fixtures';
import { mockBilling } from '../billing-fixture';
import { enterpriseCopy } from '../../../src/content/enterprise';

for (const [prefix, locale] of [
  ['en', 'en-US'],
  ['zh-hans', 'zh-CN'],
  ['zh-hant', 'zh-TW'],
] as const) {
  for (const width of [1280, 390])
    for (const colorScheme of ['light', 'dark'] as const) {
      test(`${prefix} ${width}px ${colorScheme} 联系销售弹窗保留草稿、失败重试、成功与键盘关闭`, async ({
        page,
      }, testInfo) => {
        const c = enterpriseCopy(locale);
        await mockBilling(page);
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        let calls = 0;
        const submissions: Record<string, unknown>[] = [];
        await page.route('**/api/v1/enterprise-inquiries', async (route) => {
          submissions.push(route.request().postDataJSON());
          calls += 1;
          await route.fulfill({
            status: calls === 1 ? 503 : 200,
            contentType: 'application/json',
            body: calls === 1 ? '{"code":"upstream_unavailable"}' : '{"accepted":true}',
          });
        });
        await page.goto(`/${prefix}/pricing/`);
        const trigger = page.locator('[data-plan-cta="enterprise"]');
        await trigger.click();
        const dialog = page.getByRole('dialog');

        await expect(dialog).toContainText(c.description);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          width,
        );
        await page.getByRole('textbox', { name: c.workEmail }).fill('buyer@example.com');
        await page.getByRole('textbox', { name: c.companyName }).fill('Example team');
        await page.getByRole('textbox', { name: c.jobTitle }).fill('Team lead');
        for (const label of [c.companySize, c.expectedUsers]) {
          const select = page
            .locator('[data-slot="select"]')
            .filter({ has: page.locator('[data-slot="label"]', { hasText: label }) });
          await select.locator('[data-slot="select-trigger"]').click();
          await page.getByRole('listbox').last().getByRole('option', { name: '11–50' }).click();
          await expect(page.getByRole('listbox')).toHaveCount(0);
        }
        await page.getByRole('textbox', { name: c.message }).fill('Deployment and procurement');

        await expect(dialog.getByRole('link', { name: c.privacyLink })).toHaveAttribute(
          'href',
          `/${prefix}/privacy/`,
        );

        await page.keyboard.press('Escape');

        await expect(dialog).toHaveCount(0);
        await expect(trigger).toBeFocused();

        await trigger.click();

        await expect(page.getByRole('textbox', { name: c.companyName })).toHaveValue(
          'Example team',
        );

        await page.getByRole('button', { name: c.submit, exact: true }).click();

        await expect(page.getByRole('alert')).toContainText(c.error);
        await expect(page.getByRole('textbox', { name: c.companyName })).toHaveValue(
          'Example team',
        );
        await page.screenshot({ path: testInfo.outputPath('enterprise-dialog.png') });
        await page.getByRole('button', { name: c.submit, exact: true }).click();

        await expect(dialog).toContainText(c.successBody);
        expect(submissions[0]?.submissionId).toBe(submissions[1]?.submissionId);
        expect(submissions[1]).toMatchObject({
          companyName: 'Example team',
          locale,
          companySize: '11-50',
          expectedUsers: '11-50',
        });
        await dialog.getByRole('button', { name: c.close, exact: true }).last().click();
        await trigger.click();

        await expect(page.getByRole('textbox', { name: c.companyName })).toHaveValue('');
      });
    }
}
