import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import lockfile from 'proper-lockfile';
import {
  linkSync,
  existsSync,
  rmSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import semver from 'semver';
import { historicalPathspecs, productionLineage } from './lineage.mjs';
import {
  PRESSAY_RELEASE_GATE_IDS,
  PRESSAY_LOCAL_CI_GATE_DEFINITIONS,
  pressayGateDefinitionsForTarget,
} from '../../verification/gates.mjs';

export const gitRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const productRoot = gitRoot;
const releaseNodeVersion = `v${readFileSync(path.join(productRoot, '.nvmrc'), 'utf8').trim()}`;
const states = [
  'candidate_committed',
  'local_verified',
  'artifacts_ready',
  'backend_deployed',
  'production_verified',
  'activation_started',
  'clients_activated',
  'web_published',
  'observed',
  'closed',
];
export const desktopPlatforms = ['macos', 'windows'];
/** Independently prepared and activated client platform: desktop and Android official APK. */
export const clientPlatforms = [...desktopPlatforms, 'android'];
const scopeKeys = ['backend', 'admin', 'web', 'macos', 'windows', 'ios', 'android'];
// Web-only and client-only releases must stay compatible with the active backend.
const backendBoundPaths = [
  'contracts',
  'code/packages/contracts',
  'packages/contracts',
  'packages/billing-catalog',
  'code/deploy',
  'deploy',
  'scripts/distribution/release-objects.mjs',
];
export const digest = (data) => createHash('sha256').update(data).digest('hex');
export const fileDigest = (file) => digest(readFileSync(file));
export const readJSON = (file) => JSON.parse(readFileSync(file, 'utf8'));
export function identity() {
  const git = (...args) => execFileSync('git', args, { cwd: gitRoot, encoding: 'utf8' }).trim();
  return {
    head: git('rev-parse', 'HEAD'),
    dirty: git('status', '--porcelain', '--untracked-files=normal'),
  };
}
/** The server and Admin belong to the same aggregation package; the website displays the activated downloads on each client platform, and the display changes with each release; `web` is explicitly stated to refer only to the website. */
export function releaseScope(list) {
  const items = String(list ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (
    !items.length ||
    new Set(items).size !== items.length ||
    items.some((item) => !['backend', 'web', ...clientPlatforms].includes(item))
  ) {
    throw new Error(
      '--scope 只接受 backend、macos、windows、android 的逗号分隔组合，或单独的 web，且不得重复',
    );
  }
  if (items.includes('web') && items.length > 1)
    throw new Error('web 表示仅官网发布，只能单独声明；官网本就随每轮发布切换');
  const has = (item) => items.includes(item);
  return validateScope({
    backend: has('backend'),
    admin: has('backend'),
    web: true,
    macos: has('macos'),
    windows: has('windows'),
    ios: false,
    android: has('android'),
  });
}
function validateScope(scope) {
  if (
    Object.keys(scope ?? {}).length !== scopeKeys.length ||
    scopeKeys.some((k) => typeof scope[k] !== 'boolean')
  ) {
    throw new Error('manifest 范围必须逐项显式声明全部平台');
  }
  if (scope.ios) throw new Error('iOS 未接入独立准备和激活，必须显式排除');
  if (scope.admin !== scope.backend)
    throw new Error('服务端与 Admin 同属一个聚合包，必须一起进出范围');
  if (!scope.web) throw new Error('官网投影各客户端平台的下载，每轮发布都必须包含官网');
  return scope;
}
/** Backend-only release without client platform, only website release without client activation. Switch directly to the website after production verification. */
const clientless = (scope) => !clientPlatforms.some((p) => scope[p]);
/** Only on website: No backend processing, no client activation. */
export const webOnly = (scope) => !scope.backend && clientless(scope);
function statesFor(scope) {
  const skipped = [
    ...(scope.backend ? [] : ['backend_deployed']),
    ...(clientless(scope) ? ['activation_started', 'clients_activated'] : []),
  ];
  return states.filter((s) => !skipped.includes(s));
}
const pressayGates = PRESSAY_RELEASE_GATE_IDS;
const localCiGateIds = new Set(PRESSAY_LOCAL_CI_GATE_DEFINITIONS.map((gate) => gate.id));
/** Offline acceptance and E2E on the website are required. The exclusive access mode is determined based on the platform selected in this round of release. */
export const requiredGates = (scope) =>
  pressayGateDefinitionsForTarget(
    'release',
    [...clientPlatforms, 'ios'].filter((platform) => scope[platform]),
  ).map((gate) => gate.id);
export function assertClientOnlyCompatible(
  productionRef,
  head,
  { cwd = gitRoot, deploymentFingerprint, productionFingerprint, environment = process.env } = {},
) {
  if (deploymentFingerprint !== productionFingerprint) {
    throw new Error('候选部署配置摘要与现网后端不一致，必须把 backend 纳入范围');
  }
  const lineage = productionLineage(productionRef, head, { cwd, environment });
  if (!lineage) {
    throw new Error('现网后端提交不是候选祖先或本地缺失，无法判定仅客户端发布的兼容性');
  }
  // Across the repository split, compare each side of the split on its own: production up to the
  // declared split commit in the earlier repository, then this repository's first commit up to the candidate.
  const segments =
    lineage.kind === 'direct'
      ? [[cwd, productionRef, head, backendBoundPaths]]
      : [
          [
            lineage.baselineRoot,
            productionRef,
            lineage.splitRef,
            historicalPathspecs(backendBoundPaths, environment),
          ],
          [cwd, lineage.splitRoot, head, backendBoundPaths],
        ];
  const changed = segments.flatMap(([root, from, to, paths]) => {
    const diff = spawnSync('git', ['diff', '--name-only', from, to, '--', ...paths], {
      cwd: root,
      encoding: 'utf8',
    });
    if (diff.status !== 0) throw new Error('无法比较候选与现网后端的契约、报价目录和部署配置');
    return diff.stdout.trim() ? diff.stdout.trim().split('\n') : [];
  });
  if (changed.length) {
    throw new Error(
      `候选相对现网后端改动了契约、报价目录或部署配置，必须把 backend 纳入范围：\n${changed.join('\n')}`,
    );
  }
}
export function validateCandidate(m, source = identity()) {
  if (source.dirty || !/^[a-f0-9]{40}$/.test(m.head) || m.head !== source.head)
    throw new Error('发布要求当前干净候选 HEAD');
  if (m.schemaVersion !== 2) throw new Error('manifest schema 不受支持，请从当前候选重新 init');
  if (!semver.valid(m.version) || !/^[0-9A-Za-z.+-]+$/.test(m.version))
    throw new Error('候选版本无效');
  validateScope(m.scope);
  if (typeof m.authorization !== 'string' || !m.authorization.trim())
    throw new Error('缺少本轮生产授权');
  if (!Number.isInteger(m.observationSeconds) || m.observationSeconds < 60)
    throw new Error('观察窗口至少 60 秒');
  return m;
}
/**
 * Local CI only provides daily access based on selected changes; exclusive access for release only recognizes a release with a clean HEAD.
 * Both evidence references only the steps actually executed by the current HEAD; the steps introduced by the previous HEAD are not counted.
 */
const ran = (steps, name) =>
  steps?.some(
    (s) => s.name === name && s.status === 'passed' && s.exitCode === 0 && !s.carriedFrom,
  );
/** Release acceptance evidence: The actual pass rate of the access control in HEAD; prepare to reuse the default setting, without rerunning the same acceptance process before packaging. */
export function releaseGateRan(gates, head, gate) {
  return (
    gates?.head === head &&
    gates.status === 'passed' &&
    gates.environment?.node === releaseNodeVersion &&
    Boolean(ran(gates.steps, `pressay/${gate}`))
  );
}
export function validateLocalCI(ci, head, gates = null, required = pressayGates) {
  if (ci.head !== head || ci.status !== 'passed' || ci.environment?.node !== releaseNodeVersion)
    throw new Error('候选 Local CI 不匹配或未通过');
  const complete =
    gates?.head === head &&
    gates.status === 'passed' &&
    gates.environment?.node === releaseNodeVersion
      ? gates.steps
      : [];
  for (const gate of required) {
    if (
      !(localCiGateIds.has(gate) && ran(ci.steps, `验证 pressay/${gate}`)) &&
      !ran(complete, `pressay/${gate}`)
    ) {
      throw new Error(`候选缺少实际通过的 ${gate} 门禁`);
    }
  }
}
export function nextState(current, next, scope) {
  if (
    next === 'rolled_back' &&
    scope.backend &&
    ['artifacts_ready', 'backend_deployed', 'production_verified'].includes(current)
  )
    return next;
  const sequence = statesFor(scope);
  if (sequence.indexOf(current) < 0 || sequence[sequence.indexOf(current) + 1] !== next)
    throw new Error(`禁止发布状态转换 ${current} → ${next}`);
  return next;
}
export function save(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(`${file}.next`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${file}.next`, file);
}
// The short guard covers only local ownership changes. Builds can block the JS
// event loop for hours, so a heartbeat timeout alone cannot identify dead owners.
export function lockManifest(file) {
  const lock = file + '.lock';
  const guard = lockfile.lockSync(file, { realpath: false, lockfilePath: file + '.guard' });
  try {
    if (existsSync(lock)) {
      const owner = readJSON(lock);
      if (owner.node !== hostname() || !Number.isSafeInteger(owner.pid) || owner.pid <= 0)
        throw new Error('无法确认发布锁归属');
      try {
        process.kill(owner.pid, 0);
        throw new Error('本机已有发布进程');
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
    save(lock, { pid: process.pid, node: hostname() });
  } finally {
    guard();
  }
  return () => rmSync(lock);
}

function eventName(m, next) {
  return `events/${String(m.events.length + 1).padStart(2, '0')}-${next}.json`;
}

function finishTransition(file, m) {
  const { event, sha256 } = m.pendingTransition;
  const bytes = JSON.stringify(event, null, 2) + '\n';
  if (
    event.head !== m.head ||
    event.from !== m.state ||
    !event.evidence ||
    Object.keys(event.evidence).length === 0 ||
    digest(bytes) !== sha256
  )
    throw new Error('发布中断记录与清单不一致');
  const next = nextState(m.state, event.to, m.scope);
  const name = eventName(m, next);
  const target = path.join(path.dirname(file), name);
  mkdirSync(path.dirname(target), { recursive: true });
  if (!existsSync(target)) {
    const tmp = target + '.next';
    writeFileSync(tmp, bytes, { mode: 0o600 });
    try {
      linkSync(tmp, target);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  if (fileDigest(target) !== sha256) throw new Error('发布中断事件摘要不匹配');
  const updated = {
    ...m,
    events: [...m.events, { file: name, sha256 }],
    state: next,
    [next + '_at']: event.at,
  };
  delete updated.pendingTransition;
  save(file, updated);
  Object.assign(m, updated);
  delete m.pendingTransition;
  return m;
}
export function loadManifest(file) {
  const m = validateCandidate(readJSON(file));
  // Each transformation has a separate only-increasing event file; events that are covered or omitted cannot be released further.
  let previous = 'candidate_committed';
  for (const event of m.events) {
    const eventPath = path.join(path.dirname(file), event.file);
    if (fileDigest(eventPath) !== event.sha256) throw new Error('发布历史摘要不匹配');
    const record = readJSON(eventPath);
    if (record.head !== m.head || record.from !== previous)
      throw new Error('发布历史与候选或前置状态不一致');
    previous = nextState(previous, record.to, m.scope);
  }
  if (previous !== m.state) throw new Error('manifest 状态没有对应转换证据');
  return m.pendingTransition ? finishTransition(file, m) : m;
}
export function transition(file, m, next, evidence) {
  validateCandidate(m);
  nextState(m.state, next, m.scope);
  if (!evidence || Object.keys(evidence).length === 0) throw new Error('状态转换缺少证据');
  const event = {
    from: m.state,
    to: next,
    head: m.head,
    at: new Date().toISOString(),
    node: hostname(),
    evidence,
  };
  const target = path.join(path.dirname(file), eventName(m, next));
  if (existsSync(target)) {
    // A previous version could exit after writing an event without a journal.
    const prior = readJSON(target);
    if (
      !prior.node ||
      !Number.isFinite(Date.parse(prior.at)) ||
      !isDeepStrictEqual(
        prior,
        JSON.parse(JSON.stringify({ ...event, node: prior.node, at: prior.at })),
      )
    )
      throw new Error('已有发布事件与本次转换不一致');
    Object.assign(event, prior);
  }
  const sha256 = digest(JSON.stringify(event, null, 2) + '\n');
  // Persist the entire candidate, including changes made since the previous save,
  // before making the immutable event visible.
  save(file, { ...m, pendingTransition: { event, sha256 } });
  finishTransition(file, Object.assign(m, { pendingTransition: { event, sha256 } }));
}
