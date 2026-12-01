import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

import { buildLocalizationMessages } from './localization-prompt.mjs';
import { planTranslationWork } from './localization-merge.mjs';
import { LEGACY_MIGRATION_BASELINE_COUNT } from './localization-quality.mjs';

/**
 * Incremental Generation: The existing translations will remain unchanged, only the source texts not yet translated in the catalog will be translated.
 *
 * Originally, every rerun would cover the entire document. Therefore, any manual corrections (standardization of terminology, tone) would be applied in the next run.
 * When adding a new copy, it is silently erased. Those who make the changes won't be aware of it, and no tests will turn red.
 * Currently, only missing items are filled in by default; items that have not been retranslated and reviewed are marked with `--refresh`, while those marked with `"reviewed": true` have not yet been retranslated.
 * The entry doesn't even touch `--refresh` – the reviewed translation can only be revised by someone else.
 */
const REFRESH_UNREVIEWED = process.argv.includes('--refresh');

const files = execFileSync('rg', ['--files', 'src'], { encoding: 'utf8' })
  .trim()
  .split('\n')
  .filter(
    (file) =>
      /\.(ts|tsx)$/u.test(file) &&
      !file.endsWith('.test.ts') &&
      !file.endsWith('.test.tsx') &&
      !/\.localized\.tsx?$/u.test(file) &&
      !file.endsWith('generated-localizations.json'),
  );
const sources = new Set();
for (const file of files) {
  const sourceFile = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const visit = (node) => {
    if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      /\p{Script=Han}/u.test(node.text)
    ) {
      sources.add(node.text);
    }
    if (ts.isJsxText(node)) {
      const value = node.text.trim();
      if (/\p{Script=Han}/u.test(value)) sources.add(value);
    }
    // The fragments of the template string are deliberately left uncollected: these fragments essentially acknowledge the path of "runtime assembly of user-visible text".
    // `locales:check` will report fragments as missing translations and force the calling location to use placeholder text.
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

const apiKey = process.env.ALIYUN_BAILIAN_API_KEY;
const baseUrl = process.env.QWEN_API_BASE_URL;
const model = process.env.QWEN_MODEL;

const output = path.resolve('src/ui/generated-localizations.json');
const existing = existsSync(output) ? JSON.parse(readFileSync(output, 'utf8')) : {};
const allSources = [...sources].sort((left, right) => left.localeCompare(right, 'zh-CN'));
if (Object.keys(existing).length > LEGACY_MIGRATION_BASELINE_COUNT) {
  throw new Error(
    `简中 key 迁移表超过 ${LEGACY_MIGRATION_BASELINE_COUNT} 条基线，请先改用 mobile.* 语义 key`,
  );
}
const newLegacySources = allSources.filter((source) => !existing[source]);
if (newLegacySources.length > 0) {
  throw new Error(
    `迁移表只减不增；新增用户文案必须使用 mobile.* 语义 key 与策划三语条目：\n` +
      newLegacySources.map((source) => `- ${JSON.stringify(source)}`).join('\n'),
  );
}

const { keep: translations, pending } = planTranslationWork(allSources, existing, {
  refreshUnreviewed: REFRESH_UNREVIEWED,
});
process.stdout.write(
  `目录 ${allSources.length} 条，保留已有 ${allSources.length - pending.length} 条，待翻译 ${pending.length} 条。\n`,
);
// No entries to translate required: The normal operation method without missing items should not be hindered by "configuration deficiency".
if (pending.length > 0 && (!apiKey || !baseUrl || !model)) throw new Error('缺少百炼翻译配置');

for (let offset = 0; offset < pending.length; offset += 40) {
  const batch = pending.slice(offset, offset + 40);
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      temperature: 0,
      messages: buildLocalizationMessages(batch),
    }),
  });
  if (!response.ok)
    throw new Error(`翻译请求失败（${response.status}）：${(await response.text()).slice(0, 300)}`);
  const payload = await response.json();
  let content = payload.choices?.[0]?.message?.content?.trim() ?? '';
  content = content.replace(/^```(?:json)?\s*/u, '').replace(/\s*```$/u, '');
  const rows = JSON.parse(content);
  if (
    !Array.isArray(rows.en) ||
    !Array.isArray(rows.zhHant) ||
    rows.en.length !== batch.length ||
    rows.zhHant.length !== batch.length
  ) {
    throw new Error(`第 ${offset / 40 + 1} 批返回数量不匹配`);
  }
  for (const [index, source] of batch.entries()) {
    const en = rows.en[index];
    const zhHant = rows.zhHant[index];
    if (typeof en !== 'string' || !en.trim() || typeof zhHant !== 'string' || !zhHant.trim()) {
      throw new Error(`翻译缺失：${source}`);
    }
    // New translations will not include the word "reviewed": `locales:check` will count them as "unreviewed".
    translations[source] = { en: en.trim(), zhHant: zhHant.trim() };
  }
  process.stdout.write(
    `已生成 ${Math.min(offset + batch.length, pending.length)}/${pending.length}\n`,
  );
}

// The key order is based on the original text's arrangement. Only those lines that still appear in the source code will be kept. When deleting a piece of text, only that line will be removed from the diff output.
const ordered = Object.fromEntries(
  allSources
    .filter((source) => translations[source])
    .map((source) => [source, translations[source]]),
);
writeFileSync(output, `${JSON.stringify(ordered, null, 2)}\n`);
process.stdout.write(`已写入 ${output}\n`);
