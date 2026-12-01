import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';

import { auditCatalogs } from '../../../../scripts/localization/chinese-script.mjs';
import {
  assertLocalizationReleaseReady,
  inspectLocalizationQuality,
} from './localization-quality.mjs';

function collectSourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) return collectSourceFiles(file);
    if (
      !entry.isFile() ||
      !/\.(ts|tsx)$/u.test(file) ||
      file.endsWith('.test.ts') ||
      file.endsWith('.test.tsx') ||
      // `.localized.*` The file comes with three languages (legal documents, language names, CLDR list separator).
      // They are not 'simplified source text + translation to be generated'. Including them in the catalog may lead to omissions or errors.
      /\.localized\.tsx?$/u.test(file)
    )
      return [];
    return [file];
  });
}

// Components such as Text/Field are defaulted to use translate as a backup, but there are imperative APIs (system sharing panel, clipboard,
// Native Alert and identical HeroUI dialog boxes showAlert, failure reasons delivered to keyboard extension) Display whatever is received—Chinese text quantities are directly passed
// These are missed translations, and the static check for "translated versions" doesn't catch cases where the translation function is called but the translation itself isn't included.
// The third parameter of completeKeyboardVoiceRequest will be displayed on the keyboard as is, similar to the first three parameters.
const IMPERATIVE_TEXT_APIS =
  /^(?:mobileRuntime\.(?:shareText|copyText|completeKeyboardVoiceRequest)|Alert\.alert|showAlert)$/u;

const files = collectSourceFiles('src').sort();
const required = new Set();
const requiredAt = new Map();
const unwrappedImperative = [];
for (const file of files) {
  const sourceFile = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const require_ = (text, node) => {
    if (!/\p{Script=Han}/u.test(text) && !/^mobile\.[a-z0-9_.]+$/u.test(text)) return;
    required.add(text);
    if (!requiredAt.has(text)) {
      const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart());
      requiredAt.set(text, `${file}:${line + 1}`);
    }
  };
  const visit = (node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      require_(node.text, node);
    if (ts.isJsxText(node)) require_(node.text.trim(), node);
    // Every segment of the template string is also text. The check based on literal values does not reveal the "seconds" in `${a}秒`.
    // So, the entire string that is concatenated during runtime is neither found in the directory nor is it being looked up by anyone, and it is displayed in Chinese on the English interface as it is.
    // These fragments are not intended for translation, but rather to be rewritten into a complete piece of text with placeholders.
    if (ts.isTemplateExpression(node)) {
      require_(node.head.text, node);
      for (const span of node.templateSpans) require_(span.literal.text, node);
    }
    if (ts.isCallExpression(node) && IMPERATIVE_TEXT_APIS.test(node.expression.getText())) {
      for (const argument of node.arguments) {
        if (
          (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument)) &&
          /\p{Script=Han}/u.test(argument.text)
        ) {
          unwrappedImperative.push(`${file} → ${node.expression.getText()}('${argument.text}')`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

if (unwrappedImperative.length > 0) {
  throw new Error(
    `命令式 API 收到未经 translate() 包裹的中文字面量 ${unwrappedImperative.length} 处：\n${unwrappedImperative.map((value) => `- ${value}`).join('\n')}`,
  );
}

let translations = JSON.parse(readFileSync('src/ui/generated-localizations.json', 'utf8'));
const curated = JSON.parse(readFileSync('src/ui/curated-localizations.json', 'utf8'));
const missing = [...required].filter((source) => {
  const row = curated[source] ?? translations[source];
  return (
    typeof row?.en !== 'string' ||
    !row.en.trim() ||
    typeof row?.zhHant !== 'string' ||
    !row.zhHant.trim() ||
    (source.startsWith('mobile.') && (typeof row?.zhCN !== 'string' || !row.zhCN.trim()))
  );
});
if (missing.length > 0) {
  throw new Error(
    `三语本地化缺失 ${missing.length} 条：\n${missing.map((value) => `- ${requiredAt.get(value)}  ${JSON.stringify(value)}`).join('\n')}`,
  );
}

const stale = Object.keys(translations).filter((source) => !required.has(source));
if (stale.length > 0) {
  if (!process.argv.includes('--prune')) {
    throw new Error(
      `三语本地化残留 ${stale.length} 条已删除源码文案：\n${stale.map((value) => `- ${value}`).join('\n')}`,
    );
  }
  const pruned = Object.fromEntries(
    Object.entries(translations).filter(([source]) => required.has(source)),
  );
  writeFileSync('src/ui/generated-localizations.json', `${JSON.stringify(pruned, null, 2)}\n`);
  translations = pruned;
  process.stdout.write(`已清理 ${stale.length} 条不再使用的三语文案。\n`);
}

// Character purity, consistent placeholders, English containing Chinese characters, empty text: The criterion is unique for the entire product, see scripts/localization/chinese-script.mjs.
// The table of contents is based on the simplified source text, so the column for zh-CN is simply the key itself. Placed after cleaning up any remaining remnants:
// Items that are no longer in the source code should not be used to determine the access control status.
const live = Object.fromEntries(
  Object.entries(translations).filter(([source]) => required.has(source)),
);
const problems = auditCatalogs({
  'en-US': Object.fromEntries(Object.entries(live).map(([source, row]) => [source, row.en])),
  'zh-CN': Object.fromEntries(Object.keys(live).map((source) => [source, source])),
  'zh-TW': Object.fromEntries(Object.entries(live).map(([source, row]) => [source, row.zhHant])),
});
if (problems.length > 0) {
  throw new Error(
    `三语本地化对账失败 ${problems.length} 条：\n${problems.map((value) => `- ${value}`).join('\n')}`,
  );
}

for (const locale of ['en', 'zh-Hans', 'zh-Hant']) {
  const content = readFileSync(`ios/PressayKeyboard/${locale}.lproj/Localizable.strings`, 'utf8');
  const keys = new Set([...content.matchAll(/^"([^"]+)"\s*=/gmu)].map((match) => match[1]));
  if (locale === 'en') globalThis.keyboardKeys = keys;
  else {
    const missingKeys = [...globalThis.keyboardKeys].filter((key) => !keys.has(key));
    if (missingKeys.length > 0)
      throw new Error(`${locale} 键盘文案缺失：${missingKeys.join(', ')}`);
  }
}

function xmlStringKeys(file) {
  return new Set(
    [...readFileSync(file, 'utf8').matchAll(/<string\s+name="([^"]+)"/gu)].map((match) => match[1]),
  );
}
const androidLocales = ['values', 'values-zh-rCN', 'values-zh-rTW'];
let androidKeys;
for (const locale of androidLocales) {
  const keys = xmlStringKeys(`android/app/src/main/res/${locale}/strings.xml`);
  if (!androidKeys) androidKeys = keys;
  else {
    const missingKeys = [...androidKeys].filter((key) => !keys.has(key));
    const extraKeys = [...keys].filter((key) => !androidKeys.has(key));
    if (missingKeys.length || extraKeys.length) {
      throw new Error(
        `${locale} Android 文案 key 不一致：缺失 ${missingKeys.join(', ')}；多出 ${extraKeys.join(', ')}`,
      );
    }
  }
}

const infoKeys = ['NSMicrophoneUsageDescription'];
for (const locale of ['en', 'zh-Hans', 'zh-Hant']) {
  const content = readFileSync(`ios/PressayMobile/${locale}.lproj/InfoPlist.strings`, 'utf8');
  const missingKeys = infoKeys.filter((key) => !content.includes(`"${key}"`));
  if (missingKeys.length)
    throw new Error(`${locale} Info.plist 文案缺失：${missingKeys.join(', ')}`);
}

// The regular verify ensures that the candidate is complete and safe for runtime rollback; formal release requires that all active content has been made available on the screen.
// Both access control systems use the same criterion, so it cannot allow the situation where "local check is green, but the issuance script is not blocked" to become a third state.
const quality = inspectLocalizationQuality(required, translations, curated);
if (quality.problems.length > 0) {
  throw new Error(
    `本地化质量目录无效：\n${quality.problems.map((value) => `- ${value}`).join('\n')}`,
  );
}
const shippableProblems = auditCatalogs({
  'en-US': Object.fromEntries(
    Object.entries(quality.shippable).map(([source, row]) => [source, row.en]),
  ),
  'zh-CN': Object.fromEntries(
    Object.entries(quality.shippable).map(([source, row]) => [source, row.zhCN ?? source]),
  ),
  'zh-TW': Object.fromEntries(
    Object.entries(quality.shippable).map(([source, row]) => [source, row.zhHant]),
  ),
});
if (shippableProblems.length > 0) {
  throw new Error(
    `可上屏目录三语对账失败 ${shippableProblems.length} 条：\n${shippableProblems.map((value) => `- ${value}`).join('\n')}`,
  );
}

if (process.argv.includes('--release')) assertLocalizationReleaseReady(quality);

const curatedCount = Object.keys(curated).length;
const reviewedCandidateCount = Object.entries(translations).filter(
  ([source, row]) => row.reviewed === true && !curated[source],
).length;
process.stdout.write(
  `已验证 ${required.size} 条 React Native 文案、iOS 键盘/权限与 Android IME 三语资源。\n`,
);
process.stdout.write(
  `运行时可上屏 ${Object.keys(quality.shippable).length} 条（策划源 ${curatedCount}，逐条复核候选 ${reviewedCandidateCount}）；` +
    `其余 ${quality.pending.length} 条机器候选按缺失安全回退，正式发行门禁会阻断。\n`,
);
