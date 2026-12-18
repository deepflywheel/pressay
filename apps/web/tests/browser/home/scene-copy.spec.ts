import { expect, test } from '../fixtures';
import { HOME_EXAMPLES } from '../../../src/content/home-examples';
import { PREFIXES, SITE_LOCALES, localeTag } from '../../../src/lib/site-locale';

for (const locale of SITE_LOCALES) {
  test(`${locale} 回消息去掉重复，写邮件保留改口后的数量和取货日期，翻译以目标语言写入`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`/${PREFIXES[locale]}/#modes`);
    const panel = page.getByRole('tabpanel');
    const speech = panel.locator('.scene-instruction');
    const result = panel.locator('.scene-result');
    await expect(panel).toHaveAttribute('id', 'commands');
    await expect(speech.locator('del')).toHaveText(/五十[张張]，不[对對]，|50, sorry,/u);
    await expect(speech).toContainText(/八十[张張]|80 posters/u);
    await expect(result).not.toContainText(/五十|50/u);
    await expect(result.locator('p')).toHaveText([
      locale === 'en-US' ? 'Hi Alex,' : '小林你好，',
      /80 [张張].*[周週]五|80 posters.*Friday/u,
      /^(谢谢！|謝謝！|Thanks!)$/u,
    ]);

    await page.getByRole('tab').first().click();
    await expect(panel).toHaveAttribute('id', 'dictation');
    await expect(speech.locator('del')).toHaveCSS('text-decoration-line', 'line-through');
    const repeated = (await speech.locator('del').textContent())!;
    await expect(result).toHaveText((await speech.textContent())!.replace(repeated, ''));
    await expect(result).toHaveText(HOME_EXAMPLES.scenes[0].result[locale]);

    await page.getByRole('tab').last().click();
    await expect(panel).toHaveAttribute('id', 'translation');
    const target = locale === 'en-US' ? 'zh-CN' : 'en-US';
    await expect(result).toHaveAttribute('lang', localeTag(target));
    await expect(result).toHaveText(HOME_EXAMPLES.scenes[2].speech[target]);
    await expect(result).toHaveText(target === 'en-US' ? /ten minutes late/u : /晚到十分钟/u);
    await expect(speech.locator('del')).toHaveCount(0);
  });
}
