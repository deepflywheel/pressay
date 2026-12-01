import ts from 'typescript';

const NON_QUALIFYING_MODIFIERS = new Set(['skip', 'todo', 'skipIf', 'runIf']);

interface TestFactory {
  readonly root: 'it' | 'test';
  readonly modifiers: readonly string[];
}

function testFactoryOf(expression: ts.Expression): TestFactory | null {
  if (ts.isIdentifier(expression)) {
    return expression.text === 'it' || expression.text === 'test'
      ? { root: expression.text, modifiers: [] }
      : null;
  }
  if (ts.isPropertyAccessExpression(expression)) {
    const parent = testFactoryOf(expression.expression);
    return parent
      ? { root: parent.root, modifiers: [...parent.modifiers, expression.name.text] }
      : null;
  }
  if (ts.isElementAccessExpression(expression)) {
    const parent = testFactoryOf(expression.expression);
    const modifier = expression.argumentExpression;
    return parent && modifier && ts.isStringLiteral(modifier)
      ? { root: parent.root, modifiers: [...parent.modifiers, modifier.text] }
      : null;
  }
  if (ts.isCallExpression(expression)) return testFactoryOf(expression.expression);
  if (ts.isTaggedTemplateExpression(expression)) return testFactoryOf(expression.tag);
  return null;
}

function staticTitleOf(node: ts.Expression): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text;
  return null;
}

function isNestedFactoryBuilder(call: ts.CallExpression): boolean {
  return (
    (ts.isCallExpression(call.parent) && call.parent.expression === call) ||
    (ts.isPropertyAccessExpression(call.parent) && call.parent.expression === call) ||
    (ts.isElementAccessExpression(call.parent) && call.parent.expression === call)
  );
}

/**
 * Collect titles from executable Vitest test declarations only.
 *
 * Comments and ordinary strings never enter the AST call path. Disabled or conditional factories never
 * establish stable qualification through chained/table-driven forms; the outer invocation of unconditional
 * `each`/`for` remains the runnable declaration.
 */
export function collectRunnableTestTitles(source: string, fileName = 'fixture.test.ts'): string[] {
  const tree = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const titles: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && !isNestedFactoryBuilder(node)) {
      const factory = testFactoryOf(node.expression);
      const title = node.arguments[0] ? staticTitleOf(node.arguments[0]) : null;
      if (
        factory &&
        title !== null &&
        node.arguments.length >= 2 &&
        !factory.modifiers.some((modifier) => NON_QUALIFYING_MODIFIERS.has(modifier))
      ) {
        titles.push(title);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return titles;
}

export function containsRunnableTestSource(source: string, fileName?: string): boolean {
  return collectRunnableTestTitles(source, fileName).length > 0;
}
