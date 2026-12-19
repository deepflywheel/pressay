import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, it } from 'vitest';
import { simplifiedCharsIn } from '../../../../scripts/localization/chinese-script.mjs';
import { HOME_HERO, HOME_MODES, HOME_DEVICES } from '../../src/content/home';
import { HOME_EXAMPLES } from '../../src/content/home-examples';
import { LOCALES, pageHtml, read, readAbs, relToSrc, srcFiles } from '../support/site';

// Read build outputs only in beforeAll. Collection, including vitest list and the test-collection preflight,
// Running on a cold checkout, the dist does not exist yet; the execution is first performed by the test script before the astro build.
let homeHtmlByPrefix: Record<string, string>;
beforeAll(() => {
  homeHtmlByPrefix = Object.fromEntries(
    LOCALES.map(({ prefix }) => [prefix, pageHtml(prefix, '')]),
  );
});

describe('1.0 定位与行为守卫', () => {
  it('桌面三模式不引入独立问答或执行入口', () => {
    // Both simplified and traditional versions are accepted: the copywriting is now in three languages, and only checking the simplified version means passing two-thirds of the requirements.
    const banned = /提问模式|提問模式|问答卡片|問答卡片|提问键|提問鍵|\bAsk mode\b/u;
    const offenders = srcFiles()
      .filter((file) => banned.test(readAbs(file)))
      .map(relToSrc);

    expect(offenders).toEqual([]);
  });

  it('Hero 逐字引用产品战略的口号与能力句', () => {
    expect(HOME_HERO.title['zh-CN']).toBe('按下说话，不必打字。');
    expect(HOME_HERO.title['en-US']).toBe('Press, say, don’t type');
    expect(`${HOME_HERO.first['en-US']} ${HOME_HERO.second['en-US']}`).toBe(
      HOME_HERO.title['en-US'],
    );
    expect(HOME_HERO.open['zh-CN']).toBe('开源语音输入法。');
    expect(HOME_HERO.privacy['zh-CN']).toBe('口述时，你的声音不经过 Pressay 服务器。');
    expect(HOME_HERO.open['en-US']).toBe('Open-source dictation.');
    expect(HOME_HERO.privacy['en-US']).toBe(
      'When you dictate, your audio bypasses Pressay’s servers.',
    );
    for (const field of [HOME_HERO.title, HOME_HERO.open, HOME_HERO.privacy]) {
      expect(field['zh-TW'].trim()).not.toBe('');
      expect(simplifiedCharsIn(field['zh-TW'])).toEqual([]);
    }
  });

  it('三语首页保留定位、改口示例、三种用途和同语言收尾文案', () => {
    for (const { locale, prefix } of LOCALES) {
      const doc = new JSDOM(homeHtmlByPrefix[prefix]).window.document;
      const hero = doc.querySelector('.home-hero')!;
      expect(hero.querySelector('h1')?.textContent?.trim()).toBe(
        HOME_HERO.title[locale].replace(/。$/u, ''),
      );
      expect(hero.querySelector('.hero-lede')?.textContent?.trim()).toBe(
        [HOME_HERO.open[locale], HOME_HERO.privacy[locale]].join(locale === 'en-US' ? ' ' : ''),
      );
      expect(hero.querySelector('.reply-answer')?.textContent).toBe(HOME_HERO.result[locale]);
      expect(
        [...doc.querySelectorAll('.mode-choices button')].map((el) => el.textContent?.trim()),
      ).toEqual(HOME_EXAMPLES.scenes.map((scene) => scene.title[locale]));
      expect(doc.querySelector('#cta-title')?.textContent?.trim()).toBe(HOME_DEVICES.title[locale]);
      expect(doc.querySelector('[data-speed-demo]')).toBeNull();
    }
  });

  it('三种桌面模式显式列出，胶囊外观符合产品', () => {
    expect(HOME_MODES.cards.map((card) => card.id)).toEqual([
      'dictation',
      'translation',
      'command',
    ]);
    expect(read('src/components/home-page.astro')).not.toContain('HOME_MODES.editing');
    // The "edit area" can be used to translate scenario descriptions, but it does not serve as the third mode.
    expect(JSON.stringify(HOME_MODES)).not.toContain('编辑区');
    for (const { prefix } of LOCALES) {
      const html = homeHtmlByPrefix[prefix];
      expect(html).toContain('voice-capsule');
      expect(html).toContain('id="translation"');
    }
  });

  it('已过时的 0.2 截图（三热键与卡片界面）不再被引用', () => {
    // The website only displays real device images; the real device images for the new interface 0.3 have been supplemented with textual descriptions before, without using old screenshots to fake them.
    const sources = srcFiles()
      .map((file) => readAbs(file))
      .join('\n');
    const retiredShots = [
      'card-ask',
      'recording-ask',
      'recording-dictate',
      'recording-translate',
      'hands-free',
      'hub-home',
      'hub-dictionary',
      'hub-history',
      'alert-',
      'starting.png',
      'error.png',
      'dictating.png',
    ];
    for (const shot of retiredShots) {
      expect(sources, `不应再引用 ${shot}`).not.toContain(shot);
    }
  });
});

describe('首页模式名称', () => {
  it('三语产品概览保留完整模式名称，演示胶囊没有模式标签', () => {
    expect(HOME_MODES.cards.map((card) => card.title)).toEqual([
      { 'zh-CN': '口述模式', 'en-US': 'Dictation Mode', 'zh-TW': '口述模式' },
      { 'zh-CN': '翻译模式', 'en-US': 'Translation Mode', 'zh-TW': '翻譯模式' },
      { 'zh-CN': '指令模式', 'en-US': 'Command Mode', 'zh-TW': '指令模式' },
    ]);
    for (const { prefix } of LOCALES) {
      expect(homeHtmlByPrefix[prefix]).not.toContain('capsule-label');
    }
  });
});
