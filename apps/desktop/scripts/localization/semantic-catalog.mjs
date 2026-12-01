import { readFileSync } from 'node:fs';

import ts from 'typescript';

/**
 * Read the zh-CN semantic copy table from `src/shared/i18n.ts`.
 *
 * Both the generator and the verifier need to know "which original texts already have semantic keys", otherwise the same sentence will be
 * Keep another translation in the migration table—they really branched off: "Open Edit Area" in the migration table
 * "Open composer", in `capsule.open_workspace` is "Open workspace".
 *
 * Here, the value is retrieved using AST instead of import: the script is in .mjs format, and it runs within node without TS.
 * Failing to obtain any result will lead to a direct failure—returning an empty set in silence would make the above reconciliation pass forever.
 */
export function zhCNSemanticCopy(file) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const values = new Set();
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'zhCN' &&
      node.initializer &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      for (const property of node.initializer.properties) {
        if (ts.isPropertyAssignment(property) && ts.isStringLiteral(property.initializer)) {
          values.add(property.initializer.text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  if (values.size === 0) throw new Error(`${file} 里没解析到 zhCN 文案表`);
  return values;
}
