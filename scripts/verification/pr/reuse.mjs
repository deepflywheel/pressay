import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readFileSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { hostname, release } from 'node:os';
import path from 'node:path';
import { privateInput } from '../../runtime/private-inputs.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const git = (...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
const digest = (value) => createHash('sha256').update(value).digest('hex');
const reusable = new Set([
  'format:check',
  'test:product',
  'mobile:lint',
  'mobile:typecheck',
  'mobile:locales:check',
]);

// Only checks without required build outputs or live devices can consume a receipt.
export function taskKey(command, tree, environment) {
  if (!reusable.has(command.gateId)) return null;
  return digest(JSON.stringify([command, tree, environment]));
}
// The product tests read contract files outside this Git tree. Hash names and
// bytes, including additions and removals. Never persist the names or contents.
export function directoryDigest(directory) {
  const entries = [];
  function visit(relative) {
    const file = path.join(directory, relative);
    const stat = lstatSync(file);
    if (stat.isDirectory()) {
      entries.push([relative, null]);
      for (const name of readdirSync(file).sort()) visit(path.join(relative, name));
    } else if (stat.isFile()) entries.push([relative, digest(readFileSync(file))]);
    else throw new Error('无法核验复用输入');
  }
  if (!lstatSync(directory).isDirectory()) throw new Error('复用输入须为目录');
  visit('');
  return digest(JSON.stringify(entries));
}

export function contractDigest() {
  const contracts = privateInput('contracts');
  if (!contracts) return 'standalone';
  const relative = path.relative(process.env.DF_PRESSAY_PRIVATE_ROOT, contracts);
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith('..' + path.sep) ||
    path.isAbsolute(relative)
  )
    throw new Error('契约目录不在声明的输入范围内');
  return directoryDigest(contracts);
}

// Only these two checks have equivalent commands in the daily and PR plans.
// Drop dispatch metadata, not changes to flags, test inputs, loaders or tools.
const sharedChecks = new Set(['test:product', 'format:check']);
const dispatchMetadata = new Set([
  'DF_PR_MANAGED_GROUP',
  'DF_PRESSAY_DEPENDENCIES_PREPARED',
  'DF_PRESSAY_DESKTOP_COLLECTION_PREPARED',
  'npm_lifecycle_event',
  'npm_lifecycle_script',
  'npm_command',
  'npm_package_json',
  'npm_package_name',
  'npm_package_version',
  'PNPM_PACKAGE_NAME',
  'PNPM_SCRIPT_SRC_DIR',
  'PWD',
]);

function searchPath(value) {
  // Nested pnpm wrappers prepend duplicate and nonexistent .bin directories.
  // Compare the actual search order, accounting for relative .bin paths.
  const directories = value
    .split(path.delimiter)
    .filter((entry) => path.basename(entry) !== '.bin' || existsSync(entry))
    .map((entry) => (path.basename(entry) === '.bin' ? realpathSync(entry) : entry));
  const bin = path.join(root, 'node_modules/.bin');
  // Both pnpm run and pnpm exec prepend the workspace bin directory.
  // Preserve any order difference that could affect the launcher itself.
  const shims =
    process.platform === 'win32' ? ['pnpm.cmd', 'pnpm.exe', 'node.exe'] : ['pnpm', 'node'];
  if (existsSync(bin) && !shims.some((shim) => existsSync(path.join(bin, shim))))
    directories.unshift(realpathSync(bin));
  return [...new Set(directories)].join(path.delimiter);
}

function collectInputs(command) {
  const shared = sharedChecks.has(command.gateId);
  // An override could redirect loaders or private inputs away from the
  // environment inspected here. The two shared steps never need one.
  if (shared && Object.keys(command.environment ?? {}).length) return null;
  const mobile = command.gateId.startsWith('mobile:');
  const tree = mobile
    ? git(
        'ls-files',
        '-s',
        '-z',
        '--',
        '.',
        ...['desktop', 'server', 'web', 'admin'].map((name) => ':(exclude)apps/' + name + '/**'),
      )
    : git('rev-parse', 'HEAD^{tree}');
  const environment = Object.entries(process.env)
    .filter(
      ([key]) =>
        ![
          'DF_PR_HEAD',
          'DF_PR_BASE',
          'DF_PRESSAY_SITE_RUN',
          'CODEX_TOOL_CALL_ID',
          'TERM_SESSION_ID',
          'SHELL_SESSION_ID',
          'TTY',
          'OLDPWD',
          '_',
          'SHLVL',
          'npm_config_argv',
        ].includes(key),
    )
    .filter(([key]) => !shared || !dispatchMetadata.has(key))
    .map(([key, value]) => {
      if (shared && key === 'PATH' && command.rawCommand?.command === 'pnpm')
        return [key, searchPath(value)];
      if (shared && key === 'INIT_CWD') return [key, realpathSync(value)];
      return [key, value];
    })
    .sort(([a], [b]) => a.localeCompare(b));
  const files = ['.env.local', 'apps/mobile/.env.local']
    .map((file) => path.join(root, file))
    .map((file) => (existsSync(file) ? digest(readFileSync(file)) : null));
  const modules = path.join(root, 'node_modules/.modules.yaml');
  files.push(shared || existsSync(modules) ? digest(readFileSync(modules)) : null);
  if (shared) {
    const tool = command.gateId === 'test:product' ? 'vitest' : 'prettier';
    files.push(
      digest(readFileSync(path.join(root, 'node_modules', tool, 'package.json'))),
      digest(
        readFileSync(
          path.join(root, 'node_modules/.bin', tool + (process.platform === 'win32' ? '.cmd' : '')),
        ),
      ),
    );
    if (process.env.npm_execpath) files.push(digest(readFileSync(process.env.npm_execpath)));
  }
  if (command.gateId === 'test:product') {
    // The field projection imports compiled code directly. A clean source tree
    // alone does not establish the identity of these ignored build products.
    files.push(
      contractDigest(),
      directoryDigest(path.join(root, 'artifacts/shared/packages/contracts/dist')),
    );
  }
  return taskKey(command, tree, [
    environment,
    process.cwd(),
    files,
    process.version,
    process.execPath,
    process.arch,
    hostname(),
    release(),
  ]);
}

function inputs(command, head) {
  if (
    !reusable.has(command.gateId) ||
    !head ||
    process.env.DF_PRESSAY_PR_FRESH === '1' ||
    process.env.DF_PRESSAY_RELEASE_FRESH === '1'
  )
    return null;
  try {
    if (
      !existsSync(path.join(root, '.git')) ||
      git('rev-parse', 'HEAD') !== head ||
      git('status', '--porcelain', '--untracked-files=all')
    )
      return null;
    return collectInputs(command);
  } catch {
    // Unknown inputs must run the checks, never match or seed a receipt.
    return null;
  }
}

export function withReceipt(command, run, { dailyHead } = {}) {
  if (dailyHead !== undefined && !sharedChecks.has(command.gateId)) return run();
  const head = dailyHead ?? process.env.DF_PR_HEAD;
  const key = inputs(command, head);
  if (!key) return run();
  const directory = path.join(root, 'artifacts/commands/verify/pr-passes');
  const file = path.join(directory, command.gateId.replaceAll(':', '-') + '.json');
  // Retain recent exact matches across alternating PR scopes and environments.
  let history = [];
  if (existsSync(file)) {
    try {
      const stored = JSON.parse(readFileSync(file, 'utf8'));
      history = Array.isArray(stored) ? stored.slice(0, 8) : [stored];
    } catch {
      /* A damaged record is a miss. */
    }
    const prior = history.find((record) => record?.key === key);
    if (
      prior &&
      prior.status === 'passed' &&
      prior.exitCode === 0 &&
      /^[0-9a-f]{40}$/u.test(prior.head)
    ) {
      console.log('[pr-reuse]', command.gateId, prior.head);
      return {
        status: 'passed',
        exitCode: 0,
        reused: true,
        inputSha256: key,
        fromHead: prior.head,
      };
    }
  }
  const result = run();
  if (result?.status === 'passed' && result.exitCode === 0 && inputs(command, head) === key) {
    mkdirSync(directory, { recursive: true });
    const temp = file + '.' + randomUUID();
    writeFileSync(
      temp,
      JSON.stringify([
        { head, key, status: 'passed', exitCode: 0 },
        ...history.filter((record) => record?.key !== key).slice(0, 7),
      ]),
      { flag: 'wx' },
    );
    renameSync(temp, file);
  }
  return result;
}
