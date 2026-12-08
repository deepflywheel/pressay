import { expect, test } from '../fixtures';

test('the public Trust link keeps its anchor and disclosures work on a narrow screen', async ({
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

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });

  test('all disclosure bodies remain readable', async ({ page }) => {
    await page.goto('/en/trust/');
    const bodies = page.locator('#data-use dl');
    await expect(bodies).toHaveCount(5);
    for (const body of await bodies.all()) {
      await expect(body).toBeVisible();
    }
  });
});
