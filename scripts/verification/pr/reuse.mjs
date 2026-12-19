import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readFileSync,
  mkdirSync,
  readdirSync,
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
function directoryDigest(directory) {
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

function contractDigest() {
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

function inputs(command) {
  if (
    !reusable.has(command.gateId) ||
    process.env.DF_PRESSAY_PR_FRESH === '1' ||
    !process.env.DF_PR_HEAD
  )
    return null;
  if (git('rev-parse', 'HEAD') !== process.env.DF_PR_HEAD || git('status', '--porcelain'))
    return null;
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
    .sort(([a], [b]) => a.localeCompare(b));
  const files = ['.env.local', 'node_modules/.modules.yaml', 'apps/mobile/.env.local']
    .map((file) => path.join(root, file))
    .map((file) => (existsSync(file) ? digest(readFileSync(file)) : null));
  if (command.gateId === 'test:product') {
    try {
      files.push(contractDigest());
    } catch {
      // An unknown input must run the checks, never match or seed a receipt.
      return null;
    }
  }
  return taskKey(command, tree, [
    environment,
    files,
    process.version,
    process.execPath,
    process.arch,
    hostname(),
    release(),
  ]);
}

export function withReceipt(command, run) {
  const key = inputs(command);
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
  if (result?.status === 'passed' && result.exitCode === 0 && inputs(command) === key) {
    mkdirSync(directory, { recursive: true });
    const temp = file + '.' + randomUUID();
    writeFileSync(
      temp,
      JSON.stringify([
        { head: process.env.DF_PR_HEAD, key, status: 'passed', exitCode: 0 },
        ...history.filter((record) => record?.key !== key).slice(0, 7),
      ]),
      { flag: 'wx' },
    );
    renameSync(temp, file);
  }
  return result;
}
