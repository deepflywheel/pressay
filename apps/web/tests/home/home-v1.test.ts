import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import Help from '../../src/components/help-page.astro';
import { HELP_ASSISTANTS } from '../../src/content/help-assistants';
import Home from '../../src/components/home-page.astro';
import Download from '../../src/components/download-page.astro';
import { HOME_HERO, HOME_PRIVACY, HOME_CTA, HOME_DEVICES } from '../../src/content/home';
import { HOME_EXAMPLES } from '../../src/content/home-examples';
import { SOURCE_CODE_URL } from '../../src/content/chrome';
import Trust from '../../src/components/trust-page.astro';
import { PREFIXES, SITE_LOCALES } from '../../src/lib/site-locale';
import { createContainer } from '../support/container';

const container = await createContainer();

describe('首页五屏', () => {
  it('帮助中心的四个咨询入口预填本地化问题，名称可访问且不会自动发送', async () => {
    const prompts = {
      'en-US':
        'Based on the Pressay website at https://pressay.ai/, explain which use cases it suits and what its limitations are. Ask me a few questions to help me decide whether it is right for me.',
      'zh-CN':
        '请根据 Pressay 官网 https://pressay.ai/，分析它适合哪些使用场景、有哪些限制，并问我几个问题，帮助判断它是否适合我。',
      'zh-TW':
        '請根據 Pressay 官網 https://pressay.ai/，分析它適合哪些使用情境、有哪些限制，並問我幾個問題，幫助判斷它是否適合我。',
    };
    for (const locale of SITE_LOCALES) {
      const html = await container.renderToString(Help, {
        props: { locale },
        request: new Request(`https://pressay.ai/${PREFIXES[locale]}/help/`),
      });
      const doc = new JSDOM(html).window.document;
      const links = [...doc.querySelectorAll<HTMLAnchorElement>('#ask a')];
      expect(links.map((link) => new URL(link.href).hostname)).toEqual([
        'chatgpt.com',
        'claude.ai',
        'www.perplexity.ai',
        'chat.deepseek.com',
      ]);
      const names = ['ChatGPT', 'Claude', 'Perplexity', 'DeepSeek'];
      expect(links.map((link) => link.textContent?.trim())).toEqual(names);
      expect(links.map((link) => link.getAttribute('aria-label'))).toEqual(
        names.map((name) => HELP_ASSISTANTS.ask[locale] + ' ' + name),
      );
      expect(doc.querySelector('#assistant-title')?.textContent).toBe(
        HELP_ASSISTANTS.title[locale],
      );
      expect(doc.querySelector('#assistant-hint')?.textContent).toBe(
        HELP_ASSISTANTS.description[locale],
      );
      expect(doc.querySelectorAll('#ask a svg[aria-hidden="true"]')).toHaveLength(4);
      expect(doc.querySelector('.assistant-wordmark, #ask img')).toBeNull();
      for (const link of links) {
        expect(link.target).toBe('_blank');
        expect(link.getAttribute('aria-describedby')).toBe('assistant-hint');
        expect(link.rel).toContain('noopener');
        const prompt = new URL(link.href).searchParams.get('q')!;
        expect(prompt).toBe(prompts[locale]);
        expect(new URL(link.href).searchParams.get('autosend')).not.toBe('1');
      }
    }
  });

  for (const locale of SITE_LOCALES) {
    const prefix = PREFIXES[locale];
    const render = async () =>
      new JSDOM(
        await container.renderToString(Home, {
          props: { locale },
          request: new Request(`https://pressay.ai/${prefix}/`),
        }),
      ).window.document;

    it(`${prefix} 只呈现五个主区域，首屏把开源与隐私说明分别链接到对应章节，演示等待主动播放`, async () => {
      const doc = await render();
      const sections = [...doc.querySelectorAll('main > :is(section, #devices)')];
      expect(sections.map((el) => el.id || el.className)).toEqual([
        'home-hero',
        'privacy',
        'open-source',
        'modes',
        'devices',
      ]);
      const hero = sections[0]!;
      expect(hero.querySelectorAll('.intro-copy p')).toHaveLength(1);
      expect(hero.querySelectorAll('.intro-copy .site-ink-action')).toHaveLength(1);
      expect(hero.querySelector('a[href="#open-source"]')?.textContent).toBe(
        HOME_HERO.open[locale],
      );
      expect(hero.querySelector('a[href="#privacy"]')?.textContent).toBe(HOME_HERO.privacy[locale]);
      expect(hero.querySelector('[data-reply="idle"] button')?.textContent?.trim()).toBe(
        HOME_HERO.play[locale],
      );
      expect(hero.querySelector('.reply-speech')?.textContent?.trim()).toBe(
        HOME_HERO.speech.map((part) => part.words[locale]).join(locale === 'en-US' ? ' ' : ''),
      );
      expect([...hero.querySelectorAll('.reply-speech s')].map((el) => el.textContent)).toEqual(
        HOME_HERO.speech.filter((part) => part.removed).map((part) => part.words[locale]),
      );
      expect(hero.querySelector('.reply-question')?.textContent).toBe(HOME_HERO.incoming[locale]);
      expect(hero.querySelector('.reply-placeholder')?.textContent).toBe(
        HOME_HERO.placeholder[locale],
      );
      expect(hero.querySelector('.reply-input .reply-answer')?.textContent).toBe(
        HOME_HERO.result[locale],
      );
      expect(
        doc.querySelector(
          '[data-app-marquee], .hero-platforms, .privacy-points, .language-grid, .voice-stroke',
        ),
      ).toBeNull();
    });

    it(`${prefix} 隐私图标出服务商选择、本机历史和云端正文留存，两条路径均从设备发出且可查看详情`, async () => {
      const doc = await render();
      const section = doc.querySelector('#privacy')!;
      const copy = HOME_PRIVACY;
      expect(section.querySelector('h2')?.textContent).toBe(copy.title[locale]);
      expect(section.querySelector('.privacy-reason')?.textContent).toBe(
        [copy.reason[locale], copy.bypass[locale]].join(locale === 'en-US' ? ' ' : ''),
      );
      expect(section.querySelector('.privacy-reason strong')?.textContent).toBe(
        copy.bypass[locale],
      );
      const route = section.querySelector('figure')!;
      const flow = copy.diagram;
      expect(route.getAttribute('aria-label')).toBe(flow.label[locale]);
      const nodes = [...route.querySelectorAll('[data-node]')];
      expect(nodes.map((node) => node.getAttribute('data-node'))).toEqual([
        'provider',
        'device',
        'cloud',
      ]);
      expect(nodes.map((node) => node.querySelector('span')?.textContent)).toEqual([
        flow.provider[locale],
        flow.device[locale],
        flow.cloud[locale],
      ]);
      expect(nodes.map((node) => node.querySelector('small')?.textContent)).toEqual([
        flow.providerChoice[locale],
        flow.localHistory[locale],
        flow.textRetention[locale],
      ]);
      expect(route.querySelectorAll('[data-transfer]')).toHaveLength(2);
      for (const [data, to] of [
        ['audio', 'provider'],
        ['context', 'cloud'],
      ] as const) {
        const arrow = route.querySelector(`[data-transfer="${data}"]`)!;
        expect(arrow.textContent?.trim()).toBe(flow[data][locale]);
        expect(arrow.getAttribute('aria-label')).toBe(
          `${flow[data][locale]} · ${flow.device[locale]} → ${flow[to][locale]}`,
        );
      }
      expect(section.querySelector('button')).toBeNull();
      expect(section.querySelectorAll('a')).toHaveLength(1);
      expect(section.querySelector('a')?.getAttribute('href')).toBe(`/${prefix}/trust/`);
      expect(doc.querySelector(`footer a[href="/${prefix}/privacy/"]`)).not.toBeNull();
      const details = new JSDOM(await container.renderToString(Trust, { props: { locale } })).window
        .document;
      const links = [...details.querySelectorAll<HTMLAnchorElement>('.technical-links a')];
      expect(links.map((a) => a.href)).toEqual([
        SOURCE_CODE_URL + '/blob/main/docs/architecture.md#voice-and-data-flow',
        `${SOURCE_CODE_URL}/blob/main/apps/docs/src/content/docs/${prefix}/self-hosting.md`,
      ]);
      for (const a of links) expect(a.relList.contains('noopener')).toBe(true);
      expect(details.querySelectorAll('.trust-routes dd')).toHaveLength(2);
      expect(details.querySelector('#your-controls')).not.toBeNull();
    });

    it(`${prefix} 开源区展示品牌标志的绘制网格、许可和唯一的仓库入口`, async () => {
      const doc = await render();
      const source = doc.querySelector('#open-source')!;
      expect(source.querySelector('h2')?.textContent).toBe(HOME_PRIVACY.sourceTitle[locale]);
      expect(source.querySelector('.source-license')?.textContent).toBe(
        HOME_PRIVACY.license[locale],
      );
      expect(source.textContent).toContain('MIT');
      expect(
        source.querySelector('.mark-study[aria-hidden="true"] svg path')?.getAttribute('d'),
      ).toMatch(/^M12.5 89/u);
      expect(source.querySelectorAll('a')).toHaveLength(1);
      const link = source.querySelector('a')!;
      expect(link.textContent?.trim()).toBe(HOME_PRIVACY.repository[locale]);
      expect(link.href).toBe(SOURCE_CODE_URL);
      expect(link.target).toBe('_blank');
      expect(link.relList.contains('noopener')).toBe(true);
      expect(link.relList.contains('noreferrer')).toBe(true);
    });

    it(`${prefix} 默认写邮件，静态页面展示三组原话和写入结果，仅回消息标出重复内容`, async () => {
      const doc = await render();
      const examples = doc.querySelector('#modes')!;
      const target = locale === 'en-US' ? 'zh-CN' : 'en-US';
      expect(examples.querySelectorAll('button')).toHaveLength(3);
      expect(examples.querySelector('[data-default]')?.getAttribute('aria-controls')).toBe(
        'commands',
      );
      for (const scene of HOME_EXAMPLES.scenes) {
        const panel = examples.querySelector('#' + scene.id)!;
        expect(panel.querySelector('.scene-instruction')?.textContent).toBe(scene.speech[locale]);
        const text = [...panel.querySelectorAll('.scene-result p')]
          .map((p) => p.textContent)
          .join('\n\n');
        if (scene.id === 'dictation') {
          expect(panel.querySelector('del')?.textContent).toBe(scene.correction[locale]);
          expect(text).not.toContain(scene.correction[locale]);
        } else {
          expect(panel.querySelector('del')).toBeNull();
        }
        if (scene.id === 'translation') {
          expect(text).toBe(scene.speech[target]);
          expect(/\p{Script=Han}/u.test(text)).toBe(locale === 'en-US');
        } else {
          expect(text).toBe(scene.result[locale]);
        }
        expect(
          panel.querySelector('button, input, textarea, [contenteditable], [hidden]'),
        ).toBeNull();
      }
    });

    it(`${prefix} 顶部、首屏和收尾下载入口使用相同语言，平台选择交给下载页`, async () => {
      const doc = await render();
      const url = `/${prefix}/download/`;
      const downloads = [...doc.querySelectorAll<HTMLAnchorElement>('[data-mac-download]')];
      expect(downloads.map((link) => link.getAttribute('href'))).toEqual([url, url, url]);
      const cta = doc.querySelector('#devices')!;
      expect(cta.querySelector('h2')?.textContent).toBe(HOME_DEVICES.title[locale]);
      expect(cta.querySelector('p')?.textContent).toBe(HOME_DEVICES.body[locale]);
      expect(cta.querySelectorAll('a')).toHaveLength(2);
      const platforms = cta.querySelector('.other-platforms')!;
      expect(platforms.textContent?.trim()).toBe(HOME_CTA.platforms[locale]);
      expect(platforms.getAttribute('href')).toBe(url);
      const download = new JSDOM(await container.renderToString(Download, { props: { locale } }))
        .window.document;
      for (const id of ['macos', 'windows', 'android', 'ios'])
        expect(download.getElementById(id)).not.toBeNull();
      expect(download.querySelector('a#ios[href]')?.getAttribute('data-download-store')).toMatch(
        /^(ios|testflight)$/u,
      );
    });
  }
});
