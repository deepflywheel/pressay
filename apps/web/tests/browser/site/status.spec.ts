import { expect, test } from '../fixtures';

test('状态页静态说明检查边界且不从浏览器探测运维端点', async ({ page }) => {
  let operationalProbeRequests = 0;
  await page.route('**/readyz', async (route) => {
    operationalProbeRequests += 1;
    await route.abort();
  });

  await page.goto('/en/status/');

  await expect(page.locator('[data-health-title]')).toHaveText('Services are checked when used');
  await expect(page.locator('[data-api-label]')).toHaveText('Checked when used');
  await expect(page.locator('[data-voice-label]')).toHaveText('Checked on each request');
  expect(operationalProbeRequests).toBe(0);
});
