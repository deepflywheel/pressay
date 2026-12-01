import { beforeAll, describe, expect, it } from 'vitest';
import { simplifiedCharsIn } from '../../../../scripts/localization/chinese-script.mjs';
import {
  HOME_HERO,
  HOME_MODES,
  HOME_COMMAND,
  HOME_DICTATION,
  HOME_DEVICES,
} from '../../src/content/home';
import { pick } from '../../src/content/locale-copy';
import { LOCALES, pageHtml, read, readAbs, relToSrc, renders, srcFiles } from '../support/site';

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
    expect(HOME_HERO.lede['zh-CN']).toBe(
      '隐私为先的 AI 语音输入法，让表达更简单。你只管说，Pressay 帮你把想法写清楚。',
    );
    expect(HOME_HERO.lede['en-US']).toBe(
      'A privacy-first AI dictation app that makes it easier to express yourself. Just speak, and Pressay turns your thoughts into clear writing.',
    );
    for (const field of [HOME_HERO.title, HOME_HERO.lede]) {
      expect(field['zh-TW'].trim()).not.toBe('');
      expect(simplifiedCharsIn(field['zh-TW'])).toEqual([]);
    }
  });

  it('三语首页都渲染同一套模式、口述整理与指令场景', () => {
    for (const { locale, prefix } of LOCALES) {
      const html = homeHtmlByPrefix[prefix] as string;
      for (const copy of [
        HOME_HERO.first,
        HOME_HERO.second,
        HOME_HERO.lede,
        HOME_DICTATION.title,
        HOME_COMMAND.fieldTitle,
        HOME_COMMAND.screenTitle,
        HOME_DEVICES.title,
        ...HOME_MODES.cards.flatMap((card) => [card.title, card.body]),
      ]) {
        expect(renders(html, pick(locale, copy)), `${prefix} 首页缺正文`).toBe(true);
      }
      expect(html).toContain('data-speed-demo');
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
      expect(html).toContain('translation-result');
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
  it('三语首页使用完整模式名，胶囊没有模式标签', () => {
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
