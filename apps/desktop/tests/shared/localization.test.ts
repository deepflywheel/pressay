import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  auditCatalogs,
  hasHan,
  simplifiedCharsIn,
  traditionalCharsIn,
} from '../../../../scripts/localization/chinese-script.mjs';
import generated from '../../scripts/localization/generated-localizations.json';
import runtimeLocalizations from '../../src/shared/runtime-localizations.json';
import { apiErrorMessageKey, DESKTOP_CATALOGS, localizeLegacy, t } from '../../src/shared/i18n.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8');

describe('Desktop 三语运行时', () => {
  it('取消的读屏播报保留三语，不依赖可见通知', () => {
    expect(t('zh-CN', 'alert.cancelled_title')).toBe('口述已取消');
    expect(t('zh-TW', 'alert.cancelled_title')).toBe('口述已取消');
    expect(t('en-US', 'alert.cancelled_title')).toBe('Dictation canceled');
  });
  /**
   * The character purity is judged using a common character set for all products (scripts/localization/chinese-script.mjs).
   * No longer inline a 26-word blacklist at each end: that list only checks the direction of "traditional Chinese mixed with simplified Chinese".
   * Reverse direction (Chinese characters mixed with traditional and simplified forms) No one checks; moreover, characters like 'need' and 'first' that share forms with other characters may be misreported.
   */
  it('三语 semantic key 完整，占位符一致，字形两个方向都纯', () => {
    expect(generated.version).toBe(2);
    expect(runtimeLocalizations.version).toBe(2);
    expect(
      Object.keys(generated.messages).every((key) => /^legacy\.[a-zA-Z0-9_.-]+$/u.test(key)),
    ).toBe(true);
    expect(Object.keys(generated.messages).every((key) => !hasHan(key))).toBe(true);
    expect(auditCatalogs(DESKTOP_CATALOGS)).toEqual([]);
    for (const row of Object.values(generated.messages)) {
      expect(['curated', 'machine']).toContain(row.provenance);
      expect(!('reviewed' in row) || row.reviewed === true).toBe(true);
      expect(hasHan(row.en)).toBe(false);
      expect(simplifiedCharsIn(row.zhTW)).toEqual([]);
      expect(traditionalCharsIn(row.source)).toEqual([]);
    }

    expect(read('scripts/localization/generate-localizations.mjs')).not.toContain(
      'translate.googleapis.com',
    );
  });

  it('真实活动目录全部经过复核，并精确进入发行运行时投影', () => {
    const shippable = Object.fromEntries(
      Object.entries(generated.messages).filter(
        ([, row]) => row.provenance === 'curated' || ('reviewed' in row && row.reviewed === true),
      ),
    );

    expect(
      Object.values(generated.messages).filter(
        (row) => row.provenance === 'machine' && (!('reviewed' in row) || row.reviewed !== true),
      ),
    ).toEqual([]);
    expect(runtimeLocalizations.messages).toEqual(shippable);
    expect(read('src/shared/i18n.ts')).toContain("from './runtime-localizations.json'");
    expect(read('src/shared/i18n.ts')).not.toContain('generated-localizations.json');
  });

  it('真实目录通过正式发行门禁；未复核负例只存在于临时 fixture', () => {
    const actual = spawnSync(
      process.execPath,
      ['scripts/localization/check-localizations.mjs', '--release'],
      {
        cwd: root,
        encoding: 'utf8',
      },
    );

    expect(`${actual.stdout}${actual.stderr}`).toContain('0 条候选安全回退');
    expect(actual.status).toBe(0);

    const fixtureDirectory = mkdtempSync(path.join(tmpdir(), 'pressay-localization-'));
    try {
      const generatedFixture = structuredClone(generated);
      const runtimeFixture = structuredClone(runtimeLocalizations);
      const candidate = Object.entries(generatedFixture.messages).find(
        ([, row]) => row.provenance === 'machine' && 'reviewed' in row && row.reviewed === true,
      );

      expect(candidate).toBeDefined();
      const [key] = candidate!;
      delete (generatedFixture.messages as Record<string, { reviewed?: boolean }>)[key]!.reviewed;
      delete (runtimeFixture.messages as Record<string, unknown>)[key];
      const generatedPath = path.join(fixtureDirectory, 'generated.json');
      const runtimePath = path.join(fixtureDirectory, 'runtime.json');
      writeFileSync(generatedPath, JSON.stringify(generatedFixture));
      writeFileSync(runtimePath, JSON.stringify(runtimeFixture));

      const rejected = spawnSync(
        process.execPath,
        [
          'scripts/localization/check-localizations.mjs',
          '--release',
          `--generated=${generatedPath}`,
          `--runtime=${runtimePath}`,
        ],
        { cwd: root, encoding: 'utf8' },
      );

      expect(rejected.status).not.toBe(0);
      expect(`${rejected.stdout}${rejected.stderr}`).toContain('本地化发行门禁：1 条');
    } finally {
      rmSync(fixtureDirectory, { recursive: true, force: true });
    }
    const packageJson = JSON.parse(read('package.json')) as { scripts: Record<string, string> };

    expect(packageJson.scripts['package:mac']).toMatch(
      /^pnpm run version:verify && pnpm run locales:release/u,
    );
    expect(packageJson.scripts['package:win']).toMatch(
      /^pnpm run version:verify && pnpm run locales:release/u,
    );
  });

  /**
   * Each sentence should have only one translation.
   *
   * The migration table is indexed by the Chinese original text, while the semantic key table is indexed by the key. Therefore, both tables can have separate copies.
   * "The login status has expired, please log in again." And they couldn't see each other. They really branched off from each other: the same sentence appeared in two different tables.
   * Each has a different English translation. The term that remains after merging must be a product-specific term, not the first one written.
   */
  it('迁移表不得重复任何 semantic key 的简中文案', () => {
    const semantic = new Set(Object.values(DESKTOP_CATALOGS['zh-CN']));
    const duplicated = Object.values(generated.messages)
      .map((row) => row.source)
      .filter((source) => semantic.has(source));

    expect(duplicated).toEqual([]);
  });

  /**
   * Product does not have a "work area": the editing area has been completely deleted.
   *
   * The English table of contents used to contain the note "Open workspace", which is translated as "Work Area" in Chinese. This item no longer exists.
   * Whenever the copy text mentions it again, users will look for a window that doesn't exist. Only check the copy text, not the key names.
   */
  it('三语文案都不再提到工作区', () => {
    const english = [
      ...Object.values(DESKTOP_CATALOGS['en-US']),
      ...Object.values(generated.messages).map((row) => row.en),
    ];

    expect(english.filter((text) => /workspace/iu.test(text))).toEqual([]);
    const traditional = [
      ...Object.values(DESKTOP_CATALOGS['zh-TW']),
      ...Object.values(generated.messages).map((row) => row.zhTW),
    ];

    expect(traditional.filter((text) => text.includes('工作區'))).toEqual([]);
  });

  it('简中和繁中界面默认用「你」', () => {
    const honorificKeys = (['zh-CN', 'zh-TW'] as const).flatMap((locale) =>
      Object.entries(DESKTOP_CATALOGS[locale])
        .filter(([, text]) => text.includes('您'))
        .map(([key]) => `${locale}:${key}`),
    );

    expect(honorificKeys).toEqual([]);
    expect(
      Object.values(generated.messages)
        .flatMap((row) => [row.source, row.zhTW])
        .filter((text) => text.includes('您')),
    ).toEqual([]);
  });

  it('相同源文案可即时切换三语，参数与错误码均按当前语言输出', () => {
    const source = '常用口述语言';

    expect(localizeLegacy('en-US', source)).toBe('Dictation languages');
    expect(localizeLegacy('zh-CN', source)).toBe(source);
    expect(localizeLegacy('zh-TW', source)).toBe('常用口述語言');
    expect(t('en-US', 'history.word_count', { count: 12 })).toBe('12 words');
    expect(t('zh-TW', apiErrorMessageKey({ status: 401, code: 'unauthorized' }))).toContain('登入');
    expect(t('en-US', apiErrorMessageKey({ status: 0 }))).toBe('Could not connect to Pressay');
  });

  /**
   * Semantic key takes precedence over migration table: In the translation, only the version based on the semantic key will be translated.
   * The channel error table was once stored in two separate copies of `error.*`. This assertion makes it impossible for it to re-split.
   */
  it('命中 semantic key 的简中原文按 key 翻译', () => {
    const zhCN = DESKTOP_CATALOGS['zh-CN'];
    for (const key of [
      'error.unauthorized',
      'error.speech_unavailable',
      'error.no_speech',
    ] as const) {
      expect(localizeLegacy('en-US', zhCN[key])).toBe(DESKTOP_CATALOGS['en-US'][key]);
      expect(localizeLegacy('zh-TW', zhCN[key])).toBe(DESKTOP_CATALOGS['zh-TW'][key]);
    }
  });

  /**
   * Roll back the simplified version when the migration table misses. Unreviewed candidate equivalents also miss; before the first public release.
   * The migration table must be cleared, and this rollback entry will also be deleted.
   */
  it('迁移文案未命中时回退简中原文', () => {
    const unknown = '这句话不在任何文案表里';

    expect(localizeLegacy('en-US', unknown)).toBe(unknown);
    expect(localizeLegacy('zh-TW', unknown)).toBe(unknown);
    expect(localizeLegacy('zh-CN', unknown)).toBe(unknown);
  });

  it('renderer、菜单、Tray 与 Alert 都订阅设置变化并保留原始文本', () => {
    const renderer = read('src/renderer/shared/i18n.ts');
    const main = read('src/main/index.ts');
    const tray = read('src/main/shell/tray.ts');
    const alerts = read('src/main/notifications/desktop-notifications.ts');
    const bubble = read('src/renderer/shared/alert-bubble.tsx');

    expect(renderer).toContain('originalText');
    expect(renderer).toContain('renderedText');
    expect(renderer).toContain('api.settings.onChanged(listener)');
    // The interface language is determined by device settings or account preferences: any change in either component will rebuild the menu and tray.
    expect(main).toContain("settingsEvents.on('changed', setupApplicationMenu)");
    expect(tray).toContain('const locale = resolveInterfaceLocale()');
    expect(alerts).toContain('this.relocalize()');
    expect(read('src/main/notifications/desktop-notification-scheduler.ts')).toContain(
      'private message(spec: AlertTextSpec): AlertMessage',
    );
    // Natural language is only generated for the current renderer and in the current locale; the main process only transmits key/values across processes.
    expect(bubble).toContain('localizeAlertMessage(locale, t, alert.title)');
    expect(alerts).not.toContain('localizeLegacy(');
  });

  /**
   * Cross-process results must not be presented in natural language sentences.
   *
   * Once `ComposerRewriteResult` and four auth channels returned the translated sentences from the main process.
   * Login page, Hub three panels, and onboarding directly setError(result.message).
   * Once the sentence crosses the boundary, switching the interface language becomes impossible, and the parameters cannot be reversed.
   * Two things are fixed here: The IPC declaration does not contain the bare `message: string`;
   * The main process does not exist; the API fails to translate the function into sentences (`apiErrorMessage` has been deleted, only `apiErrorMessageKey` remains).
   */
  it('IPC 结果只传语义 key，不传成句', () => {
    const contract = read('src/shared/ipc-contract.ts');

    expect(contract).not.toMatch(/message:\s*string/u);
    expect(contract).toContain('message: AlertMessage');
    const i18n = read('src/shared/i18n.ts');

    expect(i18n).toContain('export function apiErrorMessageKey(');
    expect(i18n).not.toMatch(/export function apiErrorMessage\(/u);
    for (const file of [
      'src/main/account/auth-store.ts',
      'src/main/voice/voice-run-controller.ts',
    ]) {
      expect(read(file)).not.toMatch(/message:\s*t\(/u);
    }
  });

  /**
   * The default value of interpolation parameters must be language-independent.
   *
   * A missing version number once used `新版本` as the fallback parameter.
   * `t('en-US', 'alert.update_ready', {version: '新版本'})` therefore rendered `Version 新版本 is ready`.
   * Interpolated parameters bypass the translation catalog.
   * The fallback marker can change as long as it contains no Chinese characters.
   */
  it('版本号缺失时的回退值不带语言', () => {
    const fallback = /state\.latestVersion \?\? (.+);/u.exec(
      read('src/main/notifications/desktop-notifications.ts'),
    )?.[1];

    expect(fallback).toBeDefined();
    expect(hasHan(fallback ?? '')).toBe(false);
  });
});
