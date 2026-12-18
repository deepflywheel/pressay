import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import Help from '../../src/components/help-page.astro';
import { HELP_ASSISTANTS } from '../../src/content/help-assistants';
import Home from '../../src/components/home-page.astro';
import Download from '../../src/components/download-page.astro';
import {
  HOME_CLAIMS,
  HOME_HERO,
  HOME_COMMAND,
  HOME_DEVICES,
  HOME_DICTATION,
  HOME_LANGUAGE,
  HOME_MODES,
  HOME_PRIVACY,
} from '../../src/content/home';
import { PREFIXES, SITE_LOCALES } from '../../src/lib/site-locale';
import { createContainer } from '../support/container';

const container = await createContainer();

describe('首页 1.0', () => {
  it('三语应用展示区的四个平台链接落到对应下载按钮，iOS 使用可用的下载渠道', async () => {
    for (const locale of SITE_LOCALES) {
      const prefix = PREFIXES[locale];
      const document = new JSDOM(await container.renderToString(Home, { props: { locale } })).window
        .document;
      const download = new JSDOM(await container.renderToString(Download, { props: { locale } }))
        .window.document;
      const platforms = document.querySelector('#everywhere .hero-platforms')!;
      expect(platforms).not.toBeNull();
      for (const id of ['macos', 'windows', 'android', 'ios']) {
        const link = platforms.querySelector(`a[href="/${prefix}/download/#${id}"]`);
        expect(link).not.toBeNull();
        expect(download.getElementById(id)).not.toBeNull();
      }
      expect(platforms.querySelector('a[href$="#ios"]')?.textContent).toBe('iOS');
      expect(download.querySelector('a#ios[href]')?.getAttribute('data-download-store')).toMatch(
        /^(ios|testflight)$/u,
      );
    }
  });

  it('三语口述演示后立即解释声音、文字与历史去向，提供同语言数据安全与隐私政策入口', async () => {
    for (const locale of SITE_LOCALES) {
      const prefix = PREFIXES[locale];
      const html = await container.renderToString(Home, {
        props: { locale },
        request: new Request(`https://pressay.ai/${prefix}/`),
      });
      const document = new JSDOM(html).window.document;
      const section = document.querySelector('#privacy')!;
      expect(section).not.toBeNull();
      // Astro may inject a module script between adjacent content sections.
      const siblings = [...section.parentElement!.children].filter(
        (element) => !element.matches('style, script'),
      );
      const position = siblings.indexOf(section);
      expect(siblings[position - 1]?.classList.contains('home-hero')).toBe(true);
      const source = document.querySelector('#open-source')!;
      expect(source).not.toBeNull();
      expect(siblings[position + 1]).toBe(source);
      expect(siblings[position + 2]?.id).toBe('everywhere');
      expect(section.querySelector('.privacy-reason')?.textContent).toBe(
        HOME_PRIVACY.reason[locale],
      );
      const route = section.querySelector('figure')!;
      const flow = HOME_PRIVACY.diagram;
      expect(route.getAttribute('aria-label')).toBe(flow.label[locale]);
      expect(
        [...route.querySelectorAll('[data-node]')].map((node) => node.textContent?.trim()),
      ).toEqual([flow.provider[locale], flow.device[locale], flow.cloud[locale]]);
      for (const [data, from, to] of [
        ['audio', 'device', 'provider'],
        ['transcript', 'provider', 'device'],
        ['context', 'device', 'cloud'],
        ['result', 'cloud', 'device'],
      ] as const) {
        const arrow = route.querySelector(`[data-transfer="${data}"]`)!;
        expect(arrow.textContent?.trim()).toBe(flow[data][locale]);
        expect(arrow.getAttribute('aria-label')).toBe(
          `${flow[data][locale]} · ${flow[from][locale]} → ${flow[to][locale]}`,
        );
      }
      expect(section.querySelector('.privacy-story')?.textContent).toBe(HOME_PRIVACY.story[locale]);
      expect(section.querySelector('.privacy-label')?.textContent).toBe(HOME_PRIVACY.label[locale]);
      expect(section.querySelector('h2')?.textContent).toBe(HOME_PRIVACY.title[locale]);
      const content = section.querySelector('.privacy-content')!;
      expect(content).not.toBeNull();
      const heading = content.querySelector('h2')!;
      const points = content.querySelector('.privacy-points')!;
      expect(heading.compareDocumentPosition(points)).toBe(4);
      expect(section.querySelector('.privacy-lock, .privacy-eyebrow')).toBeNull();
      expect(document.querySelector('.hero-actions .flow-link')?.getAttribute('href')).toBe(
        '#privacy',
      );
      expect(document.querySelector('.audio-route strong')?.textContent).toBe(
        HOME_HERO.privacy[locale],
      );
      expect(
        [...section.querySelectorAll('[data-privacy-point]')].map((point) =>
          point.getAttribute('data-privacy-point'),
        ),
      ).toEqual(['audio', 'history', 'text']);
      for (const point of HOME_PRIVACY.points) {
        const item = section.querySelector(`[data-privacy-point="${point.id}"]`)!;
        expect(item.querySelector('h3')?.textContent).toBe(point.title[locale]);
        expect(item.querySelector('p')?.textContent).toBe(point.body[locale]);
        expect(item.querySelector('h3')?.nextElementSibling?.tagName).toBe('P');
      }
      expect([...section.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
        `/${prefix}/trust/`,
        `/${prefix}/privacy/`,
      ]);
      expect(source.querySelector('h2')?.textContent).toBe(HOME_PRIVACY.sourceTitle[locale]);
      const links = [...source.querySelectorAll('a')];
      const github = 'https://github.com/deepflywheel/pressay';
      expect(links.map((a) => a.getAttribute('href'))).toEqual([
        github,
        `${github}/blob/main/docs/architecture.md#voice-and-data-flow`,
        `${github}/blob/main/apps/docs/src/content/docs/${prefix}/self-hosting.md`,
      ]);
      for (const a of links) {
        expect(a.getAttribute('target')).toBe('_blank');
        expect(a.getAttribute('rel')).toContain('noopener');
      }
      expect(source.querySelector('.privacy-open-source')?.textContent).toBe(
        HOME_PRIVACY.openSource[locale],
      );
      expect(section.querySelector(`a[href="/${prefix}/trust/"]`)?.textContent?.trim()).toBe(
        HOME_PRIVACY.dataFlow[locale],
      );
      expect(section.querySelector('pre,code')).toBeNull();
      expect(section.querySelector('button, [role="tablist"], [data-playing]')).toBeNull();
      expect(section.querySelector('.scene-backdrop')).toBeNull();
      const audio = section.querySelector('[data-privacy-point="audio"] p')!;
      expect(audio.textContent).toMatch(
        /语音识别服务商|speech recognition provider|語音辨識服務商/u,
      );
      expect(audio.textContent).toMatch(
        /不经过 Pressay 服务器|bypasses Pressay’s servers|不經過 Pressay 伺服器/u,
      );
      expect(section.textContent).not.toMatch(/零云端数据|零雲端數據|zero data retention/iu);
      const text = section.querySelector('[data-privacy-point="text"] p')!;
      expect(text.textContent).toMatch(/云端|in the cloud|雲端/u);
      expect(text.textContent).toMatch(/上下文|context/u);
      expect(text.textContent).toMatch(
        /不用你的语音或文字训练模型|doesn’t train models|不會用你的語音或文字訓練模型/u,
      );
      const history = section.querySelector('[data-privacy-point="history"] p')!;
      expect(history.textContent).toMatch(/本机录音|recording|本機錄音/u);
      expect(history.textContent).toMatch(/反馈|feedback|意見回饋/u);
      for (const title of section.querySelectorAll('h3')) {
        expect(title.textContent).not.toMatch(/隐私|隱私|privacy/iu);
      }
    }
  });

  it.each(SITE_LOCALES)(
    '%s 首页下载前呈现识别音频路径，不再展示速度数字或第三方咨询',
    async (locale) => {
      const html = await container.renderToString(Home, {
        props: { locale },
        request: new Request(`https://pressay.ai/${PREFIXES[locale]}/`),
      });
      const document = new JSDOM(html).window.document;
      const disclosure = document.querySelector('.audio-route')!;
      expect(disclosure.textContent).toContain(HOME_HERO.destination[locale]);
      expect(disclosure.querySelector('a[href="#open-source"]')?.textContent).toBe(
        HOME_HERO.open[locale],
      );
      expect(disclosure.nextElementSibling?.querySelector('.hero-download')).not.toBeNull();
      expect(document.querySelector('.hero-lede')?.textContent).toBe(HOME_HERO.lede[locale]);
      expect(document.querySelectorAll('.intro-copy [data-platform-cta]')).toHaveLength(1);
      expect(
        document.querySelector(
          '#speed, [data-speed-demo], [data-estimate], [data-time-saved], #ask',
        ),
      ).toBeNull();
      const github = document.querySelector('header .source-link')!;
      expect(github.getAttribute('href')).toBe('https://github.com/deepflywheel/pressay');
      expect(github.getAttribute('rel')).toContain('noopener');
    },
  );

  it('三种模式各以模式名和 App 首页说明统领后续功能示意', async () => {
    for (const locale of SITE_LOCALES) {
      const document = new JSDOM(await container.renderToString(Home, { props: { locale } })).window
        .document;
      expect(document.querySelector('#how, .mode-pair')).toBeNull();
      const modes = document.querySelector('#modes')!;
      expect(modes.previousElementSibling?.id).toBe('everywhere');
      expect(modes.querySelector('#modes-title')?.textContent).toBe(HOME_MODES.title[locale]);
      const choices = [...modes.querySelectorAll('.mode-choices button')];
      expect(choices).toHaveLength(3);
      expect(modes.querySelectorAll('.mode-panel')).toHaveLength(3);
      for (const [index, id] of ['dictation', 'translation', 'commands'].entries()) {
        const heading = document.querySelector(`#${id} > .mode-section-heading`)!;
        const mode = HOME_MODES.cards[index]!;
        expect(heading.querySelector('h3')?.textContent).toBe(mode.title[locale]);
        expect(choices[index]!.getAttribute('aria-controls')).toBe(id);
        expect(choices[index]!.querySelector('.mode-name')?.textContent).toBe(mode.title[locale]);
        expect(choices[index]!.querySelector('.mode-action')?.textContent).toBe(
          mode.action[locale],
        );
        expect(choices[index]!.querySelector('.mode-description')?.textContent).toBe(
          mode.body[locale],
        );
        expect(heading.querySelector('p')?.textContent).toBe(HOME_MODES.cards[index]!.body[locale]);
        expect(heading.parentElement?.getAttribute('aria-labelledby')).toBe(
          heading.querySelector('h3')?.id,
        );
      }
    }
  });

  it.each(SITE_LOCALES)(
    'pressay-rf-2026-11-05-9：%s 混合语言与个人词典示例完整且不可操作',
    async (locale) => {
      const doc = new JSDOM(await container.renderToString(Home, { props: { locale } })).window
        .document;

      const grid = doc.querySelector('.language-grid')!;
      expect(grid.querySelectorAll('article')).toHaveLength(2);
      expect(grid.querySelectorAll('button,input,a')).toHaveLength(0);
      expect(grid.querySelectorAll('article h3')).toHaveLength(2);
      expect(grid.textContent).toContain(HOME_CLAIMS.languages[locale]);
      expect(grid.textContent).toContain(HOME_LANGUAGE.body[locale]);
      expect(grid.textContent).toContain(HOME_LANGUAGE.dictionaryBody[locale]);
      expect(grid.querySelector('.phrase')?.textContent?.trim()).toBe(HOME_LANGUAGE.sample[locale]);
      expect(grid.querySelectorAll('.phrase em')).toHaveLength(2);
      expect(grid.querySelector('.fix span')?.textContent).toBe(HOME_LANGUAGE.original[locale]);
      expect(grid.querySelector('.fix em')?.textContent).toBe(HOME_LANGUAGE.preferred[locale]);
      expect(grid.querySelector('.example em')?.textContent).toBe(HOME_LANGUAGE.preferred[locale]);
      grid.querySelector('.fix span')!.remove();
      expect(grid.querySelector('.example')?.textContent?.trim()).toBe(
        HOME_LANGUAGE.example[locale],
      );
    },
  );

  it.each(SITE_LOCALES)(
    'pressay-rf-2026-11-05-8：%s 口述四项功能依次展示去填充词、去重复、改口与格式化',
    async (locale) => {
      const html = await container.renderToString(Home, {
        props: { locale },
        request: new Request('https://pressay.ai/zh-hans/'),
      });
      const document = new JSDOM(html).window.document;
      const pages = [...document.querySelectorAll('[data-cleanup-page]')];

      expect(pages.map((page) => page.getAttribute('data-cleanup-page'))).toEqual([
        'filler',
        'repetition',
        'correction',
        'formatting',
      ]);
      for (const [index, example] of HOME_DICTATION.examples.entries()) {
        const page = pages[index]!;
        expect(page.querySelector('h3')?.textContent).toBe(example.title[locale]);
        expect(page.querySelectorAll('[data-cleanup-demo]')).toHaveLength(1);
        expect(page.querySelectorAll('[data-static-scene]')).toHaveLength(1);
        expect(page.querySelector('.written .flow-label')?.textContent).toContain(
          example.benefit[locale],
        );
        expect(page.querySelectorAll('[data-text-field]')).toHaveLength(1);
        expect(page.querySelectorAll('.cleanup-text')).toHaveLength(1);
        expect(
          page.querySelector('.cleanup-transfer, [data-example-controls], [hidden]'),
        ).toBeNull();
        expect(page.textContent).not.toContain('整理后的文字');
        const sentence = page.querySelector('.cleanup-text')!;
        expect(sentence.textContent).toBe(example.parts.map((part) => part.text[locale]).join(''));
        expect(
          [...sentence.querySelectorAll('[data-removed]')].map((word) => word.textContent),
        ).toEqual(example.parts.filter((part) => part.remove).map((part) => part.text[locale]));
        expect(sentence.querySelectorAll('del')).toHaveLength(
          example.parts.filter((part) => part.remove).length,
        );
        expect(page.querySelector('[data-feature-result] .scene-result')?.textContent).toBe(
          'result' in example && example.result
            ? example.result[locale]
            : example.parts
                .filter((part) => !part.remove)
                .map((part) => part.text[locale])
                .join(''),
        );
        expect(page.querySelector('[data-spoken-source] .voice-wave')).not.toBeNull();
      }
    },
  );
  it.each(SITE_LOCALES)(
    'pressay-rf-2026-11-05-formatting-email：%s 邮件示例将称呼、正文和落款分段',
    async (locale) => {
      const document = new JSDOM(await container.renderToString(Home, { props: { locale } })).window
        .document;
      const page = document.querySelector('[data-cleanup-page="formatting"]')!;
      const source = page.querySelector('.cleanup-text')!.textContent!;
      const result = page.querySelector('.scene-result')!.textContent!;
      const paragraphs = result.split('\n\n');

      expect(paragraphs).toHaveLength(3);
      expect(paragraphs[0]).toMatch(/^(小林你好，|Hi Alex,)$/u);
      expect(paragraphs[1]).toMatch(/(周五下午两点|週五下午兩點|Friday at 2 p\.m\.)/u);
      expect(paragraphs[2]).toMatch(/^(谢谢，\n小周|謝謝，\n小周|Thanks,\nSam)$/u);
      expect(result.replace(/[\s\p{P}]/gu, '').toLowerCase()).toBe(
        source.replace(/[\s\p{P}]/gu, '').toLowerCase(),
      );
      expect(page.querySelector('.cleanup-copy p')!.textContent).toMatch(/邮件|郵件|email/u);
    },
  );
  it('以新口号开场，顶部与首页下载入口进入同语言下载页', async () => {
    const html = await container.renderToString(Home, {
      props: { locale: 'zh-CN' },
      request: new Request('https://pressay.ai/zh-hans/'),
    });
    const document = new JSDOM(html).window.document;

    expect(document.querySelector('h1')?.textContent?.replace(/\s/gu, '')).toBe(
      '按下说话，不必打字',
    );
    const downloads = [...document.querySelectorAll<HTMLAnchorElement>('[data-mac-download]')];

    expect(downloads.length).toBeGreaterThanOrEqual(3);
    expect(
      downloads.every((link) => link.getAttribute('href')?.endsWith('/zh-hans/download/')),
    ).toBe(true);
    for (const platform of ['ios', 'android', 'macos', 'windows']) {
      const selector = `a[href="/zh-hans/download/#${platform}"]`;
      expect(document.querySelector('.hero-platforms')!.querySelector(selector)).not.toBeNull();
      expect(document.querySelector('#devices')!.querySelector(selector)).not.toBeNull();
    }
  });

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

  it('三语首页以下载操作和四个平台入口结束', async () => {
    for (const locale of SITE_LOCALES) {
      const prefix = PREFIXES[locale];
      const html = await container.renderToString(Home, {
        props: { locale },
        request: new Request(`https://pressay.ai/${prefix}/`),
      });
      const document = new JSDOM(html).window.document;
      const section = document.querySelector('#devices #download-cta')!;
      expect(section).not.toBeNull();
      expect(section.nextElementSibling).toBeNull();
      expect(section.getAttribute('aria-labelledby')).toBe('cta-title');
      expect(section.querySelector('#cta-title')?.textContent).toBe(HOME_DEVICES.title[locale]);
      expect(section.querySelector('.devices-copy > p')?.textContent).toBe(
        HOME_DEVICES.body[locale],
      );
      expect(section.querySelector('.cta-download')?.getAttribute('href')).toBe(
        `/${prefix}/download/`,
      );
      expect(section.querySelector('[data-download-label]')).not.toBeNull();
      const download = new JSDOM(await container.renderToString(Download, { props: { locale } }))
        .window.document;
      const platforms = [...section.querySelectorAll('nav .platform')];
      expect(platforms.map((platform) => platform.textContent?.trim())).toEqual([
        'macOS',
        'Windows',
        'iOS',
        'Android',
      ]);
      for (const link of platforms) {
        const id = link.textContent!.trim().toLowerCase();
        expect(link.tagName).toBe('A');
        expect(link.getAttribute('href')).toBe(`/${prefix}/download/#${id}`);
        expect(download.querySelector(`a#${id}[href]`)).not.toBeNull();
        expect(link.querySelector('img, svg')).toBeNull();
        expect(link.hasAttribute('aria-hidden')).toBe(false);
      }
    }
  });

  it('Hero 独立、编辑场景限定 X 草稿、其余输入面通用，静态降级保留指令与结果', async () => {
    for (const locale of SITE_LOCALES) {
      const html = await container.renderToString(Home, {
        props: { locale },
        request: new Request(`https://pressay.ai/${PREFIXES[locale]}/`),
      });
      const doc = new JSDOM(html).window.document;
      expect(doc.querySelector('.scene-backdrop')).toBeNull();
      expect(
        [...doc.querySelectorAll('.cleanup-copy > p, .command-copy > p')].map(
          (paragraph) => paragraph.textContent,
        ),
      ).toEqual([
        ...HOME_DICTATION.examples.map((example) => example.body[locale]),
        HOME_COMMAND.fieldBody[locale],
        HOME_COMMAND.editBody[locale],
        HOME_COMMAND.screenBody[locale],
        HOME_COMMAND.createBody[locale],
      ]);
      expect(doc.querySelector('.home-hero [data-speed-demo]')).toBeNull();
      expect(doc.querySelector('.home-hero .scene-backdrop')).toBeNull();
      expect(doc.querySelector('.home-hero')?.classList.contains('marketing-hero')).toBe(false);
      expect(doc.querySelector('.home-hero')?.nextElementSibling?.id).toBe('privacy');
      expect(
        doc.querySelectorAll('[data-speed-demo], [data-mode-demo], [data-voice-demo]'),
      ).toHaveLength(0);
      const commands = doc.querySelector('#commands')!;
      expect(
        [...commands.querySelectorAll('[data-command-page]')].map((page) =>
          page.getAttribute('data-command-page'),
        ),
      ).toEqual(['edit', 'screen', 'create']);
      // Examples use the app icon, name and draft layout familiar from onboarding.
      const field = doc.querySelector('#translation [data-command-page="field"]')!;
      const fieldWindows = [...field.querySelectorAll('.app-window')];
      expect(fieldWindows).toHaveLength(1);
      expect(
        fieldWindows.map((window) => window.querySelector('img')?.getAttribute('src')),
      ).toEqual(['/app-icons/WhatsApp.webp']);
      expect(
        fieldWindows.map((window) => window.querySelector('.app-window-header span')?.textContent),
      ).toEqual(['WhatsApp']);
      expect(
        field.querySelector('.selection-ink, .selection-pointer, .scene-instruction'),
      ).toBeNull();
      expect(field.querySelector('[data-spoken-source]')?.textContent).toContain(
        HOME_COMMAND.fieldRaw[locale],
      );
      expect(field.textContent).toContain(HOME_COMMAND.fieldInstruction[locale]);
      expect(field.querySelector('[data-feature-result] .scene-result')?.textContent).toBe(
        HOME_COMMAND.fieldResult[locale],
      );
      expect(field.querySelector('.draft-subject, .browser-chrome')).toBeNull();
      const create = commands.querySelector('[data-command-page="create"]')!;
      expect(
        create.querySelector('.selection-ink, .selection-pointer, button, textarea'),
      ).toBeNull();
      expect(create.querySelector('.scene-instruction')?.textContent).toBe(
        HOME_COMMAND.createInstruction[locale],
      );
      expect(create.querySelector('.app-window-header span')?.textContent).toBe('Gmail');
      expect(create.querySelector('.scene-result')?.textContent).toBe(
        HOME_COMMAND.createResult[locale],
      );
      const screen = commands.querySelector('[data-command-page="screen"]')!;
      const screenWindow = screen.querySelector('.app-window')!;
      expect(screenWindow.querySelector('img')?.getAttribute('src')).toBe('/app-icons/chrome.webp');
      expect(screenWindow.querySelector('.app-window-header span')?.textContent).toBe('Chrome');
      expect(screen.querySelector('.selection-ink')?.textContent).toBe(
        HOME_COMMAND.selection[locale],
      );
      expect(screen.querySelector('.translation-result p')?.textContent).toBe(
        HOME_COMMAND.translation[locale],
      );
      expect(screen.querySelector('.browser-chrome, .article-window')).toBeNull();
      expect(screen.querySelector('.scene-instruction')?.textContent).toBe(
        HOME_COMMAND.screenInstruction[locale],
      );
      expect(screen.querySelector('.scene-speech .waveform')).not.toBeNull();
      const editing = commands.querySelector('[data-command-page="edit"]')!;
      expect(editing.querySelector('h3')?.textContent).toBe(HOME_COMMAND.editTitle[locale]);
      expect(editing.querySelector('.selection-ink')?.textContent).toBe(
        HOME_COMMAND.editRaw[locale],
      );
      expect(editing.querySelector('.selection-pointer')).not.toBeNull();
      expect(editing.querySelector('[data-spoken-source] .scene-instruction')?.textContent).toBe(
        HOME_COMMAND.editInstruction[locale],
      );
      expect(editing.querySelector('[data-spoken-source] .waveform')).not.toBeNull();
      expect(editing.querySelector('.feature-source [data-spoken-source]')).toBeNull();
      expect(editing.querySelector('.feature-stack > [data-spoken-source]')).not.toBeNull();
      const composer = editing.querySelector('[data-x-composer]')!;
      expect(composer?.getAttribute('aria-label')).toBe(HOME_COMMAND.editLabel[locale]);
      expect(composer.querySelector('img')?.getAttribute('src')).toBe('/app-icons/x.webp');
      expect(composer.querySelector('.scene-result')?.textContent).toBe(
        HOME_COMMAND.editResult[locale],
      );
      expect(composer.querySelector('.x-composer-tags')?.textContent).toBe(
        HOME_COMMAND.editTags[locale],
      );
      expect(
        editing.querySelector(
          'a, button, input, textarea, [contenteditable], [tabindex], [data-playing], [hidden]',
        ),
      ).toBeNull();
      expect([...doc.querySelectorAll('[data-x-composer]')]).toEqual([composer]);
      expect(doc.querySelector('.x-composer-avatar, [data-text-field] img')).toBeNull();
      const rows = [...doc.querySelectorAll('[data-app-marquee] [data-marquee-direction]')];
      expect(rows.map((row) => row.getAttribute('data-marquee-direction'))).toEqual([
        'right',
        'left',
      ]);
      for (const row of rows) {
        const groups = [...row.querySelectorAll('.app-marquee-group')];
        expect(groups).toHaveLength(2);
        expect(groups[0]?.innerHTML).toBe(groups[1]?.innerHTML);
        expect(groups.every((group) => group.getAttribute('aria-hidden') === 'true')).toBe(true);
      }
      expect(doc.querySelectorAll('#dictation [data-text-field]')).toHaveLength(4);
      expect(doc.querySelectorAll('.mode-section-heading h3')).toHaveLength(3);
      expect(doc.querySelectorAll('.mode-section-heading > p')).toHaveLength(3);
      for (const scene of doc.querySelectorAll('#dictation [data-scene], #commands [data-scene]')) {
        expect(scene.hasAttribute('data-static-scene')).toBe(true);
      }
      expect(doc.querySelector('#devices .final-cta .home-width')).not.toBeNull();
    }
  });
});
