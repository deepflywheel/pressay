import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import ts from 'typescript';

import { PRESSAY_IMPL_ROOT } from '../../../packages/contracts/testing/client-projection.js';

/**
 * The delivery event is a fact unique to the client.
 * Both desktop and mobile versions can downgrade to the clipboard or history; only the actual destinations that occurred can be reported on each platform.
 * This assertion states that the delivery event name referenced by each end exactly matches the set it can generate.
 */
const INSERTED = 'run_editable_inserted';
const EDITABLE_CLIPBOARD = 'run_editable_clipboard';
const EDITABLE_HISTORY = 'run_editable_history';
const EDITABLE_FAILED = 'run_editable_failed';
const NON_EDITABLE_CLIPBOARD = 'run_non_editable_clipboard';
const NON_EDITABLE_HISTORY = 'run_non_editable_history';
const NON_EDITABLE_FAILED = 'run_non_editable_failed';

interface RealtimeClient {
  /** Reporter's name, used to locate the failure information. */
  readonly client: string;
  /** Scanning root relative to `code`. */
  readonly sourceRoot: string;
  readonly extensions: readonly string[];
  readonly evidence: 'ts-symbol' | 'android-call' | 'ios-call';
  /** The actual result produced on this side is word-for-word equivalent to the set of event names that should appear in the source code. */
  readonly produces: readonly string[];
  /** Why these ones? Write them down. When changing this line, you must first answer this question. */
  readonly because: string;
}

const REALTIME_CLIENTS: readonly RealtimeClient[] = [
  {
    client: '桌面端主进程',
    sourceRoot: 'apps/desktop/src',
    extensions: ['.ts', '.tsx'],
    evidence: 'ts-symbol',
    produces: [
      INSERTED,
      EDITABLE_CLIPBOARD,
      EDITABLE_HISTORY,
      EDITABLE_FAILED,
      NON_EDITABLE_CLIPBOARD,
      NON_EDITABLE_HISTORY,
      NON_EDITABLE_FAILED,
    ],
    because: '自己完成注入：编辑区写入、降级剪贴板、非编辑区正常剪贴板及两类失败都由它判定',
  },
  {
    client: 'RN 主 App',
    sourceRoot: 'apps/mobile/src',
    extensions: ['.ts', '.tsx'],
    evidence: 'ts-symbol',
    produces: [],
    because: '宿主 commit 由键盘完成，主 App 的交付前失败另记 run_failed',
  },
  {
    client: 'Android 输入法',
    sourceRoot: 'apps/mobile/android',
    extensions: ['.kt', '.java'],
    evidence: 'android-call',
    produces: [INSERTED, EDITABLE_CLIPBOARD, EDITABLE_HISTORY, EDITABLE_FAILED],
    because:
      '直写自己 commit；写不进去或改写时选区已变，尝试复制正文并落键盘历史，按实际结果给一读回执',
  },
  {
    client: 'iOS 键盘扩展',
    sourceRoot: 'apps/mobile/ios',
    extensions: ['.swift', '.m'],
    evidence: 'ios-call',
    produces: [INSERTED, EDITABLE_CLIPBOARD, EDITABLE_HISTORY, EDITABLE_FAILED],
    because:
      '直写 insertText；键盘不在场或改写时选区已变，尝试复制正文并落键盘历史，按实际结果给一读回执',
  },
];

const ALL_OUTCOMES = [
  INSERTED,
  EDITABLE_CLIPBOARD,
  EDITABLE_HISTORY,
  EDITABLE_FAILED,
  NON_EDITABLE_CLIPBOARD,
  NON_EDITABLE_HISTORY,
  NON_EDITABLE_FAILED,
] as const;
const SKIPPED_DIRS = new Set([
  'node_modules',
  'build',
  '.gradle',
  '.cxx',
  'Pods',
  'DerivedData',
  '.idea',
]);
const TEST_FILE = /(?:\.test\.[a-z]+|Test\.kt|Tests?\.swift)$/u;

function listFiles(root: string, extensions: readonly string[]): string[] {
  const files: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory).sort()) {
      const absolute = join(directory, entry);
      if (statSync(absolute).isDirectory()) {
        if (SKIPPED_DIRS.has(entry) || entry.startsWith('dist')) continue;
        walk(absolute);
        continue;
      }
      if (!extensions.some((extension) => entry.endsWith(extension))) continue;
      // The occurrence of an event name in the test case file indicates that someone is asserting it, not that the product code will execute it.
      if (TEST_FILE.test(entry)) continue;
      files.push(absolute);
    }
  };
  walk(root);
  return files;
}

function tsEmittedOutcomes(files: readonly string[]): Set<string> {
  const referenced = new Set<string>();
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const identifierCounts = new Map<string, number>();
    const declarations: ts.Node[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node))
        identifierCounts.set(node.text, (identifierCounts.get(node.text) ?? 0) + 1);
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        /^EDITABLE_DELIVERY_EVENT$/u.test(node.name.text)
      )
        declarations.push(node);
      if (ts.isFunctionDeclaration(node) && node.name?.text === 'deliveryTerminalName')
        declarations.push(node);
      ts.forEachChild(node, visit);
    };
    visit(tree);
    for (const declaration of declarations) {
      const name = ts.isFunctionDeclaration(declaration)
        ? declaration.name?.text
        : (declaration as ts.VariableDeclaration).name.getText(tree);
      if (!name || (identifierCounts.get(name) ?? 0) < 2) continue;
      const collect = (node: ts.Node): void => {
        if (ts.isStringLiteral(node) && (ALL_OUTCOMES as readonly string[]).includes(node.text)) {
          referenced.add(node.text);
        }
        ts.forEachChild(node, collect);
      };
      if (ts.isFunctionDeclaration(declaration)) {
        if (declaration.body) collect(declaration.body);
      } else if ((declaration as ts.VariableDeclaration).initializer) {
        collect((declaration as ts.VariableDeclaration).initializer!);
      }
    }
  }
  return referenced;
}

/** Read paired brackets; separators in the string are not counted. */
function balancedEnd(source: string, start: number): number {
  const closers: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
  const stack = [closers[source[start]!]!];
  let quote = '';
  for (let index = start + 1; index < source.length; index += 1) {
    const character = source[index]!;
    if (quote) {
      if (character === '\\') index += 1;
      else if (character === quote) quote = '';
    } else if (character === '"' || character === "'") quote = character;
    else if (closers[character]) stack.push(closers[character]!);
    else if (character === stack.at(-1)) {
      stack.pop();
      if (!stack.length) return index;
    }
  }
  throw new Error('原生事件表达式括号未闭合');
}

/** Function that tracks local variables and returns events based on real-time reported parameters, without collecting unreferenced strings. */
function nativeCallOutcomes(source: string, evidence: 'android-call' | 'ios-call'): Set<string> {
  const outcomes = new Set<string>();
  const visited = new Set<string>();
  const resolve = (expression: string): void => {
    for (const match of expression.matchAll(
      /["'](run_(?:editable|non_editable)_(?:inserted|clipboard|history|failed))["']/gu,
    )) {
      outcomes.add(match[1]!);
    }
    const withoutStrings = expression.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gu, '');
    for (const name of withoutStrings.match(/\b[A-Za-z_][A-Za-z_0-9]*\b/gu) ?? []) {
      if (visited.has(name)) continue;
      visited.add(name);
      for (const declaration of source.matchAll(
        new RegExp(`\\b(?:val|var|let)\\s+${name}\\s*=([^\\n]+)`, 'gu'),
      )) {
        resolve(declaration[1]!);
      }
      for (const declaration of source.matchAll(new RegExp(`\\bfun\\s+${name}\\s*\\(`, 'gu'))) {
        const parameters = source.indexOf('(', declaration.index);
        const body = source.indexOf('{', balancedEnd(source, parameters));
        if (body >= 0) resolve(source.slice(body + 1, balancedEnd(source, body)));
      }
    }
  };
  for (const call of source.matchAll(/\breportRunTerminal\s*\(/gu)) {
    const open = source.indexOf('(', call.index);
    const argumentsText = source.slice(open + 1, balancedEnd(source, open));
    let end = 0;
    while (end < argumentsText.length && argumentsText[end] !== ',') {
      if ('({['.includes(argumentsText[end]!)) end = balancedEnd(argumentsText, end);
      end += 1;
    }
    const firstArgument = argumentsText.slice(0, end);
    resolve(evidence === 'ios-call' ? firstArgument.replace(/^\s*name\s*:/u, '') : firstArgument);
  }
  return outcomes;
}

function nativeEmittedOutcomes(
  files: readonly string[],
  evidence: 'android-call' | 'ios-call',
): Set<string> {
  const referenced = new Set<string>();
  for (const file of files) {
    const source = readFileSync(file, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/\/\/.*$/gmu, '');
    for (const outcome of nativeCallOutcomes(source, evidence)) referenced.add(outcome);
  }
  return referenced;
}

function referencedOutcomes(client: RealtimeClient, files: readonly string[]): Set<string> {
  return client.evidence === 'ts-symbol'
    ? tsEmittedOutcomes(files)
    : nativeEmittedOutcomes(files, client.evidence);
}

describe('原生交付事件扫描', () => {
  it('识别 Swift 条件参数，忽略未上报的事件常量', () => {
    expect(
      [
        ...nativeCallOutcomes(
          `
      let unused = "run_non_editable_failed"
      reportRunTerminal(name: copied ? "run_editable_clipboard" : saved ? "run_editable_history" : "run_editable_failed", reason: nil)
    `,
          'ios-call',
        ),
      ].sort(),
    ).toEqual([EDITABLE_CLIPBOARD, EDITABLE_HISTORY, EDITABLE_FAILED].sort());
  });

  it('追踪 Kotlin 调用参数的变量及函数返回值，忽略无调用函数', () => {
    expect(
      [
        ...nativeCallOutcomes(
          `
      fun unused(): String { return "run_non_editable_failed" }
      fun landInHistory(id: String): String {
        return when { copied -> "run_editable_clipboard"; saved -> "run_editable_history"; else -> "run_editable_failed" }
      }
      val event = if (id != null) landInHistory(id) else "run_editable_failed"
      reportRunTerminal(event, reason = null)
    `,
          'android-call',
        ),
      ].sort(),
    ).toEqual([EDITABLE_CLIPBOARD, EDITABLE_HISTORY, EDITABLE_FAILED].sort());
  });
});

describe('交付结果事件上报义务', () => {
  it.each(REALTIME_CLIENTS)(
    '[events.realtime-clients-report-delivery] $client 恰好引用它实际会产生的交付结果事件名',
    (definition) => {
      const { client, sourceRoot, extensions, produces, because } = definition;
      const root = join(PRESSAY_IMPL_ROOT, sourceRoot);
      const files = listFiles(root, extensions);

      expect(
        files.length,
        `${sourceRoot} 下没有可扫描的 ${extensions.join('/')} 源码`,
      ).toBeGreaterThan(0);

      const referenced = [...referencedOutcomes(definition, files)];
      const expected = [...produces];
      const missing = expected.filter((name) => !referenced.includes(name));
      const extra = referenced.filter((name) => !expected.includes(name));
      const report = [
        missing.length > 0 ? `${client}（${sourceRoot}）能产生却没上报：${missing.join('、')}` : '',
        extra.length > 0
          ? `${client}（${sourceRoot}）引用了它产生不了的 ${extra.join('、')}：` +
            '要么真的走通那条路径，要么删掉——留着就是没人看守的死代码，还会让本用例误以为它有在上报'
          : '',
        `本端的能力边界：${because}`,
      ]
        .filter(Boolean)
        .join('\n');

      expect(referenced.sort(), report).toEqual(expected.sort());
    },
  );

  it('每个交付结果都至少有一个上报方，枚举里没有全端都产生不了的成员', () => {
    const orphans = ALL_OUTCOMES.filter(
      (name) => !REALTIME_CLIENTS.some((entry) => entry.produces.includes(name)),
    );

    expect(orphans, `没有任何客户端会产生：${orphans.join('、')}`).toEqual([]);
  });
});
