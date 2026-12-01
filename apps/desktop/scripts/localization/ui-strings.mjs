import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';

/**
 * The unique criterion for "which Chinese strings will be displayed on the screen", shared by the verifier and generator.
 *
 * Two identical traversals were written on either side, but then both missed the same category of things:
 * The Chinese characters in the template string with `${}` cannot be received, so the number "484 verified" is displayed.
 * All hinted translations for omitted sentences are also considered verified; in the opposite direction, the Chinese in devlog and assertions are treated as interface text.
 * Forcing someone to write "Reject Illegal Settings": it will never appear on any interface.
 */

/** These call arguments never appear on the screen: they only appear in devlog, prodlog, or the console. */
const DIAGNOSTIC_CALLEES = new Set([
  'logger.log',
  'logger.event',
  'logger.child',
  'supportLog',
  'console.log',
  'console.info',
  'console.warn',
  'console.error',
  'console.debug',
]);

function calleeText(node) {
  const { expression } = node;
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) {
    const target = expression.expression;
    const owner = ts.isIdentifier(target)
      ? target.text
      : ts.isCallExpression(target) && ts.isIdentifier(target.expression)
        ? target.expression.text
        : '';
    return owner ? `${owner}.${expression.name.text}` : expression.name.text;
  }
  return '';
}

/**
 * Neither assertion nor diagnosis is displayed on the screen; the criterion is **where it has gone**, not what it looks like.
 *
 * `throw new Error(...)` In this set of code, it is all for developers to see: The reject in the IPC layer is only used for...
 * Devlog records show that the rendering layer never draws the reason. Any failures that are actually shown to users are handled through desktop-notifications.
 * Either `setStatusMessage`, or take the source string with the semantic key or `localizeLegacy`.
 */
function unreachableOnScreen(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isThrowStatement(current)) return true;
    if (
      ts.isNewExpression(current) &&
      ts.isIdentifier(current.expression) &&
      /Error$/u.test(current.expression.text)
    )
      return true;
    if (ts.isCallExpression(current) && DIAGNOSTIC_CALLEES.has(calleeText(current))) return true;
  }
  return false;
}

export function sourceFiles(root, exclude = []) {
  const excluded = new Set(exclude.map((target) => path.resolve(target)));
  const walk = (directory) =>
    readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) return walk(target);
      return /\.(ts|tsx)$/u.test(entry.name) &&
        !/\.test\./u.test(entry.name) &&
        !entry.name.includes('generated-localizations') &&
        !excluded.has(path.resolve(target))
        ? [target]
        : [];
    });
  return walk(root);
}

/**
 * Collect Chinese characters that appear on the screen in the source code tree.
 *
 * `literals` is a straightforward copy-paste of the source text (source → relative path).
 * `templates` are Chinese template strings with interpolation — they **cannot** be translated as whole sentences.
 * The word order of a correctly formed sentence in another language is completely different. Back-translation can only rely on regular expressions to deduce parameters.
 * If the reverse calculation fails, a half-baked statement will be used instead. Therefore, they are not "to be translated," but defects.
 */
export function collectUiChinese(root, exclude = []) {
  const literals = new Map();
  const templates = [];
  for (const file of sourceFiles(root, exclude)) {
    const relative = path.relative(root, file);
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      true,
      file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node) => {
      if (ts.isTemplateExpression(node) && !unreachableOnScreen(node)) {
        const parts = [node.head, ...node.templateSpans.map((span) => span.literal)];
        const chinese = parts
          .map((part) => part.text)
          .filter((text) => /\p{Script=Han}/u.test(text));
        if (chinese.length) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart());
          templates.push({ file: relative, line: line + 1, text: chinese.join('…').trim() });
        }
      }
      const value =
        ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
          ? node.text
          : ts.isJsxText(node)
            ? node.text.trim()
            : '';
      if (/\p{Script=Han}/u.test(value) && !unreachableOnScreen(node) && !literals.has(value)) {
        literals.set(value, relative);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { literals, templates };
}
