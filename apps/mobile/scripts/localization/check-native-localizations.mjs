/**
 * Trilingual reconciliation for the native layer (iOS `.lproj` / Android `res/values*` / Store copy).
 *
 * The reason for separating from `check-localizations.mjs` is that the source of facts is different: that one looked at the React Native source code.
 * Chinese literal values and the generated translated tables; this checks the resources actually compiled into the package by Xcode and Gradle.
 * And the store copy that is only read during the release process. The failure modes of both are different—the typical failure of native resources is
 * "Key exists in one language but not in the other two," and it is compiled for that specific device, returning to another language on that platform."
 *
 * The criteria for simplicity and placeholder usage are uniformly handled using product-level scripts/localization/chinese-script.mjs, and no inline character lists are provided here.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMobileBuildDirectory } from '../mobile-artifacts.mjs';

import {
  auditCatalogs,
  hasHan,
  simplifiedCharsIn,
  traditionalCharsIn,
} from '../../../../scripts/localization/chinese-script.mjs';

// The criterion must be callable directly by verify, Xcode, and human intervention. Therefore, the path is anchored in the script itself, not in the current working directory.
const APP = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const problems = [];
const note = (message) => problems.push(message);

/** `.lproj` Directory name ↔ Display language value; the mapping between the two names appears only here once. */
const LPROJ = { 'en-US': 'en', 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant' };
const LOCALES = Object.keys(LPROJ);

/** `"key" = "value";`, allow escaped quotes. */
const STRINGS_ENTRY = /^\s*"((?:[^"\\]|\\.)*)"\s*=\s*"((?:[^"\\]|\\.)*)"\s*;/gmu;

/** printf family placeholders (iOS `%@`, Android `%1$02d`); `{name}` is handled by chinese-script. */
const PRINTF = /%(?:\d+\$)?[-+ 0#]*\d*(?:\.\d+)?[@a-zA-Z]/gu;

function printfShape(text) {
  return [...String(text).matchAll(PRINTF)]
    .map((match) => match[0])
    .sort()
    .join(',');
}

function readStrings(file) {
  if (!existsSync(file)) return null;
  const catalog = {};
  for (const [, key, value] of readFileSync(file, 'utf8').matchAll(STRINGS_ENTRY))
    catalog[key] = value;
  return catalog;
}

function walk(directory, skip = new Set(['Pods', 'build', 'node_modules', '.gradle'])) {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return skip.has(entry.name) ? [] : walk(path, skip);
    return [path];
  });
}

function sourceText(directories, pattern) {
  return directories
    .flatMap((directory) => walk(join(APP, directory)))
    .filter((file) => pattern.test(file))
    .map((file) => readFileSync(file, 'utf8'))
    .join('\n');
}

/** Three-language catalog reconciliation: key collection, empty copywriting, simplicity and complexity, placeholders. */
function auditThree(label, catalogs) {
  for (const problem of auditCatalogs(catalogs)) note(`${label}：${problem}`);
  const keys = new Set(LOCALES.flatMap((locale) => Object.keys(catalogs[locale] ?? {})));
  for (const key of keys) {
    const shapes = LOCALES.map((locale) => printfShape(catalogs[locale]?.[key] ?? ''));
    if (new Set(shapes).size > 1) {
      note(
        `${label}：${key} 的 printf 占位符不一致 ${LOCALES.map((l, i) => `${l}=[${shapes[i]}]`).join(' ')}`,
      );
    }
  }
}

// ---------------------------------------------------------------- iOS Copywriting Table

/**
 * `the product behavior` Do not use the simplified text as the key: When using the original text as an index, correct any typos.
 * Just break the three directories together, and the fallback for word retrieval failure will revert to plain Chinese—users in both English and Traditional Chinese will see the simplified version.
 */
const SEMANTIC_KEY = /^[A-Za-z][A-Za-z0-9_.]*$/u;

const IOS_TARGETS = [
  { name: 'PressayMobile', sources: ['ios/PressayMobile', 'ios/Shared'] },
  { name: 'PressayKeyboard', sources: ['ios/PressayKeyboard', 'ios/Shared'] },
];

for (const target of IOS_TARGETS) {
  const catalogs = {};
  for (const locale of LOCALES) {
    const file = join(APP, 'ios', target.name, `${LPROJ[locale]}.lproj/Localizable.strings`);
    const catalog = readStrings(file);
    if (!catalog) {
      note(`${target.name}：缺 ${LPROJ[locale]}.lproj/Localizable.strings`);
      continue;
    }
    catalogs[locale] = catalog;
  }
  if (Object.keys(catalogs).length < LOCALES.length) continue;
  auditThree(`${target.name} Localizable`, catalogs);

  for (const key of Object.keys(catalogs['en-US'])) {
    if (!SEMANTIC_KEY.test(key))
      note(`${target.name}：「${key}」不是语义 key（禁止拿文案原文当 key）`);
  }

  // Dead Key: In Swift/ObjC, only keys that appear as literals are considered referenced. It is better to miss a reference than to report an incorrect one, so all literals are included.
  const code = sourceText(target.sources, /\.(swift|m|h)$/u);
  const referenced = new Set(
    [...code.matchAll(/"([A-Za-z][A-Za-z0-9_.]*)"/gu)].map((match) => match[1]),
  );
  const defined = new Set(Object.keys(catalogs['en-US']));
  for (const key of defined) {
    if (!referenced.has(key))
      note(`${target.name}：文案 ${key} 无人引用（三语共 3 条），删掉或接上`);
  }

  /*
   * Reverse: An entry was obtained for a key that does not exist. It was compiled—`PressayLocalization.text` could not find an entry and thus returned.
   * To the key itself, the user sees an internal identifier like `error.pip.stopped` on the interface.
   * Android has a compiler to ensure compatibility (`R.string.x` is not present, so compilation is not possible), while on the iOS side, this is the only criterion that matters.
   *
   * The literal quantity of the word entry must be key; additionally, the point where the namespace matches an existing entry is also considered a literal quantity.
   * Covering calls of the type `error("error.pip.stopped")` that are wrapped locally and then take words.
   * Also avoid terms that closely resemble "key", such as `stop.fill` (SF Symbol).
   */
  const namespaces = new Set(
    [...defined].filter((key) => key.includes('.')).map((key) => key.split('.')[0]),
  );
  // Extract the literal value from the entire actual parameter, not just the one immediately following the parentheses: `localized(active ? "a" : "b")` Both need to be considered.
  const used = new Set(
    [
      ...code.matchAll(
        /(?:\blocalized|PressayLocalization\.text|PressayAppStrings\.text)\(([^)]*)\)/gu,
      ),
    ].flatMap((match) =>
      [...match[1].matchAll(/"([A-Za-z][A-Za-z0-9_.]*)"/gu)].map((literal) => literal[1]),
    ),
  );
  for (const [, literal] of code.matchAll(/"([A-Za-z][A-Za-z0-9_.]*)"/gu)) {
    if (literal.includes('.') && namespaces.has(literal.split('.')[0])) used.add(literal);
  }
  for (const key of used) {
    if (!defined.has(key))
      note(`${target.name}：源码取 ${key} 但三语目录里没有条目（取词会回落成 key 本身上屏）`);
  }
}

// iOS Info.plist Multilingual

/** `format` Use raw for scalars and json for arrays: plutil refuses to serialize raw string sequences into JSON. */
function plistValue(file, key, format = 'raw') {
  try {
    if (process.platform === 'win32') {
      // Preserve the plist types on hosts without Apple's plutil.
      const value = JSON.parse(
        execFileSync(
          'python',
          [
            '-I',
            '-c',
            'import json, plistlib, sys; print(json.dumps(plistlib.loads(open(sys.argv[1], "rb").read())[sys.argv[2]]))',
            file,
            key,
          ],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
        ),
      );
      return format === 'json' ? JSON.stringify(value) : typeof value === 'string' ? value : null;
    }
    return execFileSync('plutil', ['-extract', key, format, '-o', '-', file], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

/** The purpose descriptions in the host app Info.plist are left as placeholders; the only factual source for the main text is `.lproj/InfoPlist.strings`. */
const PURPOSE_PLACEHOLDER = 'Localized in InfoPlist.strings';
const PURPOSE_KEYS = ['NSMicrophoneUsageDescription'];

for (const target of IOS_TARGETS) {
  const infoPlist = join(APP, 'ios', target.name, 'Info.plist');
  if (plistValue(infoPlist, 'CFBundleDevelopmentRegion') !== 'en') {
    note(
      `${target.name}/Info.plist：CFBundleDevelopmentRegion 必须是 en（缺它时系统按未知语言回落）`,
    );
  }
  const localizations = plistValue(infoPlist, 'CFBundleLocalizations', 'json');
  if (localizations !== JSON.stringify(['en', 'zh-Hans', 'zh-Hant'])) {
    note(
      `${target.name}/Info.plist：CFBundleLocalizations 必须正好是 en / zh-Hans / zh-Hant，实为 ${localizations}`,
    );
  }

  const catalogs = {};
  for (const locale of LOCALES) {
    const catalog = readStrings(
      join(APP, 'ios', target.name, `${LPROJ[locale]}.lproj/InfoPlist.strings`),
    );
    if (!catalog) {
      note(
        `${target.name}：缺 ${LPROJ[locale]}.lproj/InfoPlist.strings（显示名会硬编码成开发区域语言）`,
      );
      continue;
    }
    catalogs[locale] = catalog;
  }
  if (Object.keys(catalogs).length === LOCALES.length)
    auditThree(`${target.name} InfoPlist`, catalogs);
}

for (const key of PURPOSE_KEYS) {
  const raw = plistValue(join(APP, 'ios/PressayMobile/Info.plist'), key);
  if (raw !== PURPOSE_PLACEHOLDER) {
    note(
      `PressayMobile/Info.plist：${key} 必须是占位「${PURPOSE_PLACEHOLDER}」，正文只写在 .lproj（实为 ${raw}）`,
    );
  }
  for (const locale of LOCALES) {
    const catalog =
      readStrings(join(APP, 'ios/PressayMobile', `${LPROJ[locale]}.lproj/InfoPlist.strings`)) ?? {};
    if (!catalog[key]?.trim())
      note(`PressayMobile ${LPROJ[locale]}.lproj/InfoPlist.strings 缺 ${key}`);
  }
}

// The host app does not send any system notifications: Declaring the purpose but lacking functionality will be subject to review, so the purpose description should not be included.
for (const locale of LOCALES) {
  const catalog =
    readStrings(join(APP, 'ios/PressayMobile', `${LPROJ[locale]}.lproj/InfoPlist.strings`)) ?? {};
  if ('NSUserNotificationUsageDescription' in catalog) {
    note(`PressayMobile ${locale} 不得声明通知用途：主 App 没有通知功能`);
  }
}

// Xcode Project Registration and Disk Reconciliation

const pbxproj = readFileSync(join(APP, 'ios/PressayMobile.xcodeproj/project.pbxproj'), 'utf8');
for (const target of IOS_TARGETS) {
  for (const locale of LOCALES) {
    for (const name of ['Localizable.strings', 'InfoPlist.strings']) {
      const relative = `${LPROJ[locale]}.lproj/${name}`;
      if (!existsSync(join(APP, 'ios', target.name, relative))) continue;
      // In the project, the resources of the host app have a directory prefix, while those without an extension are also considered registered. Both methods are acceptable.
      if (
        !pbxproj.includes(`${target.name}/${relative}`) &&
        !pbxproj.includes(`path = "${relative}"`) &&
        !pbxproj.includes(`path = ${relative}`)
      ) {
        note(`${target.name}/${relative} 在磁盘上但没登记进 project.pbxproj，不会打进包`);
      }
    }
  }
}
const knownRegions = /knownRegions = \(([^)]*)\)/su.exec(pbxproj)?.[1] ?? '';
for (const region of ['en', 'zh-Hans', 'zh-Hant']) {
  if (!new RegExp(`(^|[\\s"])${region}("|,)`, 'u').test(knownRegions))
    note(`project.pbxproj knownRegions 缺 ${region}`);
}

// ------------------------------------------------------------------- Android

const ANDROID_VALUES = { 'en-US': 'values', 'zh-CN': 'values-zh-rCN', 'zh-TW': 'values-zh-rTW' };
const androidCatalogs = {};
for (const locale of LOCALES) {
  const file = join(APP, 'android/app/src/main/res', ANDROID_VALUES[locale], 'strings.xml');
  if (!existsSync(file)) {
    note(`Android 缺 ${ANDROID_VALUES[locale]}/strings.xml`);
    continue;
  }
  const catalog = {};
  for (const [, key, value] of readFileSync(file, 'utf8').matchAll(
    /<string\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/string>/gu,
  )) {
    // In XML, `'` must be escaped to `\'`. After restoration, the character shape should be judged again; otherwise, the backslash may be included in the character count.
    catalog[key] = value.replace(/\\(['"])/gu, '$1').replace(/&amp;/gu, '&');
  }
  androidCatalogs[locale] = catalog;
}
if (Object.keys(androidCatalogs).length === LOCALES.length) {
  auditThree('Android strings', androidCatalogs);
  const kotlin = sourceText(['android/app/src/main'], /\.(kt|java|xml)$/u);
  for (const key of Object.keys(androidCatalogs['en-US'])) {
    if (!new RegExp(`(?:R\\.string\\.|@string/)${key}\\b`, 'u').test(kotlin)) {
      note(`Android：文案 ${key} 无人引用（三语共 3 条），删掉或接上`);
    }
  }
}

// Shop Three Language Script

/** Hard limit of Play; uploading with more than one character will result in rejection. */
const PLAY_LIMITS = { title: 30, shortDescription: 80, fullDescription: 4000 };

const playCatalogs = {};
for (const locale of LOCALES) {
  const file = join(APP, 'store', 'play-store', `${locale}.json`);
  if (!existsSync(file)) {
    note(
      `Google Play 缺 store/play-store/${locale}.json（商店文案按英语主语言 + 简繁同时维护，供日后上架）`,
    );
    continue;
  }
  const entry = JSON.parse(readFileSync(file, 'utf8'));
  playCatalogs[locale] = entry;
  for (const [field, limit] of Object.entries(PLAY_LIMITS)) {
    if (typeof entry[field] !== 'string' || !entry[field].trim()) {
      note(`store/play-store/${locale}.json 缺 ${field}`);
      continue;
    }
    if (entry[field].length > limit)
      note(
        `store/play-store/${locale}.json 的 ${field} 有 ${entry[field].length} 字，超过 Play 上限 ${limit}`,
      );
  }
}
if (Object.keys(playCatalogs).length === LOCALES.length) auditThree('Google Play', playCatalogs);

// The App Store copywriting follows the same set of character judgment criteria: using simplified Chinese characters in mixed traditional and simplified styles, and vice versa, is also a flaw.
const APP_STORE = { 'en-US': 'en-US', 'zh-CN': 'zh-Hans', 'zh-TW': 'zh-Hant' };
const APP_STORE_FIELDS = ['name', 'subtitle', 'description', 'keywords', 'promotionalText'];
const storeCatalogs = {};
for (const locale of LOCALES) {
  const file = join(APP, 'store', 'app-store', `${APP_STORE[locale]}.json`);
  if (!existsSync(file)) {
    note(`App Store 缺 store/app-store/${APP_STORE[locale]}.json`);
    continue;
  }
  const entry = JSON.parse(readFileSync(file, 'utf8'));
  storeCatalogs[locale] = Object.fromEntries(
    APP_STORE_FIELDS.map((field) => [field, entry[field] ?? '']),
  );
}
if (Object.keys(storeCatalogs).length === LOCALES.length) {
  // `name` is the brand name Pressay, which is trilingual and homomorphic. The criterion for English words containing Chinese characters has no significance to it—only the purity of the character shape is considered.
  for (const locale of ['zh-CN', 'zh-TW']) {
    for (const [field, text] of Object.entries(storeCatalogs[locale])) {
      const mixed = locale === 'zh-CN' ? traditionalCharsIn(text) : simplifiedCharsIn(text);
      if (mixed.length)
        note(
          `store/app-store/${APP_STORE[locale]}.json 的 ${field} 混入${locale === 'zh-CN' ? '繁' : '简'}体「${mixed.join('')}」`,
        );
    }
  }
  for (const [field, text] of Object.entries(storeCatalogs['en-US'])) {
    if (hasHan(text)) note(`store/app-store/en-US.json 的 ${field} 含汉字`);
  }
}

// The title of the store screenshot matches the demo text by the same criterion; the original text of the instruction is in another language, so it is not checked.
const screenshotsFile = join(APP, 'store', 'app-store', 'screenshots.json');
if (!existsSync(screenshotsFile)) note('App Store 缺 store/app-store/screenshots.json');
else {
  const screenshots = JSON.parse(readFileSync(screenshotsFile, 'utf8'));
  for (const locale of LOCALES) {
    const entry = screenshots[APP_STORE[locale]];
    if (!entry) {
      note(`store/app-store/screenshots.json 缺 ${APP_STORE[locale]}`);
      continue;
    }
    const shotTexts = (shot) =>
      [
        shot.title,
        shot.draft,
        shot.instruction,
        shot.typing,
        shot.voice,
        ...(shot.places ?? []),
        ...(typeof shot.spoken === 'string'
          ? [shot.spoken]
          : (shot.spoken ?? []).map((segment) => segment.text)),
      ].filter((text) => typeof text === 'string');
    const texts = [
      ...entry.shots.flatMap(shotTexts),
      entry.messageDraft,
      entry.contact?.name ?? '',
      ...entry.history.map((item) => item.text),
    ];
    for (const text of texts) {
      if (locale === 'en-US') {
        if (hasHan(text)) note(`store/app-store/screenshots.json 的 en-US 文本含汉字「${text}」`);
        continue;
      }
      const mixed = locale === 'zh-CN' ? traditionalCharsIn(text) : simplifiedCharsIn(text);
      if (mixed.length)
        note(
          `store/app-store/screenshots.json 的 ${APP_STORE[locale]} 文本混入${locale === 'zh-CN' ? '繁' : '简'}体「${mixed.join('')}」`,
        );
    }
  }
}

// ------------------------------------------- System Language Normalization: Swift Running Shared Fixtures

/**
 * Normalization has implementations in Contracts, Swift, and Kotlin, but none of them can import each other; what can be shared is only the values.
 * On the Kotlin side, the same fixture is read by PressayStoreTest. Here, the Swift side is compiled using a single Swiftc file.
 * It only relies on Foundation, and can be compiled in just a few seconds without the need for a full iOS build.
 */
const fixturePath = join(APP, '../../packages/contracts/fixtures/display-locale.json');
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'));
if (!Array.isArray(fixture.cases) || fixture.cases.length === 0)
  note('display-locale fixture 为空即等于没有判据');
else {
  const compiler = process.platform === 'win32' && process.env.DF_PRESSAY_WSL_SWIFTC;
  const distro = process.env.DF_PRESSAY_WSL_DISTRO;
  const wsl = distro ? ['-d', distro] : [];
  let swiftc = true;
  try {
    if (compiler)
      execFileSync('wsl.exe', [...wsl, '--exec', compiler, '--version'], { stdio: 'ignore' });
    else execFileSync('swiftc', ['--version'], { stdio: 'ignore' });
  } catch {
    swiftc = false;
  }
  if (!swiftc) note('找不到 swiftc，Swift 侧归一化未验证（Kotlin 侧仍由 PressayStoreTest 覆盖）');
  else {
    const workspace = createMobileBuildDirectory('locale-');
    try {
      writeFileSync(
        join(workspace, 'main.swift'),
        `import Foundation
let cases = (try! JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
  as! [String: Any])["cases"] as! [[String: String]]
for entry in cases {
  let actual = PressayDisplayLocale.normalize(entry["input"]!)
  if actual != entry["expected"]! { print("\\(entry["input"]!)|\\(actual)|\\(entry["expected"]!)") }
}
`,
      );
      let output;
      if (compiler) {
        writeFileSync(
          join(workspace, 'PressayDisplayLocale.swift'),
          readFileSync(join(APP, 'ios/Shared/PressayDisplayLocale.swift')),
        );
        writeFileSync(join(workspace, 'display-locale.json'), readFileSync(fixturePath));
        // Keep the executable on the Linux filesystem so Windows can clean up the workspace.
        const script = [
          'set -eu',
          'export PATH="$(dirname "$1"):/usr/bin:/bin"',
          'bin=$(mktemp)',
          'trap \'rm -f -- "$bin"\' EXIT',
          '"$1" -O -o "$bin" PressayDisplayLocale.swift main.swift',
          '"$bin" display-locale.json',
        ].join('\n');
        output = execFileSync(
          'wsl.exe',
          [...wsl, '--cd', workspace, '--exec', 'bash', '-c', script, 'pressay-locale', compiler],
          { encoding: 'utf8', stdio: 'pipe' },
        ).trim();
      } else {
        const binary = join(workspace, 'locale-check');
        execFileSync(
          'swiftc',
          [
            '-O',
            '-o',
            binary,
            join(APP, 'ios/Shared/PressayDisplayLocale.swift'),
            join(workspace, 'main.swift'),
          ],
          { stdio: 'pipe' },
        );
        output = execFileSync(binary, [fixturePath], { encoding: 'utf8' }).trim();
      }
      for (const line of output ? output.split('\n') : []) {
        const [input, actual, expected] = line.split('|');
        note(`Swift 归一化：「${input}」→ ${actual}，应为 ${expected}`);
      }
    } catch (error) {
      note(`Swift 归一化判据跑不起来：${error.stderr?.toString() || error.message}`);
    } finally {
      rmSync(workspace, {
        recursive: true,
        force: true,
        ...(process.platform === 'win32' ? { maxRetries: 3, retryDelay: 150 } : {}),
      });
    }
  }
}

if (problems.length > 0) {
  process.stderr.write(
    `原生三语对账不通过 ${problems.length} 条：\n${problems.map((line) => `- ${line}`).join('\n')}\n`,
  );
  process.exit(1);
}
process.stdout.write(
  '已验证 iOS 两个 target 的 .lproj 与 Info.plist、Android res/values、App Store 与 Google Play 三语文案，以及 Swift 系统语言归一化。\n',
);
