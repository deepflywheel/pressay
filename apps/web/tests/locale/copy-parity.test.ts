import { describe, expect, it } from 'vitest';

// The criteria for simplified and complex character display, interpolation, and catalog reconciliation are unique to the entire product.
// Do not create another set of websites: once there is a second implementation of the blacklist, both versions will drift independently. If there is a false report once, no one will trust it anymore.
import {
  auditCatalogs,
  placeholdersIn,
  simplifiedCharsIn,
  traditionalCharsIn,
  hasHan,
} from '../../../../scripts/localization/chinese-script.mjs';

import { LOCALE_KEYS, MODULE_NAMES, collectCopyTree, toCatalogs } from '../support/copy-tree';

/**
 * Three-language text integrity access control.
 *
 * The website refactoring changed "triple-language support" to a type issue (`Copy = Record<SiteLocale, string>`).
 * But the type can only handle the situation where 'all three keys are present'. The keys are present, but the values are empty strings, or they represent another type of character, or they lack an interpolation placeholder.
 * Or, written in Chinese terms specific to mainland China, compilers simply ignore these—these are precisely the areas where the previous website had real issues:
 * In the 0.7 update for zh-CN, the “Edit” option is displayed in traditional Chinese. The privacy policy’s three-language version also includes two effective dates.
 *
 * This access control traverses the entire export tree of `src/content/*.ts`. All leaves with three languages listed are checked against the same set of criteria.
 * New interface copy for automatic access control, no need for anyone to remember to come back for confirmation.
 */
const tree = collectCopyTree();
// The translation result is for demonstration purposes only. It is checked in the selected target language. The interface copy is still checked in the current language.
const translationResults = new Set([
  'home.HOME_COMMAND.fieldResult',
  'home.HOME_COMMAND.translation',
]);
const languageLeaves = tree.leaves.map((leaf) =>
  translationResults.has(leaf.path)
    ? {
        ...leaf,
        values: {
          'zh-CN': leaf.values['en-US'],
          'en-US': leaf.values['zh-CN'],
          'zh-TW': leaf.values['zh-TW'],
        },
      }
    : leaf,
);

describe('三语文案完整性', () => {
  it('遍历到的文案条目足够多，说明遍历确实走进了内容模块', () => {
    // Once the iterator fails due to structural changes (e.g., the content is changed to a Map, or it is replaced with a function return), it silently becomes a zero assertion green light.
    // This lower limit adheres to the condition that "Access Control is still alive". The product update text is verified by page structure, and there are still 359 content modules.
    // Take 340 as the lower limit; if the entire category of content modules fails to be traversed, it will be explicitly detected. Normal refinement of a small amount of content will not cause false alarms.
    expect(tree.leaves.length).toBeGreaterThan(340);
    // Verify traversal ability using specific top-level and nested arrays, avoiding changes to the total number of arrays by simply deleting content normally.
    expect(tree.idArrays).toEqual(
      expect.arrayContaining([
        { path: 'home.HOME_MODES.cards', ids: ['dictation', 'translation', 'command'] },
        {
          path: 'home.HOME_DICTATION.examples',
          ids: ['filler', 'repetition', 'correction', 'formatting'],
        },
        expect.objectContaining({ path: 'help.HELP_CATEGORIES[0].entries' }),
      ]),
    );
  });

  it('每个登记模块都真的贡献了条目，没有登记了却扫不到的模块', () => {
    // Only looking at the total count, it cannot be ensured that "a certain module is registered but its export name has been changed, and zero rules were scanned" — the total count still exceeds the limit.
    // Therefore, check each module by itself: the registration form is the coverage of the access control system, and this converts 'self-proclaimed' into verifiable facts.
    const covered = new Set(tree.leaves.map((leaf) => leaf.path.split(/[.[]/u)[0]));

    expect(MODULE_NAMES.filter((name) => !covered.has(name))).toEqual([]);
  });

  it('三语条目结构一一对应，没有形状不一致或条目数不等的块', () => {
    expect(tree.problems).toEqual([]);
    expect(
      tree.leaves
        .filter((leaf) => translationResults.has(leaf.path))
        .map((leaf) => leaf.path)
        .sort(),
    ).toEqual([...translationResults].sort());
  });

  it('三语键齐全、非空、插值一致，且简繁字形双向纯净', () => {
    // Key collection, empty text, interpolation parameters, English with Chinese characters, simplified Chinese mixed with traditional Chinese, traditional Chinese mixed with simplified Chinese: Six categories to be checked at once.
    expect(auditCatalogs(toCatalogs(languageLeaves))).toEqual([]);
  });

  // The previous item has been covered by the shared criterion. Here, it is reiterated separately to ensure that the failure information points directly to it.
  // “Which field in which module, which language, which words”, instead of having someone go back and look through the files with a key.
  it('逐条文案：三语非空、插值集合相等、字形归属正确', () => {
    const offenders: string[] = [];
    for (const leaf of languageLeaves) {
      for (const key of LOCALE_KEYS) {
        if (!leaf.values[key].trim()) offenders.push(`${leaf.path} [${key}]：文案为空`);
      }
      const shapes = LOCALE_KEYS.map((key) => placeholdersIn(leaf.values[key]).join(','));
      if (new Set(shapes).size > 1) {
        offenders.push(
          `${leaf.path}：插值占位符不一致 ${LOCALE_KEYS.map((key, index) => `${key}=[${shapes[index] ?? ''}]`).join(' ')}`,
        );
      }
      if (hasHan(leaf.values['en-US']))
        offenders.push(`${leaf.path} [en-US]：英文含汉字 → ${leaf.values['en-US']}`);
      if (translationResults.has(leaf.path)) {
        if (!hasHan(leaf.values['zh-CN']))
          offenders.push(`${leaf.path}：英文界面的翻译结果必须为中文`);
        if (hasHan(leaf.values['zh-TW']))
          offenders.push(`${leaf.path}：繁体界面的翻译结果必须为英文`);
      }
      const traditional = traditionalCharsIn(leaf.values['zh-CN']);
      if (traditional.length)
        offenders.push(
          `${leaf.path} [zh-CN]：混入繁体「${traditional.join('')}」→ ${leaf.values['zh-CN']}`,
        );
      const simplified = simplifiedCharsIn(leaf.values['zh-TW']);
      if (simplified.length)
        offenders.push(
          `${leaf.path} [zh-TW]：混入简体「${simplified.join('')}」→ ${leaf.values['zh-TW']}`,
        );
    }

    expect(offenders).toEqual([]);
  });

  it('带 id 的条目数组内 id 不重复', () => {
    // The category ID of the help center corresponds to the already sent anchor point (#hotkey), and the entry ID serves as the common framework for all three languages.
    // Repeating the ID will cause the anchor point to point to the first one, invalidating the premise of "three languages on the same page", yet the page will still be successfully built.
    const offenders: string[] = [];
    for (const array of tree.idArrays) {
      const seen = new Set<string>();
      for (const id of array.ids) {
        if (seen.has(id)) offenders.push(`${array.path}：id 重复「${id}」`);
        seen.add(id);
      }
    }

    expect(offenders).toEqual([]);
  });
});

/**
 * Domain Blacklist.
 *
 * The purity of the character only checks whether the character belongs to this set of characters. It cannot detect cases where the characters are correct but the words are from another set.
 * The characters for "shortcut" and "video" are both legal in writing, but they don't sound like something written by a native speaker.
 * Therefore, in addition to the character shape criteria, an additional word usage criterion is added, with each layer checking its own criteria.
 */
const ZH_TW_BANNED: readonly (readonly [RegExp, string])[] = [
  [/快捷鍵/u, '快捷鍵（繁中用「快速鍵」）'],
  [/並發/u, '並發（繁中用「並行」「同時」）'],
  [/軟件/u, '軟件（繁中用「軟體」）'],
  [/信息/u, '信息（繁中用「訊息」「資訊」）'],
  [/網絡/u, '網絡（繁中用「網路」）'],
  [/視頻/u, '視頻（繁中用「影片」）'],
  [/默認/u, '默認（繁中用「預設」）'],
  // "Client" is a term used in Chinese, where the individual "user" should be referred to as "user".
  // If this exception is not handled, six correct occurrences of "client" in the legal.ts file will all be reported as errors, and a single false report of access control will render all reports invalid.
  [/用戶(?!端)/u, '用戶（繁中用「使用者」；「用戶端」= client 除外）'],
  [/屏幕/u, '屏幕（繁中用「螢幕」）'],
  [/文件夾/u, '文件夾（繁中用「資料夾」）'],
  [/缺省/u, '缺省（繁中用「預設」）'],
  [/激活/u, '激活（繁中用「啟用」「啟動」）'],
  [/鼠標/u, '鼠標（繁中用「滑鼠」）'],
  [/質量/u, '質量（繁中「質量」是 mass，品質用「品質」）'],
  [/打印/u, '打印（繁中用「列印」）'],
  [/菜單/u, '菜單（繁中用「選單」）'],
  [/程序/u, '程序（繁中用「程式」）'],
];

/**
 * Taiwanese terms used in the interface.
 * Among them, "software", "screen", "default", and "message" contain characters unique to traditional Chinese, and the character recognition criteria may also cause errors.
 * The repetition here is to provide failure information for "this is Taiwanese terminology," rather than "incorporating traditional Chinese 'body'."
 * “Software” and “mouse” are simplified Chinese terms used in Taiwan. The character rules for these terms are unclear, so only this layer can prevent confusion.
 */
const ZH_CN_BANNED: readonly (readonly [RegExp, string])[] = [
  [/軟體|软体/u, '软体（简中用「软件」）'],
  [/螢幕/u, '螢幕（简中用「屏幕」）'],
  [/預設/u, '預設（简中用「默认」）'],
  [/訊息/u, '訊息（简中用「消息」「信息」）'],
  [/滑鼠/u, '滑鼠（简中用「鼠标」）'],
];

describe('中文语域', () => {
  it('繁中文案不使用大陆用词', () => {
    const offenders: string[] = [];
    for (const leaf of languageLeaves) {
      for (const [pattern, reason] of ZH_TW_BANNED) {
        if (pattern.test(leaf.values['zh-TW']))
          offenders.push(`${leaf.path} [zh-TW]：${reason} → ${leaf.values['zh-TW']}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('简中文案不使用台湾用词', () => {
    const offenders: string[] = [];
    for (const leaf of languageLeaves) {
      for (const [pattern, reason] of ZH_CN_BANNED) {
        if (pattern.test(leaf.values['zh-CN']))
          offenders.push(`${leaf.path} [zh-CN]：${reason} → ${leaf.values['zh-CN']}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});
