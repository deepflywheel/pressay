import { readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

import { DISPLAY_LOCALE_SCHEMA } from '@pressay/contracts';
import {
  FORBIDDEN_DIRECT_EGRESS_MODULES,
  SERVER_BUILTIN_MODULE_ROLES,
  SERVER_EGRESS_DEPENDENCY_OWNERS,
  SERVER_PRODUCTION_DEPENDENCY_ROLES,
  USER_VISIBLE_OUTBOUND_CHANNELS,
  USER_VISIBLE_OUTBOUND_PRIMITIVE_MODULES,
} from '../../../src/platform/user-visible-outbound.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (relative: string) => readFileSync(path.join(root, relative), 'utf8');
const OUTBOUND_ADAPTER_MODULE = 'src/platform/user-visible-outbound.ts';

function sourceFiles(directory = 'src'): string[] {
  return readdirSync(path.join(root, directory), { withFileTypes: true }).flatMap((entry) => {
    const relative = path.posix.join(directory, entry.name);
    return entry.isDirectory() ? sourceFiles(relative) : relative.endsWith('.ts') ? [relative] : [];
  });
}

function parseSource(fileName: string, source: string): ts.SourceFile {
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

/**
 * Only nodes in the AST that actually handle module loading semantics are read. Aliases, method names called, and local variable names are not considered in the determination.
 * Static import, re-export, dynamic import, and CommonJS require are all visible.
 */
function referencedModules(source: ts.SourceFile): readonly string[] {
  const references: string[] = [];
  for (const statement of source.statements) {
    if (
      (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      references.push(statement.moduleSpecifier.text);
    }
  }

  const visit = (node: ts.Node): void => {
    const argument = ts.isCallExpression(node) ? node.arguments[0] : undefined;
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require') ||
        (ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === 'process' &&
          node.expression.name.text === 'getBuiltinModule')) &&
      node.arguments.length === 1 &&
      argument &&
      ts.isStringLiteral(argument)
    ) {
      references.push(argument.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return references;
}

function runtimeReferencedModules(source: ts.SourceFile): readonly string[] {
  const references: string[] = [];
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const clause = statement.importClause;
      if (!clause) references.push(statement.moduleSpecifier.text);
      else if (!clause.isTypeOnly) {
        const bindings = clause.namedBindings;
        if (
          clause.name ||
          !bindings ||
          ts.isNamespaceImport(bindings) ||
          bindings.elements.some((element) => !element.isTypeOnly)
        ) {
          references.push(statement.moduleSpecifier.text);
        }
      }
    }
    if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      if (
        !statement.exportClause ||
        ts.isNamespaceExport(statement.exportClause) ||
        statement.exportClause.elements.some((element) => !element.isTypeOnly)
      ) {
        references.push(statement.moduleSpecifier.text);
      }
    }
  }

  const visit = (node: ts.Node): void => {
    const argument = ts.isCallExpression(node) ? node.arguments[0] : undefined;
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require') ||
        (ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === 'process' &&
          node.expression.name.text === 'getBuiltinModule')) &&
      node.arguments.length === 1 &&
      argument &&
      ts.isStringLiteral(argument)
    ) {
      references.push(argument.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return references;
}

function isTypeOnlyPosition(node: ts.Node): boolean {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isImportDeclaration(current) || ts.isExportDeclaration(current)) return true;
    if (ts.isTypeNode(current)) return true;
    if (ts.isStatement(current)) return false;
  }
  return false;
}

function hasDirectGlobalEgressReference(source: ts.SourceFile): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (
      ts.isIdentifier(node) &&
      !isTypeOnlyPosition(node) &&
      !(ts.isPropertyAssignment(node.parent) && node.parent.name === node) &&
      ['fetch', 'globalThis', 'WebSocket', 'EventSource'].includes(node.text)
    ) {
      found = true;
    }
    if (!found) ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const BUILTIN_NAMES = new Set(builtinModules.map((module) => module.replace(/^node:/u, '')));

function canonicalBuiltin(specifier: string): string | null {
  const bare = specifier.replace(/^node:/u, '');
  return BUILTIN_NAMES.has(bare) ? `node:${bare}` : null;
}

function unclassifiedBuiltinModules(source: ts.SourceFile): readonly string[] {
  const classified = new Set<string>(Object.keys(SERVER_BUILTIN_MODULE_ROLES));
  return [
    ...new Set(
      referencedModules(source)
        .map(canonicalBuiltin)
        .filter(
          (specifier): specifier is string => specifier !== null && !classified.has(specifier),
        ),
    ),
  ].sort();
}

function unclassifiedProductionDependencies(
  dependencies: Readonly<Record<string, string>>,
): readonly string[] {
  const classified = new Set<string>(Object.keys(SERVER_PRODUCTION_DEPENDENCY_ROLES));
  return Object.keys(dependencies)
    .filter((dependency) => !classified.has(dependency))
    .sort();
}

function referencesDependency(specifier: string, dependency: string): boolean {
  return specifier === dependency || specifier.startsWith(`${dependency}/`);
}

function packageRoot(specifier: string): string {
  if (!specifier.startsWith('@')) return specifier.split('/')[0] ?? specifier;
  return specifier.split('/').slice(0, 2).join('/');
}

function resolvesToModule(from: string, specifier: string, target: string): boolean {
  if (!specifier.startsWith('.')) return false;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(from), specifier));
  return resolved.replace(/\.js$/u, '.ts') === target;
}

function importedName(specifier: ts.ImportSpecifier | ts.ExportSpecifier): string {
  return specifier.propertyName?.text ?? specifier.name.text;
}

function dynamicallyReferencesModule(
  fileName: string,
  source: ts.SourceFile,
  target: string,
): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    const argument = ts.isCallExpression(node) ? node.arguments[0] : undefined;
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
      node.arguments.length === 1 &&
      argument &&
      ts.isStringLiteral(argument) &&
      resolvesToModule(fileName, argument.text, target)
    ) {
      found = true;
    }
    if (!found) ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/**
 * Determine whether a module has the ability to send messages using a unique adapter. Named imports/re-exports are determined based on the original export names.
 * Therefore, `as transmit` cannot be avoided; namespace, default, side-effect, dynamic import, and require.
 * Considered as an achievement in all cases.
 */
function consumesOutboundAdapter(fileName: string, source: ts.SourceFile): boolean {
  for (const statement of source.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      resolvesToModule(fileName, statement.moduleSpecifier.text, OUTBOUND_ADAPTER_MODULE)
    ) {
      const clause = statement.importClause;
      if (!clause || clause.isTypeOnly) continue;
      if (clause.name || !clause.namedBindings || ts.isNamespaceImport(clause.namedBindings)) {
        return true;
      }
      if (
        clause.namedBindings.elements.some(
          (element) => !element.isTypeOnly && importedName(element) === 'sendUserVisibleMail',
        )
      ) {
        return true;
      }
    }
    if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      resolvesToModule(fileName, statement.moduleSpecifier.text, OUTBOUND_ADAPTER_MODULE)
    ) {
      if (!statement.exportClause || ts.isNamespaceExport(statement.exportClause)) return true;
      if (
        statement.exportClause.elements.some(
          (element) => !element.isTypeOnly && importedName(element) === 'sendUserVisibleMail',
        )
      ) {
        return true;
      }
    }
  }

  return dynamicallyReferencesModule(fileName, source, OUTBOUND_ADAPTER_MODULE);
}

/*
 * This file was previously named localization-contract.test.ts, and the filename does not indicate what it contains.
 * Row 264 of auxiliary components is all Egress AST mechanism, with the main focus being "who can import external primitives".
 * Regarding whether the "adapter registry" is exhausted. The next person who makes changes to the external channel won't think to look for a criterion there.
 */
describe('用户可见外发的所有权与穷尽性', () => {
  it('验证码挑战携带界面语言直至首次创建用户', () => {
    const auth = read('src/modules/auth/service.ts');

    expect(auth).toContain('locale: challenge.locale');
    expect(auth).toContain('locale: issuance.locale');
    // The email language determines the email itself; the account interface language is not determined by it (locale null means it was never explicitly selected).
    expect(auth).toContain('findOrCreateByEmail(email, client)');
    expect(auth).not.toContain('findOrCreateByEmail(email, locale');
  });

  it('所有服务错误（包括 5xx）都有稳定错误码，status 只由错误码表推导', () => {
    const result = read('src/platform/http/service-result.ts');

    expect(result).toContain("failure('internal_error'");
    expect(result).toContain('API_ERROR_STATUS[code]');
    expect(result).not.toContain('body: { message }');
    expect(result).not.toContain('code?: ApiErrorCode');
    // The message is a diagnostic text, so it cannot be localized in its own right:
    // Once the selection of words is based on the locale here, the client will directly display the strings from the server.
    expect(result).not.toContain('DisplayLocale');
    expect(result).not.toContain('locale');
  });

  it('外部投递 primitive 只能由唯一 adapter 导入或转发', () => {
    const primitives = new Set<string>(USER_VISIBLE_OUTBOUND_PRIMITIVE_MODULES);
    const owners = sourceFiles().filter((relative) => {
      const source = parseSource(relative, read(relative));
      return referencedModules(source).some((specifier) =>
        [...primitives].some((primitive) => referencesDependency(specifier, primitive)),
      );
    });

    expect(owners).toEqual([OUTBOUND_ADAPTER_MODULE]);
  });

  it('每个 production dependency 必须先分类，新增网络 SDK 不能静默取得外发能力', () => {
    const serverPackage = JSON.parse(read('package.json')) as {
      dependencies: Record<string, string>;
    };

    expect(unclassifiedProductionDependencies(serverPackage.dependencies)).toEqual([]);
    expect(Object.keys(SERVER_PRODUCTION_DEPENDENCY_ROLES).sort()).toEqual(
      Object.keys(serverPackage.dependencies).sort(),
    );

    // Red-light counterexample: Even if the implementation does not include method names such as send/deliver, the new production SDK will still fail due to unclassified issues.
    expect(
      unclassifiedProductionDependencies({
        ...serverPackage.dependencies,
        nodemailer: '^7.0.0',
      }),
    ).toEqual(['nodemailer']);

    const undeclaredSourcePackages = new Set<string>();
    for (const relative of sourceFiles()) {
      for (const specifier of referencedModules(parseSource(relative, read(relative)))) {
        if (specifier.startsWith('.') || canonicalBuiltin(specifier)) continue;
        const dependency = packageRoot(specifier);
        if (!(dependency in SERVER_PRODUCTION_DEPENDENCY_ROLES)) {
          undeclaredSourcePackages.add(dependency);
        }
      }
    }

    expect([...undeclaredSourcePackages].sort()).toEqual([]);

    const actualBuiltins = new Set<string>();
    for (const relative of sourceFiles()) {
      for (const specifier of referencedModules(parseSource(relative, read(relative)))) {
        const builtin = canonicalBuiltin(specifier);
        if (builtin) actualBuiltins.add(builtin);
      }
    }

    expect([...actualBuiltins].sort()).toEqual(Object.keys(SERVER_BUILTIN_MODULE_ROLES).sort());
    expect(
      unclassifiedBuiltinModules(
        parseSource(
          'new-builtins.ts',
          "import { execFile } from 'node:child_process'; import { resolve } from 'node:dns/promises';",
        ),
      ),
    ).toEqual(['node:dns/promises']);
  });

  it('所有已分类 egress dependency 的实际引用模块与 owner registry 恰好相等', () => {
    const egressRoles = new Set([
      'database-egress',
      'egress-capable',
      'provider-egress',
      'user-visible-outbound',
    ]);
    const classifiedEgress = Object.entries(SERVER_PRODUCTION_DEPENDENCY_ROLES)
      .filter(([, role]) => egressRoles.has(role))
      .map(([dependency]) => dependency)
      .sort();

    expect(Object.keys(SERVER_EGRESS_DEPENDENCY_OWNERS).sort()).toEqual(classifiedEgress);

    for (const dependency of classifiedEgress) {
      const actualOwners = sourceFiles().filter((relative) =>
        runtimeReferencedModules(parseSource(relative, read(relative))).some((specifier) =>
          referencesDependency(specifier, dependency),
        ),
      );
      const expectedOwners =
        SERVER_EGRESS_DEPENDENCY_OWNERS[dependency as keyof typeof SERVER_EGRESS_DEPENDENCY_OWNERS];
      expect(actualOwners.sort(), dependency).toEqual([...expectedOwners].sort());
    }
  });

  it('业务源码不能用通用网络模块或 global fetch 绕过受控 egress owner', () => {
    const forbidden = new Set<string>(FORBIDDEN_DIRECT_EGRESS_MODULES);
    const offenders = sourceFiles().filter((relative) => {
      const source = parseSource(relative, read(relative));
      return (
        referencedModules(source).some(
          (specifier) =>
            forbidden.has(specifier) &&
            !(
              relative === OUTBOUND_ADAPTER_MODULE &&
              canonicalBuiltin(specifier) === 'node:child_process'
            ),
        ) || hasDirectGlobalEgressReference(source)
      );
    });

    expect(offenders).toEqual([]);

    const bypasses = [
      "import { request as transmit } from 'node:https'; transmit({});",
      "const transport = process.getBuiltinModule('node:http'); transport.request({});",
      'const transmit = globalThis.fetch; transmit("https://example.invalid");',
      "const root = globalThis; const key = 'fetch'; const transmit = root[key]; transmit('x');",
      "const transport = require('node:child_process'); transport.execFile('curl', []);",
      "import('node:dns/promises').then(({ resolve }) => resolve('sink.invalid'));",
    ];

    expect(referencedModules(parseSource('alias.ts', bypasses[0]!))).toContain('node:https');
    expect(referencedModules(parseSource('builtin.ts', bypasses[1]!))).toContain('node:http');
    expect(hasDirectGlobalEgressReference(parseSource('fetch.ts', bypasses[2]!))).toBe(true);
    expect(hasDirectGlobalEgressReference(parseSource('computed-fetch.ts', bypasses[3]!))).toBe(
      true,
    );
    expect(
      hasDirectGlobalEgressReference(
        parseSource('property.ts', 'const options = {fetch: injectedTransport};'),
      ),
    ).toBe(false);
    expect(
      hasDirectGlobalEgressReference(parseSource('shorthand.ts', 'const options = {fetch};')),
    ).toBe(true);
    expect(
      hasDirectGlobalEgressReference(
        parseSource('initializer.ts', 'const options = {transport: fetch};'),
      ),
    ).toBe(true);
    expect(
      hasDirectGlobalEgressReference(
        parseSource('computed.ts', 'const options = {[fetch]: injectedTransport};'),
      ),
    ).toBe(true);
    expect(referencedModules(parseSource('child.ts', bypasses[4]!))).toContain(
      'node:child_process',
    );
    expect(referencedModules(parseSource('dns.ts', bypasses[5]!))).toContain('node:dns/promises');
  });

  it('唯一 adapter 的实际生产者与显式 registry 恰好相等，且每个通道声明完整三语', () => {
    const producers = sourceFiles().filter((relative) =>
      consumesOutboundAdapter(relative, parseSource(relative, read(relative))),
    );

    expect(
      [...new Set(USER_VISIBLE_OUTBOUND_CHANNELS.map((channel) => channel.module))].sort(),
    ).toEqual(producers.sort());
    expect(new Set(USER_VISIBLE_OUTBOUND_CHANNELS.map((channel) => channel.id)).size).toBe(
      USER_VISIBLE_OUTBOUND_CHANNELS.length,
    );
    for (const channel of USER_VISIBLE_OUTBOUND_CHANNELS) {
      expect([...channel.locales].sort(), channel.id).toEqual(
        [...DISPLAY_LOCALE_SCHEMA.options].sort(),
      );
    }
  });

  it('结构扫描能抓住 primitive 别名、非典型方法名、re-export 与 dynamic import', () => {
    const fixtures = [
      "import { getMailSenderFromEnv as connect } from '@deepflywheel/mail'; connect().transmit({});",
      "export { getMailSenderFromEnv as transmit } from '@deepflywheel/mail';",
      "const transport = await import('@deepflywheel/mail'); transport.forward({});",
      "const transport = require('@deepflywheel/mail'); transport.emit({});",
    ];
    for (const [index, fixture] of fixtures.entries()) {
      expect(referencedModules(parseSource(`primitive-${index}.ts`, fixture))).toContain(
        '@deepflywheel/mail',
      );
    }
  });

  it('结构扫描能抓住 adapter 别名、namespace 与本地转发包装器', () => {
    const fixtures = [
      "import { sendUserVisibleMail as transmit } from '../../platform/user-visible-outbound.js'; transmit();",
      "import * as delivery from '../../platform/user-visible-outbound.js'; delivery.transmit();",
      "export { sendUserVisibleMail as transmit } from '../../platform/user-visible-outbound.js';",
      "void import('../../platform/user-visible-outbound.js');",
    ];
    for (const [index, fixture] of fixtures.entries()) {
      const fileName = `src/integrations/email/bypass-${index}.ts`;
      expect(consumesOutboundAdapter(fileName, parseSource(fileName, fixture))).toBe(true);
    }
  });

  it('注释、普通字符串与同名局部 transmit 不会制造外发能力误报', () => {
    const fixture = `
      // import { getMailSenderFromEnv } from '@deepflywheel/mail';
      const documentation = "@deepflywheel/mail";
      const local = { transmit() {}, sendUserVisibleMail() {} };
      local.transmit();
    `;
    const source = parseSource('src/local-only.ts', fixture);

    expect(referencedModules(source)).toEqual([]);
    expect(consumesOutboundAdapter('src/local-only.ts', source)).toBe(false);
  });

  it('服务端不产出任何带文案的下载物：没有附件、没有导出文件名', () => {
    // File names and attachments are the most easily overlooked user-facing copy texts—they don’t go through the interface copy table, so whoever writes them decides.
    const offenders = sourceFiles().filter((relative) =>
      /content-disposition|filename=|attachments\s*:/iu.test(read(relative)),
    );

    expect(offenders).toEqual([]);
  });
});
