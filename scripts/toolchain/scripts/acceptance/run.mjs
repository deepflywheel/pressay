import { productPaths } from '../product-integration.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createDeliveryLocks } from '../agent-delivery/locks.mjs';
import { productionLineage } from '../../../distribution/transaction/lineage.mjs';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
export const digest = (value) => createHash('sha256').update(value).digest('hex');
const sha = (file) => digest(fs.readFileSync(file));
export const acceptanceEnvironment = () => ({
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  os: os.release(),
});
export function artifactSnapshot(root, product, artifacts) {
  if (!Array.isArray(artifacts) || !artifacts.length) throw new Error('实际产物清单不能为空');
  const seen = new Set();
  return artifacts.map((item) => {
    if (!item || typeof item.path !== 'string' || !/^[a-f0-9]{64}$/u.test(item.sha256 ?? ''))
      throw new Error('产物路径或摘要无效');
    const file = fs.realpathSync(path.resolve(root, item.path));
    const relative = path.relative(
      fs.realpathSync(path.join(root, productPaths(product, root).artifacts)),
      file,
    );
    if (
      !relative ||
      relative.startsWith('..') ||
      path.isAbsolute(relative) ||
      seen.has(file) ||
      !fs.statSync(file).isFile()
    ) {
      throw new Error('产物越界、重复或不是普通文件');
    }
    seen.add(file);
    if (sha(file) !== item.sha256) throw new Error(`实际产物摘要不符：${item.path}`);
    return { path: path.relative(fs.realpathSync(root), file), sha256: item.sha256 };
  });
}
export function compareMetrics(metrics, baseline) {
  if (!metrics || !baseline || !Object.keys(metrics).length)
    throw new Error('评测指标与基线不能为空');
  return Object.fromEntries(
    Object.entries(metrics).map(([name, value]) => {
      const previous = baseline[name];
      if (!Number.isFinite(value) || !Number.isFinite(previous))
        throw new Error(`缺少可比较指标：${name}`);
      return [
        name,
        {
          value,
          baseline: previous,
          delta: value - previous,
          percent: previous === 0 ? null : ((value - previous) / Math.abs(previous)) * 100,
        },
      ];
    }),
  );
}
export async function runAcceptance(
  purpose,
  options,
  { root = defaultRoot, definition = null } = {},
) {
  const product = options.product;
  if (!['release', 'benchmark'].includes(purpose) || !/^[a-z][a-z0-9-]*$/u.test(product ?? ''))
    throw new Error('必须指定有效产品与验收用途');
  // The change list can be reimplemented across the entire warehouse. Output buffering larger than the default 1MB will result in ENOBUFS.
  const git = (args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
  const source = () => ({
    head: git(['rev-parse', 'HEAD']),
    dirty: git(['status', '--porcelain=v1', '--untracked-files=all']),
  });
  const initial = source();
  if (initial.dirty) throw new Error('验收要求当前干净 HEAD');
  const runId = `${Date.now()}-${randomUUID()}`;
  const { locks, acquire, release } = createDeliveryLocks({ gitRoot: root, runId });
  const directory = path.join(
    root,
    productPaths(product, root).artifacts,
    'commands/verify',
    purpose,
    initial.head,
    'runs',
    runId,
  );
  fs.mkdirSync(directory, { recursive: true });
  const report = {
    schemaVersion: 1,
    purpose,
    product,
    head: initial.head,
    runId,
    status: 'failed',
    startedAt: new Date().toISOString(),
    environment: acceptanceEnvironment(),
    steps: [],
  };
  let child,
    failure,
    cancelled = false;
  const cancel = (signal) => {
    cancelled = true;
    if (child?.pid) {
      try {
        if (process.platform === 'win32') child.kill(signal);
        else process.kill(-child.pid, signal);
      } catch {}
    }
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const handlers = signals.map((signal) => {
    const handler = () => cancel(signal);
    process.on(signal, handler);
    return handler;
  });
  const execute = async (command, args, extra = {}) => {
    if (cancelled) throw new Error('验收已取消');
    const started = Date.now(),
      log = path.join(directory, `${report.steps.length + 1}.log`);
    const fd = fs.openSync(log, 'wx');
    let code = null,
      spawnError;
    try {
      code = await new Promise((resolve, reject) => {
        child = spawn(command, args, {
          detached: process.platform !== 'win32',
          cwd: extra.cwd ?? root,
          env: { ...process.env, ...extra.env },
          stdio: ['ignore', fd, fd],
        });
        child.once('error', reject);
        child.once('close', resolve);
      });
    } catch (error) {
      spawnError = error;
      fs.writeSync(fd, `spawn failed: ${error.message}\n`);
    } finally {
      fs.closeSync(fd);
      child = null;
    }
    report.steps.push({
      command,
      args,
      exitCode: code,
      durationMs: Date.now() - started,
      log: path.relative(root, log),
      logSha256: sha(log),
      ...(spawnError ? { spawnError: spawnError.message } : {}),
    });
    if (code !== 0 || cancelled) throw new Error(`验收步骤失败或取消：${command}；日志 ${log}`);
  };
  try {
    acquire(`worktree:${root}`);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(root, productPaths(product, root).code, 'package.json')),
    );
    if (!definition) {
      if (manifest.dfAcceptance !== './scripts/distribution/acceptance/acceptance.mjs')
        throw new Error(`${product} 尚未登记真实 ${purpose} 验收`);
      const file = path.join(root, productPaths(product, root).code, manifest.dfAcceptance);
      report.definitionSha256 = sha(file);
      definition = await import(pathToFileURL(file));
    }
    if (typeof definition[purpose] !== 'function')
      throw new Error(`${product} 尚未接入 ${purpose} 验收`);
    const inputs = {};
    for (const name of purpose === 'release' ? ['candidate'] : ['dataset', 'baseline']) {
      if (!options[name]) throw new Error(`必须指定 --${name}`);
      const file = path.resolve(root, options[name]),
        bytes = fs.readFileSync(file);
      inputs[name] = { file, sha256: digest(bytes), value: JSON.parse(bytes) };
    }
    report.inputs = Object.fromEntries(
      Object.entries(inputs).map(([name, input]) => [
        name,
        { path: input.file, sha256: input.sha256 },
      ]),
    );
    if (purpose === 'release') {
      const candidate = inputs.candidate.value;
      if (
        candidate.head !== initial.head ||
        candidate.product !== product ||
        !/^[a-f0-9]{40}$/u.test(candidate.previousHead ?? '') ||
        typeof candidate.version !== 'string' ||
        !candidate.version.trim() ||
        !Array.isArray(candidate.platforms) ||
        !candidate.platforms.length ||
        new Set(candidate.platforms).size !== candidate.platforms.length ||
        candidate.platforms.some((p) => typeof p !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(p))
      )
        throw new Error('发布候选 HEAD、版本、上一版本或平台范围无效');
      // Backend releases cover the entire candidate, even when the old Git object is gone.
      if (candidate.platforms.includes('backend')) {
        report.changedFiles = git(['ls-tree', '-r', '--name-only', initial.head])
          .split('\n')
          .filter(Boolean);
      } else {
        const lineage = productionLineage(candidate.previousHead, initial.head, { cwd: root });
        if (!lineage) throw new Error('上一发布 HEAD 不是候选的祖先（含拆仓谱系）');
        report.changedFiles = git([
          'diff',
          '--no-renames',
          '--name-only',
          lineage.kind === 'split' ? lineage.splitRoot : candidate.previousHead,
          initial.head,
        ])
          .split('\n')
          .filter(Boolean);
      }
      report.artifacts = artifactSnapshot(root, product, candidate.artifacts);
      report.candidate = {
        version: candidate.version,
        platforms: candidate.platforms,
        previousHead: candidate.previousHead,
        previousVersions: candidate.previousVersions ?? {},
      };
    } else {
      const baseline = inputs.baseline.value;
      if (baseline.datasetSha256 !== inputs.dataset.sha256)
        throw new Error('基线与本轮数据集摘要不一致');
      if (
        !/^[a-f0-9]{40}$/u.test(baseline.head ?? '') ||
        !baseline.environment ||
        Object.keys(report.environment).some(
          (key) => baseline.environment[key] !== report.environment[key],
        )
      ) {
        throw new Error('基线版本缺失或评测环境不一致');
      }
      report.baseline = { head: baseline.head, environment: baseline.environment };
    }
    const result = await definition[purpose]({
      root,
      product,
      head: initial.head,
      directory,
      inputs,
      execute,
    });
    if (!report.steps.length) throw new Error('验收未执行任何真实步骤');
    if (
      report.steps.some(
        (step) =>
          step.exitCode !== 0 ||
          step.spawnError ||
          sha(path.join(root, step.log)) !== step.logSha256,
      )
    ) {
      throw new Error('验收存在失败步骤或原始日志已变化');
    }
    if (purpose === 'release') artifactSnapshot(root, product, inputs.candidate.value.artifacts);
    else {
      report.metrics = result?.metrics;
      report.measurementContext = result?.context ?? null;
      report.comparison = compareMetrics(report.metrics, inputs.baseline.value.metrics);
      report.datasetSha256 = inputs.dataset.sha256;
    }
    for (const input of Object.values(inputs))
      if (sha(input.file) !== input.sha256) throw new Error('验收期间输入已变化');
    if (!definition || cancelled || source().head !== initial.head || source().dirty)
      throw new Error('验收期间源码变化或已取消');
    report.status = 'passed';
  } catch (error) {
    report.error = error.message;
    failure = error;
  } finally {
    for (let i = 0; i < signals.length; i++) process.removeListener(signals[i], handlers[i]);
    for (const lock of locks.toReversed()) {
      try {
        release(lock);
      } catch (error) {
        report.status = 'failed';
        report.error = [report.error, `清理失败：${error.message}`].filter(Boolean).join('; ');
        failure ??= error;
      }
    }
    report.finishedAt = new Date().toISOString();
    report.durationMs = Date.parse(report.finishedAt) - Date.parse(report.startedAt);
    try {
      fs.writeFileSync(
        path.join(directory, 'summary.json'),
        JSON.stringify(report, null, 2) + '\n',
        { flag: 'wx' },
      );
    } catch (error) {
      report.status = 'failed';
      failure = failure
        ? new AggregateError([failure, error], `${failure.message}; 记录失败：${error.message}`)
        : error;
    }
    console.log(
      JSON.stringify({
        purpose,
        product,
        status: report.status,
        summary: path.join(directory, 'summary.json'),
      }),
    );
  }
  if (failure) throw failure;
  if (report.status !== 'passed') throw new Error(report.error);
  return report;
}
export async function acceptanceCli(purpose, argv = process.argv.slice(2)) {
  const names = purpose === 'release' ? ['candidate'] : ['dataset', 'baseline'];
  const options = Object.fromEntries(names.map((name) => [name, { type: 'string' }]));
  const { values } = parseArgs({ args: argv[0] === '--' ? argv.slice(1) : argv, options });
  return runAcceptance(purpose, { ...values, product: 'pressay' });
}
