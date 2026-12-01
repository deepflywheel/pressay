import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';

import { hasHan } from '../../../scripts/localization/chinese-script.mjs';

/**
 * Localized integrity verification for Admin.
 *
 * The bilingual reconciliation of the table of contents itself (key sets, interpolation parameters, font purity) is done in `src/i18n.test.ts` —
 * There, `ADMIN_CATALOGS` can be imported directly, without the need for another parsing of the TS.
 * This script only handles the part that cannot be achieved through unit testing: **scanning the raw text in the source code that bypasses the copywriting table**.
 * Admin once posted the server-side diagnosis into DOM and made the "individual coverage" written in api.ts.
 * Both instances avoided the check for "complete bilingual directory key"—because they didn't even appear in the directory.
 */
const root = path.resolve('src');
const CATALOG_FILE = path.join(root, 'i18n.tsx');

function sourceFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(target);
    if (!/\.(ts|tsx)$/u.test(entry.name)) return [];
    if (/\.test\./u.test(entry.name)) return [];
    if (target === CATALOG_FILE) return [];
    return [target];
  });
}

/**
 * The log and diagnostic messages do not appear on the screen, which is allowed; the following list shows the allowed call prefixes.
 *
 * `devWarn`/`devError` is the development channel for `src/devlog.ts`
 * "The development channel not connected to the runtime" is the only entry for writing diagnostic strings in Admin now.
 * The bare `console.*` is still allowed, as `devlog.ts` will use it for its implementation.
 */
const DIAGNOSTIC_CALLS = /^(?:console\.(?:log|info|warn|error|debug)|devWarn|devError)$/u;

const offenders = [];
for (const file of sourceFiles(root)) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const insideDiagnostic = (node) => {
    for (let current = node.parent; current; current = current.parent) {
      if (ts.isCallExpression(current) && DIAGNOSTIC_CALLS.test(current.expression.getText()))
        return true;
    }
    return false;
  };
  const visit = (node) => {
    const text =
      ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
        ? node.text
        : ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)
          ? node.text
          : ts.isJsxText(node)
            ? node.text.trim()
            : '';
    if (hasHan(text) && !insideDiagnostic(node)) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      offenders.push(`${file}:${line + 1} ${JSON.stringify(text.slice(0, 60))}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

if (offenders.length > 0) {
  throw new Error(
    `Admin 源码里有绕过双语文案表的中文字面量 ${offenders.length} 处（只进 console 的诊断串除外）：\n` +
      offenders.map((value) => `- ${value}`).join('\n'),
  );
}

process.stdout.write('已验证 Admin 源码无绕过双语文案表的裸文案。\n');
