import { expect, test } from '../fixtures';
import { HOME_EXAMPLES } from '../../../src/content/home-examples';
import { PREFIXES, SITE_LOCALES, localeTag } from '../../../src/lib/site-locale';

for (const locale of SITE_LOCALES) {
  test(`${locale} 写邮件按一句要求起草婉拒聚餐的回信，回消息去掉重复，翻译以目标语言写入`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`/${PREFIXES[locale]}/#modes`);
    const panel = page.getByRole('tabpanel');
    const speech = panel.locator('.scene-instruction');
    const result = panel.locator('.scene-result');
    await expect(panel).toHaveAttribute('id', 'commands');
    await expect(speech.locator('del')).toHaveCount(0);
    await expect(speech).toHaveText(
      /帮我写封邮件，婉拒周五的聚餐，语气轻松一点|幫我寫封信，婉拒週五的聚餐，語氣輕鬆一點|Write a casual email declining .*dinner on Friday/u,
    );
    await expect(result).not.toContainText(/婉拒|语气|語氣|casual email/iu);
    await expect(result.locator('p')).toHaveText([
      /^(谢谢邀请！|謝謝邀請！|Thanks for the invite!)$/u,
      /[周週]五.*不[参參]加.*祝大家吃得[开開]心|I can’t make it on Friday.*have a great time/u,
      /^(回头见。|回頭見。|Catch you next time!)$/u,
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
