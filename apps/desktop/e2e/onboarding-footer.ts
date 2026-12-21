import { findLanguage } from '@pressay/contracts';
import { expect, type Page } from '@playwright/test';

type Bounds = { x: number; y: number; width: number; height: number };
export type TeachingMode = 'dictation' | 'translation' | 'command';
type Capture = (step: string) => Promise<void>;

/** Real click at the same coordinates to prevent locator.click from automatically following the displacement, avoiding misjudgment of jumps as passes. */
async function verifyPracticeNavigation(
  page: Page,
  pressShortcut: (mode: TeachingMode) => Promise<void>,
  capture?: Capture,
): Promise<void> {
  const back = page.getByTestId('onboarding-back');
  const skip = page.getByTestId('onboarding-skip-practice');
  const next = page.getByTestId('onboarding-continue-practice');
  await expect(page.locator('[data-onboarding-step="practice-fillers"]')).toBeVisible();
  const skipBounds = await skip.boundingBox();
  expect(skipBounds).not.toBeNull();
  const point = {
    x: skipBounds!.x + skipBounds!.width / 2,
    y: skipBounds!.y + skipBounds!.height / 2,
  };

  for (const example of ['fillers', 'correction', 'structure', 'translate', 'rewrite', 'create']) {
    if (example === 'translate' || example === 'rewrite') {
      await enterExtensionTeaching(
        page,
        example === 'translate' ? 'translation' : 'command',
        pressShortcut,
        capture,
      );
    }
    await expect(page.locator(`[data-onboarding-step="practice-${example}"]`)).toBeVisible();
    await expect(skip).toBeInViewport({ ratio: 1 });
    await expect(next).toHaveCount(0);
    expect((await back.boundingBox())?.y).toEqual(skipBounds!.y);
    expect(await skip.boundingBox(), `${example}: skip moved`).toEqual(skipBounds);
    expect(
      await page.locator('main').evaluate((node) => node.scrollHeight - node.clientHeight),
    ).toBeLessThanOrEqual(1);
    await capture?.(example);
    const body = page.locator('.onboarding-body');
    await body.evaluate((node) => node.scrollTo({ top: node.scrollHeight, behavior: 'instant' }));
    expect(await skip.boundingBox(), `${example}: scrolling moved skip`).toEqual(skipBounds);
    await page.mouse.click(point.x, point.y);
  }

  await verifyCompletionAlignment(page, capture);
}

/**
 * During the setup phase, check the operation positions at the bottom; during the practice phase, check the operation positions at the top of the page.
 * `pressShortcut` Inject a key stream with a real shape once: The confirmation button on the shortcut confirmation page cannot be clicked before the currently bound key is received.
 */
export async function verifyOnboardingFooter(
  page: Page,
  pressShortcut: (mode?: TeachingMode) => Promise<void>,
  capture?: Capture,
): Promise<void> {
  await expect(page.locator('[data-onboarding-step="provider"]')).toBeVisible();
  await expect(page.getByTestId('onboarding-back')).toHaveCount(0);
  await capture?.('provider');
  await page.getByTestId('provider-continue').click();
  await expect(page.locator('[data-onboarding-step="permissions"]')).toBeVisible();
  await expect(page.getByTestId('onboarding-back')).toBeVisible();
  const primary = page.locator('.onboarding-footer .button--primary');
  const firstHeight = (await primary.boundingBox())!.height;
  for (const step of ['permissions', 'microphone', 'languages', 'dictation-intro', 'shortcut']) {
    await expect(page.locator(`[data-onboarding-step="${step}"]`)).toBeVisible();
    if (step === 'languages' || step === 'dictation-intro') {
      // The language page is centered on the entire window, with buttons placed immediately next to the language label, not in the bottom slots.
      await capture?.(step);
      await page.locator('.onboarding-intro-action').click();
      continue;
    }
    if (step === 'shortcut') {
      await expect(primary).toBeDisabled();
      await pressShortcut();
    }
    await expect(primary).toBeEnabled();
    await expect(primary).toBeInViewport({ ratio: 1 });
    const box = (await primary.boundingBox())!;
    expect(box.height).toBe(firstHeight);
    expect(box.width).toBeGreaterThanOrEqual(60);
    const footer = (await page.locator('.onboarding-footer').boundingBox())!;
    const group = await page.locator('.onboarding-footer button').evaluateAll((buttons) => {
      const bounds = buttons
        .map((button) => button.getBoundingClientRect())
        .filter((rect) => rect.width);
      return {
        left: Math.min(...bounds.map((r) => r.left)),
        right: Math.max(...bounds.map((r) => r.right)),
      };
    });
    if (step === 'permissions') expect(group.left).toBeLessThan(footer.x + footer.width / 4);
    else expect((group.left + group.right) / 2).toBeCloseTo(footer.x + footer.width / 2, 0);
    const point = { x: box.x + box.width - 30, y: box.y + box.height / 2 };
    expect(
      await primary.evaluate((node) => node.scrollWidth - node.clientWidth),
      `${step}: button label overflows`,
    ).toBeLessThanOrEqual(1);
    await capture?.(step);
    await page.mouse.click(point.x, point.y);
  }
  await verifyPracticeNavigation(page, pressShortcut, capture);
}

/** Real interface enters extended mode: independent transition, button confirmation; translation target from formal setting to save. */
export async function enterExtensionTeaching(
  page: Page,
  mode: 'translation' | 'command',
  pressShortcut: (mode: TeachingMode) => Promise<void>,
  capture?: Capture,
): Promise<void> {
  await expect(page.getByTestId(`onboarding-${mode}-intro`)).toBeVisible();
  await capture?.(`${mode}-intro`);
  await page.locator('.onboarding-intro-action').click();
  await expect(page.locator(`[data-onboarding-step="${mode}-shortcut"]`)).toBeVisible();
  await expect(page.locator('.onboarding-footer .button--primary')).toBeDisabled();
  await pressShortcut(mode);
  await capture?.(`${mode}-shortcut`);
  await page.locator('.onboarding-footer .button--primary').click();
  if (mode === 'translation') {
    await expect(page.locator('[data-onboarding-step="translation-settings"]')).toBeVisible();
    const languages = await page.evaluate(
      async () => (await window.pressay.settings.get()).preferences.translationLanguages,
    );
    const locale = await page.evaluate(() => document.documentElement.lang);
    const expected = languages.length ? languages : [locale === 'en-US' ? 'zh-CN' : 'en-US'];
    const targets = page.getByTestId('onboarding-translation-targets');
    await expect(targets.getByRole('row')).toHaveCount(expected.length);
    await expect(targets.getByRole('row').first()).toContainText(
      findLanguage(expected[0]!)!.native,
    );
    const next = page.locator('.onboarding-footer .button--primary');
    await expect(next).toBeEnabled();
    await capture?.('translation-settings');
    await next.click();
    await expect
      .poll(() =>
        page.evaluate(
          async () => (await window.pressay.settings.get()).preferences.translationLanguages,
        ),
      )
      .toEqual(expected);
  }
}

/** The questionnaire only changes the text, while the active actions remain the same; returning to the original question on a new page is also possible for independent re-verification. */
export async function verifyCompletionAlignment(
  page: Page,
  capture?: Capture,
  expectedPrimary?: Bounds,
): Promise<void> {
  const primary = page.locator('.onboarding-footer .button--primary');
  const baseline = expectedPrimary ?? (await primary.boundingBox());
  // Six examples followed by three pages of questionnaires: Active actions remain in the same slot, cannot be selected before selection; the questionnaire does not have an "Skip Exercise" option.
  // The industry is the last page; switch the action to "start speaking". Click to complete the guidance, leaving the caller to make the decision.
  for (const question of ['source', 'role', 'industry']) {
    await expect(page.locator(`[data-onboarding-step="survey-${question}"]`)).toBeVisible();
    await expect(page.getByTestId('onboarding-skip-practice')).toHaveCount(0);
    if ((await page.evaluate(() => document.documentElement.lang)) === 'en-US') {
      const clipped = await page
        .locator('[data-survey-choice] .line-clamp-2')
        .evaluateAll((nodes) =>
          nodes
            .filter(
              (node) =>
                node.scrollWidth > node.clientWidth + 1 ||
                node.scrollHeight > node.clientHeight + 1,
            )
            .map((node) => node.textContent),
        );
      expect(clipped, `survey-${question}: English choice labels must be readable in full`).toEqual(
        [],
      );
    }
    await expect(primary).toBeDisabled();
    await page.locator('[data-survey-choice]').first().click();
    await expect(primary).toBeEnabled();
    const bounds = await primary.boundingBox();
    expect(bounds, `survey-${question}: primary missing`).not.toBeNull();
    expect(bounds!.x + bounds!.width, `survey-${question}: primary moved`).toBeCloseTo(
      baseline!.x + baseline!.width,
      0,
    );
    expect(bounds!.y, `survey-${question}: primary moved`).toBeCloseTo(baseline!.y, 0);
    expect(
      await page.locator('main').evaluate((node) => node.scrollHeight - node.clientHeight),
    ).toBeLessThanOrEqual(1);
    await capture?.(`survey-${question}`);
    if (question === 'industry') break;
    await primary.click();
  }
  await expect(primary).toHaveText(/开始说话|Start speaking|開始說話/u);
}
