import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/**
 * Native declaration of the Windows execution environment (the verification rules).
 *
 * The sole source of truth is a local file; neither the repository, environment variables, nor command-line arguments can replace it.
 * Parsing must be fail-closed: A typo in the field name results in "default value applied silently", so unknown fields will directly cause an error.
 */
export const WINDOWS_HOST_DECLARATION_DIRECTORY = path.join(
  homedir(),
  '.config',
  'deepflywheel',
  'windows-host',
);
export const WINDOWS_HOST_DECLARATION_PATH = path.join(
  WINDOWS_HOST_DECLARATION_DIRECTORY,
  'config.json',
);

const SSH_FIELDS = new Set([
  'kind',
  'host',
  'user',
  'port',
  'identityFile',
  'knownHostsFile',
  'stagingRoot',
  'repoRoot',
]);
const PARALLELS_FIELDS = new Set(['kind', 'vm']);

/**
 * The remote default shell can be either cmd or PowerShell, and both have no unified way of escaping spaces and quotes.
 * Only shell-neutral paths are accepted, which are more reliable than any escape characters.
 */
export const SHELL_NEUTRAL_WINDOWS_PATH =
  /^[A-Za-z]:\\(?:(?!\.{1,2}\\)[A-Za-z0-9_.-]+\\)*(?!\.{1,2}$)[A-Za-z0-9_.-]+$/u;

export function declarationExample(kind) {
  if (kind === 'parallels') {
    return JSON.stringify({ kind: 'parallels', vm: 'Windows 11' }, null, 2);
  }
  return JSON.stringify(
    {
      kind: 'ssh',
      host: '192.0.2.10',
      user: 'developer',
      stagingRoot: 'D:\\dev\\pressay-gate',
    },
    null,
    2,
  );
}

export function missingDeclarationMessage(declarationPath = WINDOWS_HOST_DECLARATION_PATH) {
  return [
    `本机没有 Windows 执行环境：既没有声明文件 ${declarationPath}，也没有探测到唯一的 Parallels Windows 客机`,
    '远程 Windows 机器（OpenSSH）写：',
    declarationExample('ssh'),
    '本机 Parallels 客机写：',
    declarationExample('parallels'),
  ].join('\n');
}

function requireString(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Windows 执行环境声明的 ${field} 必须是非空字符串`);
  }
  return value.trim();
}

function requireShellNeutralPath(value, field) {
  const text = requireString(value, field);
  if (!SHELL_NEUTRAL_WINDOWS_PATH.test(text)) {
    throw new Error(
      `Windows 执行环境声明的 ${field} 必须是只含 ASCII 字母、数字、_、-、. 与反斜杠的 Windows 绝对路径：${text}`,
    );
  }
  return text;
}

function resolveDeclaredFile(value, field, directory, fallbackName) {
  if (value === undefined) return path.join(directory, fallbackName);
  const text = requireString(value, field);
  return path.isAbsolute(text) ? text : path.resolve(directory, text);
}

export function parseWindowsHostDeclaration(
  source,
  { directory = WINDOWS_HOST_DECLARATION_DIRECTORY } = {},
) {
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch (error) {
    throw new Error(`Windows 执行环境声明不是有效 JSON：${error.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Windows 执行环境声明必须是 JSON 对象');
  }
  const hasHost = Object.hasOwn(parsed, 'host');
  const hasVm = Object.hasOwn(parsed, 'vm');
  let kind = parsed.kind;
  if (kind === undefined) {
    if (hasHost && !hasVm) kind = 'ssh';
    else if (hasVm && !hasHost) kind = 'parallels';
    else throw new Error('Windows 执行环境声明无法推断 kind：host 与 vm 必须恰好声明一个');
  }
  if (kind !== 'ssh' && kind !== 'parallels') {
    throw new Error(`Windows 执行环境声明的 kind 只能是 ssh 或 parallels：${String(kind)}`);
  }
  const allowed = kind === 'ssh' ? SSH_FIELDS : PARALLELS_FIELDS;
  const unknown = Object.keys(parsed).filter((field) => !allowed.has(field));
  if (unknown.length > 0) {
    throw new Error(`Windows 执行环境声明含未知字段：${unknown.join(', ')}`);
  }

  if (kind === 'parallels') {
    return Object.freeze({ kind, vm: requireString(parsed.vm, 'vm') });
  }

  const host = requireString(parsed.host, 'host');
  if (/\s/u.test(host)) throw new Error(`Windows 执行环境声明的 host 不得含空白：${host}`);
  const user = requireString(parsed.user, 'user');
  let port = 22;
  if (parsed.port !== undefined) {
    port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
      throw new Error(`Windows 执行环境声明的 port 无效：${String(parsed.port)}`);
    }
  }
  return Object.freeze({
    kind,
    host,
    user,
    port,
    identityFile: resolveDeclaredFile(parsed.identityFile, 'identityFile', directory, 'id_ed25519'),
    knownHostsFile: resolveDeclaredFile(
      parsed.knownHostsFile,
      'knownHostsFile',
      directory,
      'known_hosts',
    ),
    stagingRoot: requireShellNeutralPath(parsed.stagingRoot, 'stagingRoot'),
    repoRoot:
      parsed.repoRoot === undefined ? null : requireShellNeutralPath(parsed.repoRoot, 'repoRoot'),
  });
}

/** Returning null indicates that no declaration exists locally; failure to parse or errors during parsing should still be reported, and incorrect declarations should not be dismissed as if they do not exist. */
export function readWindowsHostDeclaration({
  declarationPath = WINDOWS_HOST_DECLARATION_PATH,
} = {}) {
  if (!existsSync(declarationPath)) return null;
  return parseWindowsHostDeclaration(readFileSync(declarationPath, 'utf8'), {
    directory: path.dirname(declarationPath),
  });
}

export function windowsHostLabel(declaration) {
  return declaration.kind === 'ssh'
    ? `SSH ${declaration.user}@${declaration.host}`
    : `Parallels 客机「${declaration.vm}」`;
}
