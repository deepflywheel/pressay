import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  hasHan,
  simplifiedCharsIn,
  traditionalCharsIn,
} from '../../../../scripts/localization/chinese-script.mjs';

import { zhCNSemanticCopy } from './semantic-catalog.mjs';
import { collectUiChinese, sourceFiles } from './ui-strings.mjs';

// The combined runner has already executed this same script with --release.
// Explicit release checks and standalone commands never use that shortcut.
if (
  process.argv.length === 3 &&
  process.argv[2] === '--if-needed' &&
  process.env.DF_PRESSAY_DESKTOP_COLLECTION_PREPARED === '1'
) {
  console.log('[desktop] Reusing the stricter preflight localization check.');
  process.exit(0);
}

const root = path.resolve('src');
const optionPath = (name) => {
  const prefix = `${name}=`;
  const raw = process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
  return raw ? path.resolve(raw) : undefined;
};
/** Five windows display content, each with an HTML entry and a renderer directory with the same name.
 *  audio is an invisible audio capture renderer, web-assets is a screenshot capture tool, and there are no descriptions for them. */
const RENDERER_ENTRIES = ['hub', 'login', 'onboarding', 'capsule', 'alert', 'translation'];
const generated = JSON.parse(
  readFileSync(
    optionPath('--generated') ?? path.join(import.meta.dirname, 'generated-localizations.json'),
    'utf8',
  ),
);
const catalog = generated.messages ?? {};
const runtime = JSON.parse(
  readFileSync(
    optionPath('--runtime') ?? path.join(root, 'shared/runtime-localizations.json'),
    'utf8',
  ),
);
const runtimeCatalog = runtime.messages ?? {};
const bySource = new Map(
  Object.entries(catalog).map(([key, row]) => [row.source, { ...row, key }]),
);

const { literals, templates } = collectUiChinese(root, [
  // Compiled only during development of the Profile; its Chinese content does not appear in any released products.
  path.join(root, 'main/runtime/input-coordinators/development.ts'),
  // Copywriting Table of Contents: Its "original text" is the index of the translation, not raw copy waiting to be translated.
  path.join(root, 'shared/i18n.ts'),
  // Transport layer does not generate interface text: `ApiFailure.message` Only included in devlog. The sentence on the screen is handled by
  // `apiErrorMessage(locale, failure)` Retrieved from `error.*`. Use this diagnostic string as the interface text.
  // It forces people to write English translations for "the provider catalog returned incompatible data" — it will never appear on any interface.
  path.join(root, 'main/api/api-client.ts'),
]);

/*
 * The simplified Chinese text with semantic keys does not enter the migration table: `localizeLegacy` should be translated according to the key first.
 * Creating another copy of the migration table would only result in a second translation, and no one would modify both places at the same time.
 */
const semantic = zhCNSemanticCopy(path.join(root, 'shared/i18n.ts'));
const required = new Map([...literals].filter(([source]) => !semantic.has(source)));

const problems = [];

if (generated.version !== 2 || runtime.version !== 2) {
  problems.push('桌面迁移文案必须使用带 provenance/reviewed 的 version 2 结构');
}

const invalidQuality = Object.entries(catalog).flatMap(([key, row]) => {
  if (!['curated', 'machine'].includes(row.provenance)) return [`${key}：缺少有效 provenance`];
  if (row.reviewed !== undefined && row.reviewed !== true)
    return [`${key}：reviewed 只能省略或为 true`];
  return [];
});
if (invalidQuality.length) problems.push(`迁移文案质量属性无效：\n${invalidQuality.join('\n')}`);

const shippableEntries = Object.entries(catalog).filter(
  ([, row]) => row.provenance === 'curated' || row.reviewed === true,
);
const shippable = Object.fromEntries(shippableEntries);
if (JSON.stringify(runtimeCatalog) !== JSON.stringify(shippable)) {
  problems.push(
    'runtime-localizations.json 必须精确等于候选目录中 curated/reviewed 的投影，请重跑 locales:generate',
  );
}
const pendingSources = Object.values(catalog)
  .filter((row) => row.provenance !== 'curated' && row.reviewed !== true)
  .map((row) => row.source);
if (process.argv.includes('--release') && pendingSources.length) {
  const sample = pendingSources
    .slice(0, 20)
    .map((source) => `- ${source}`)
    .join('\n');
  const omitted =
    pendingSources.length > 20 ? `\n- 另有 ${String(pendingSources.length - 20)} 条` : '';
  problems.push(
    `桌面本地化发行门禁：${String(pendingSources.length)} 条活动文案仍只有未经复核的机器候选；` +
      `候选不会进入运行时，也不得进入正式发行。\n${sample}${omitted}`,
  );
}

/*
 * The Chinese text with interpolation is considered a defect, not "to be translated".
 *
 * The extractor used to read only StringLiteral and NoSubstitutionTemplateLiteral nodes.
 * Templates with substitutions, such as `新版本 ${version} 已就绪`, stayed out of the catalog even when verification reported success.
 * Translating an assembled sentence requires recovering its substitutions and may preserve the wrong word order.
 * Use a semantic key so each locale can place substitutions in the correct positions.
 */
if (templates.length) {
  problems.push(
    `带中文的模板字符串必须改成 t(locale, key, values)：\n${templates
      .map((item) => `${item.file}:${String(item.line)}  ${item.text}`)
      .join('\n')}`,
  );
}

const missing = [...required.keys()].filter((source) => {
  const row = bySource.get(source);
  return !row?.key || !row.en?.trim() || !row.zhTW?.trim();
});
if (missing.length) problems.push(`缺失翻译：\n${missing.join('\n')}`);

/*
 * stale: Perform reconciliation both for the source and key.
 *
 * Key is in the format of `legacy.<file-path>.<hash>`, and the path indicates the location at the time of generation. After the file is renamed or moved,
 * If only compared by the source, the old path would remain unchanged in the key and go unnoticed—thus, the copywriter has long pointed to it.
 * For files that do not exist, those who search for them will only end up looking in vain.
 */
const staleSources = [...bySource.keys()].filter((source) => !required.has(source));
const misplacedKeys = Object.entries(catalog).flatMap(([key, row]) => {
  const file = required.get(row.source);
  if (!file) return [];
  const expected = `legacy.${file.replace(/\.(?:ts|tsx)$/u, '').replaceAll(path.sep, '.')}.`;
  return key.startsWith(expected) ? [] : [`${key} → 现在住在 ${file}`];
});
if (staleSources.length) problems.push(`残留翻译：\n${staleSources.join('\n')}`);
if (misplacedKeys.length) problems.push(`key 里的文件路径已过期：\n${misplacedKeys.join('\n')}`);

const unstableKeys = Object.keys(catalog).filter(
  (key) => !/^legacy\.[a-zA-Z0-9_.-]+$/u.test(key) || hasHan(key),
);
if (unstableKeys.length) problems.push(`不稳定 key：\n${unstableKeys.join('\n')}`);
if (Object.keys(catalog).length !== bySource.size) problems.push('迁移文案 source 必须唯一');

/*
 * The purity of character shapes is checked in both directions. The criteria are based on the character pairs shared by all products (scripts/localization/chinese-script.mjs).
 * Previously, a 26-character blacklist was included in the inline content, which only checked for the presence of simplified Chinese characters mixed with traditional Chinese characters. Additionally, terms like "need" and "first" were also checked.
 * Characters shared by two fonts may be falsely reported—the system may report an error once, but no one will trust it again.
 */
for (const [key, row] of Object.entries(catalog)) {
  if (hasHan(row.en)) problems.push(`${key}：英文含汉字「${row.en}」`);
  const simplified = simplifiedCharsIn(row.zhTW);
  if (simplified.length)
    problems.push(`${key}：繁中混入简体「${simplified.join('')}」→ ${row.zhTW}`);
  const traditional = traditionalCharsIn(row.source);
  if (traditional.length)
    problems.push(`${key}：简中源文混入繁体「${traditional.join('')}」→ ${row.source}`);
}

/*
 * "You" not "You": The full version and the website, as well as the mobile version, use the same pronoun.
 * Mixed usage is not a matter of style—when the same product is referred to with different names in two adjacent sentences, it reads like two people are speaking.
 */
for (const [key, row] of Object.entries(catalog)) {
  for (const [locale, text] of [
    ['简中', row.source],
    ['繁中', row.zhTW],
  ]) {
    if (text.includes('您'))
      problems.push(`${key}：${locale}用了「您」，全端统一用「你」→ ${text}`);
  }
}

/*
 * Each renderer entry requires installing the document translator separately.
 *
 * The translator is installed according to the document: The installation in the editing area does not mean the installation in the notification area. Both the notification area and the menu area have been installed missing.
 * Therefore, the prompts generated by the main process are displayed in Simplified Chinese on the screen in en-US / zh-TW formats.
 * Those `data-no-localize` in the menu are completely dead code—and they don’t report any errors.
 */
for (const entry of RENDERER_ENTRIES) {
  const installed = sourceFiles(path.join(root, `renderer/${entry}`)).some((file) =>
    /useDesktopLocalization\s*\(/u.test(readFileSync(file, 'utf8')),
  );
  if (!installed)
    problems.push(`renderer/${entry} 没有调用 useDesktopLocalization：整扇窗永远停在简体中文`);
}

/*
 * <title> of each window.
 *
 * It appears on the window title bar and taskbar without going through a document translator, so it must be a brand name that is language-independent.
 * `onboarding.html` It used to read "Pressay Boot", which is the same four words in all three interface languages.
 * `<html lang="en-US">` Similarly: the translator takes over the previous security rollback.
 */
for (const html of RENDERER_ENTRIES) {
  const markup = readFileSync(path.join(root, `renderer/${html}.html`), 'utf8');
  const openingTag = /<html(?=\s|>)[^>]*>/iu.exec(markup)?.[0] ?? '';
  if (!/\slang\s*=\s*(?:"en-US"|'en-US')(?=\s|>)/u.test(openingTag)) {
    problems.push(`${html}.html 必须以英文安全回退`);
  }
  const title = /<title>([^<]*)<\/title>/u.exec(markup)?.[1] ?? '';
  if (hasHan(title))
    problems.push(
      `${html}.html 的 <title>${title}</title> 含汉字：窗口标题不经翻译器，只能用品牌名`,
    );
}

if (problems.length) throw new Error(problems.join('\n\n'));
process.stdout.write(
  `已验证 ${String(literals.size)} 条桌面上屏文案：${String(literals.size - required.size)} 条已由 semantic key 覆盖，` +
    `${String(required.size)} 条走迁移表；${String(shippableEntries.length)} 条可上屏，` +
    `${String(pendingSources.length)} 条候选安全回退；三语结构、字形与窗口标题成立。\n`,
);
