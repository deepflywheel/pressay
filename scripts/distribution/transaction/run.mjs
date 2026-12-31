#!/usr/bin/env node
import {
  lstatSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { candidateVersion, reusableWebsite, verifyWebsiteCopy } from './backend-release.mjs';
import { randomUUID } from 'node:crypto';
import { isPrivatePath } from '../private-path.mjs';
import { hostname } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { releaseCiPath, assertReleaseCiScope } from '../../repository/ci-summary.mjs';
import { releaseGateEvidencePath } from '../../verification/verify.mjs';
import { prepare, deploy } from '../../../scripts/toolchain/scripts/deployment/release.mjs';
import {
  activateClients,
  assertAndroidCandidateVersion,
  assertClientVersions,
  assertPreviousFeeds,
  assertWebsiteProjection,
  projectedClientVersions,
  reusePreparedClients,
  clientTargets,
  liveDesktopVersion,
  prepareClient,
  readActivatedVersions,
  readClientClaims,
  verifyClientPublic,
} from '../publish-release.mjs';
import {
  assertClientOnlyCompatible,
  clientPlatforms,
  fileDigest,
  gitRoot,
  identity,
  loadManifest,
  lockManifest,
  productRoot,
  readJSON,
  releaseGateRan,
  releaseScope,
  requiredGates,
  save,
  transition,
  validateCandidate,
  validateLocalCI,
} from './state.mjs';
import { registration, run } from './io.mjs';
import { releaseStoreConfig, siteStoreFor } from './release-store.mjs';
import {
  acquireLock,
  resumeLock,
  createAwsRunner,
  resolveEcsTarget,
  rollService,
  runtimeRelease,
  serviceState,
} from '../../../scripts/toolchain/scripts/deployment/ecs.mjs';
import {
  screenedFullRegression,
  verifyContentRegression,
  verifyFullRegression,
  verifySegmentedNameRegression,
} from './prompt-regression.mjs';
import {
  desktopProbeHeaders,
  devSmokePorts,
  ensureSocketSafeTemporaryDirectory,
  runDevSmoke,
} from './dev-smoke.mjs';
import {
  assertPreflight,
  exec,
  formatPreflight,
  loadWarning,
  mustExec,
  releaseChecks,
  runPreflight,
} from './preflight.mjs';
import { assertReleaseAcceptance } from './verify-acceptance-evidence.mjs';
import { assertManualAttestations } from './attestation.mjs';
import { assertStoreListing } from '../../../apps/mobile/scripts/store/check-store-listing.mjs';
import { activateBackendSites, activateWebsite, rollbackSites } from './site-pointers.mjs';
import { productionLineage } from './lineage.mjs';

const serverArgs = ['--dir', productRoot, '--filter', '@pressay/server', 'run'];
// Windows signature requires a manned SimplySign session, followed by credential pre-checking; macOS notarization and Android signature do not require manual sessions.
const prepareOrder = ['windows', 'macos', 'android'];
const scoped = (m) => clientPlatforms.filter((p) => m.scope[p]);
// Drill transaction performs a full transaction for the new stack before switching DNS: checks the drill entry registered for public network access.
const PRODUCTION_SITE = 'https://pressay.ai';
const PRODUCTION_API = 'https://api.pressay.ai';
const siteOrigin = (m) => m.rehearse?.site ?? PRODUCTION_SITE;
const apiOrigin = (m) => m.rehearse?.api ?? PRODUCTION_API;
export function rehearseOrigins(values) {
  if (!values['rehearse-site'] && !values['rehearse-api']) return null;
  const origins = { site: values['rehearse-site'], api: values['rehearse-api'] };
  for (const [name, origin] of Object.entries(origins)) {
    let url = null;
    try {
      url = new URL(origin);
    } catch {
      /* The following is a unified error report. */
    }
    if (
      !url ||
      url.protocol !== 'https:' ||
      url.origin !== origin ||
      [PRODUCTION_SITE, PRODUCTION_API].includes(origin)
    ) {
      throw new Error(`演练入口 --rehearse-${name} 必须是正式域名以外的 https origin`);
    }
  }
  return origins;
}
/**
 * Deployment packaging must not inherit a narrower release selection.
 */
export function withoutReleasePlatforms(task, env = process.env) {
  const had = Object.hasOwn(env, 'DF_PRESSAY_RELEASE_PLATFORMS');
  const value = env.DF_PRESSAY_RELEASE_PLATFORMS;
  delete env.DF_PRESSAY_RELEASE_PLATFORMS;
  try {
    return task();
  } finally {
    if (had) env.DF_PRESSAY_RELEASE_PLATFORMS = value;
  }
}
const downloadLocales = ['en', 'zh-hans', 'zh-hant'];
export function downloadsAligned(body, versions) {
  if (
    !body.includes(`Pressay-${versions.macos}.dmg`) ||
    !body.includes(`Pressay-${versions.windows}-windows.exe`)
  )
    return false;
  const links = body.match(/\/releases\/android\/[^"'<>\s]+\.apk/gu) ?? [];
  if (!versions.android) return !links.length;
  const apk = `/releases/android/${versions.android}/Pressay-${versions.android}.apk`;
  return links.length > 0 && links.every((link) => link === apk);
}

function verifyDownloadPages(root, versions) {
  for (const locale of downloadLocales) {
    const body = readFileSync(path.join(root, locale, 'download/index.html'), 'utf8');
    if (!downloadsAligned(body, versions))
      throw new Error(`官网 ${locale} 下载页与候选版本不符，禁止暂存`);
  }
}

/**
 * After the website pointer is reversed, CloudFront takes several seconds to take effect. The three-language download page must complete all projections within a bounded retry period before the current installation package is considered aligned.
 * Failure occurs if the alignment is not achieved despite retries, without relaxing the criteria.
 */
export async function awaitAlignedDownloads(
  origin,
  versions,
  {
    attempts = 12,
    delayMs = 5_000,
    fetchPage = fetch,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {},
) {
  for (const locale of downloadLocales) {
    for (let attempt = 1; ; attempt += 1) {
      const html = await fetchPage(`${origin}/${locale}/download/`, {
        signal: AbortSignal.timeout(15_000),
      }).catch(() => null);
      const body = html?.ok ? await html.text() : '';
      if (downloadsAligned(body, versions)) break;
      if (attempt >= attempts)
        throw new Error(`官网 ${locale} 下载版本未对齐（重试 ${attempts} 次）`);
      await sleep(delayMs);
    }
  }
}
let siteDeployment;
function assertDeploymentFingerprint(manifest) {
  if (manifest.deploymentFingerprint !== registration.deploymentFingerprint) {
    throw new Error('部署配置摘要与发布 manifest 不一致，请切回原部署配置');
  }
}
async function configureSiteDeployment() {
  if (!registration.target.dockerfile) throw new Error('部署目标必须声明 dockerfile');
  const file = process.env.DF_PRESSAY_SITE_DEPLOYMENT;
  if (!file || !path.isAbsolute(file))
    throw new Error('请通过 DF_PRESSAY_SITE_DEPLOYMENT 提供站点发布模块的绝对路径');
  siteDeployment = await import(pathToFileURL(file).href);
  const methods = [
    'createKeyValueStore',
    'stageSite',
    'activateSite',
    'rollbackSite',
    'pruneSiteRoutes',
    'assertKvsCapacity',
  ];
  if (
    methods.some((name) => typeof siteDeployment[name] !== 'function') ||
    !Number.isFinite(siteDeployment.KVS_RELEASE_ESTIMATE_BYTES)
  ) {
    throw new Error('站点发布模块缺少必需接口');
  }
}

let ecsState = null;
/** Resource identification only takes the stack output (registration.target); parsed once within the same process. */
function ecs() {
  if (!ecsState) {
    const aws = createAwsRunner();
    ecsState = { aws, resolved: resolveEcsTarget(aws, registration) };
  }
  return ecsState;
}
function sites() {
  const config = releaseStoreConfig(registration);
  return {
    uploadTarget: { bucket: config.siteBucket, region: config.region },
    store: siteStoreFor(config),
    kvs: siteDeployment.createKeyValueStore(config.kvsArn),
  };
}
const lockTarget = () => ({
  bucket: ecs().resolved.deployBucket,
  key: registration.target.lockKey,
  region: ecs().resolved.primary.region,
});
/** Observation period and continuation criteria for the live environment: The service has only one deployment and is running under the expected revision. At least one health target in the target group is healthy. */
function assertRuntime(taskDefinition) {
  const {
    aws,
    resolved: { primary },
  } = ecs();
  const service = aws(
    ['ecs', 'describe-services', '--cluster', primary.cluster, '--services', primary.service],
    { region: primary.region },
  ).services[0];
  if (
    service.taskDefinition !== taskDefinition ||
    service.deployments.length !== 1 ||
    service.runningCount < Math.max(1, service.desiredCount)
  ) {
    throw new Error('现网服务不在预期修订或未就绪');
  }
  const targets =
    aws(['elbv2', 'describe-target-health', '--target-group-arn', primary.targetGroupArn], {
      region: primary.region,
    }).TargetHealthDescriptions ?? [];
  if (!targets.some((target) => target.TargetHealth?.State === 'healthy'))
    throw new Error('目标组没有健康目标');
}
function releaseAcceptance(m) {
  const artifacts = [];
  if (m.backend)
    artifacts.push({
      path: path.relative(gitRoot, m.backend.packagePath),
      sha256: m.backend.sha256,
    });
  if (m.web) artifacts.push({ path: path.relative(gitRoot, m.web.archive), sha256: m.web.sha256 });
  for (const platform of clientPlatforms.filter((p) => m.scope[p])) {
    for (const f of m[platform]?.files ?? [])
      artifacts.push({
        path: path.relative(gitRoot, path.join(clientTargets[platform].packageDir, f.name)),
        sha256: f.sha256,
      });
  }
  return assertReleaseAcceptance(m, { root: gitRoot, artifacts });
}
/**
 * Complete door access evidence selection verification. Actual product acceptance (verify:release --candidate) is to rewrite the file with the same HEAD as designed.
 * Add frozen candidate summaries, product snapshots, and actual product steps; the local_verified phase only accepts this one rewrite and it should be pinned to the new summary.
 * Any other changes (other HEADs, unapproved changes, source code changes during acceptance, missing frozen candidate summaries), as well as any changes in subsequent stages, are still rejected.
 */
export function repinReleaseGates(m, { digest = fileDigest, read = readJSON } = {}) {
  if (!m.releaseGates) return false;
  const actual = digest(m.releaseGates.path);
  if (actual === m.releaseGates.sha256) return false;
  const evidence = m.state === 'local_verified' ? read(m.releaseGates.path) : null;
  if (
    evidence?.head !== m.head ||
    evidence.status !== 'passed' ||
    evidence.sourceUnchanged !== true ||
    !/^[0-9a-f]{64}$/u.test(evidence.frozenCandidateSha256 ?? '')
  )
    throw new Error('完整门禁证据已改变');
  m.releaseGates = { path: m.releaseGates.path, sha256: actual };
  return true;
}
export function checkRegressions(
  m,
  complete = !['candidate_committed', 'local_verified'].includes(m.state),
) {
  for (const name of [
    'fullRegression',
    'contentRegression',
    'onboardingRegression',
    'segmentedNameRegression',
  ]) {
    const receipt = m[name];
    if (!receipt) {
      if (
        complete &&
        (process.platform !== 'win32' || m.scope.backend !== false) &&
        (name !== 'segmentedNameRegression' || m.scope.backend)
      )
        throw new Error('缺少回归回执 ' + name);
      continue;
    }
    if (
      receipt.head !== m.head ||
      fileDigest(receipt.path) !== receipt.sha256 ||
      !(receipt.passedAt || (name === 'fullRegression' && receipt.waived?.authorization?.trim()))
    )
      throw new Error(name + ' 回执已改变或不属于候选 HEAD');
    if (name === 'contentRegression' || name === 'onboardingRegression') {
      const review = receipt.review;
      if (
        !review ||
        fileDigest(review.path) !== review.sha256 ||
        fileDigest(path.join(path.dirname(review.path), 'results.ndjson')) !==
          readJSON(review.path).resultsSha256
      )
        throw new Error(name + ' 逐例复核或结果已变化');
    }
  }
}
function checkEvidence(m) {
  if (!['candidate_committed', 'local_verified'].includes(m.state)) {
    const actual = releaseAcceptance(m);
    if (!m.releaseAcceptance || m.releaseAcceptance.sha256 !== actual.sha256)
      throw new Error('实际发布验收证据已变化');
  }
  checkRegressions(m);
  if (!['candidate_committed', 'local_verified'].includes(m.state) && m.devSmoke?.head !== m.head) {
    throw new Error('缺少同 HEAD 的上传前 dev 冒烟');
  }
  const ci = readJSON(m.localCI.path);
  if (process.platform === 'win32')
    assertReleaseCiScope(
      ci,
      clientPlatforms.filter((p) => m.scope[p]),
    );
  if (fileDigest(m.localCI.path) !== m.localCI.sha256) throw new Error('Local CI 证据已改变');
  const repinned = repinReleaseGates(m);
  if (
    m.scope.backend &&
    m.releaseGates &&
    readJSON(m.releaseGates.path).environment?.backendChecks === false
  )
    throw new Error('仅客户端的验收记录不能用于后端发布');
  validateLocalCI(
    ci,
    m.head,
    m.releaseGates ? readJSON(m.releaseGates.path) : null,
    ['candidate_committed', 'local_verified'].includes(m.state) ? [] : requiredGates(m.scope),
  );
  if (!m.scope.backend) return repinned;
  const rehearsal = readJSON(m.databaseRehearsal.path);
  if (
    fileDigest(m.databaseRehearsal.path) !== m.databaseRehearsal.sha256 ||
    rehearsal.head !== m.head ||
    rehearsal.status !== 'passed' ||
    rehearsal.previousCompatible !== true
  )
    throw new Error('缺少同 HEAD 数据库升级与旧版本兼容演练');
  return repinned;
}
function productionRuntime() {
  const { aws, resolved } = ecs();
  const { taskDefinition } = serviceState(aws, resolved.primary);
  return runtimeRelease(
    aws,
    { region: resolved.primary.region, repositoryName: resolved.repositoryName },
    taskDefinition,
    resolved.primary.container,
  );
}
function initialize(file, options) {
  if (existsSync(file)) throw new Error('manifest 已存在，不能覆盖发布历史');
  if (!options.scope || !options.authorization)
    throw new Error('init 需要 --scope 与 --authorization');
  const scope = releaseScope(options.scope);
  if (scope.backend !== Boolean(options.rehearsal)) {
    throw new Error(
      scope.backend
        ? '含后端的发布需要 --rehearsal 数据库升级与旧版本兼容演练'
        : '仅客户端发布不迁移数据库，不接受 --rehearsal',
    );
  }
  const { head, dirty } = identity();
  const version = candidateVersion(scope);
  const m = validateCandidate(
    {
      schemaVersion: 2,
      head,
      version,
      authorization: options.authorization,
      scope,
      deploymentFingerprint: registration.deploymentFingerprint,
      observationSeconds: Number(options.observe ?? 60),
      state: 'candidate_committed',
      events: [],
      createdAt: new Date().toISOString(),
      node: { hostname: hostname(), node: process.version },
      ...(rehearseOrigins(options) ? { rehearse: rehearseOrigins(options) } : {}),
      build: Object.fromEntries(clientPlatforms.filter((p) => scope[p]).map((p) => [p, version])),
      ...(scope.backend
        ? {
            databaseRehearsal: {
              path: path.resolve(options.rehearsal),
              sha256: fileDigest(options.rehearsal),
            },
          }
        : {}),
      localCI: {
        path:
          process.platform !== 'win32'
            ? path.join(productRoot, 'artifacts/ci', head, 'summary.json')
            : releaseCiPath(
                productRoot,
                head,
                clientPlatforms.filter((p) => scope[p]),
              ),
      },
    },
    { head, dirty },
  );
  m.localCI.sha256 = fileDigest(m.localCI.path);
  const gates = releaseGateEvidencePath(head);
  if (existsSync(gates)) m.releaseGates = { path: gates, sha256: fileDigest(gates) };
  checkEvidence(m);
  // Manual confirmation: If there is no valid confirmation for the critical path on the relevant client platforms, a manifest creation will be rejected.
  const attested = clientPlatforms.filter((p) => scope[p]);
  if (attested.length > 0)
    m.manualAttestation = assertManualAttestations({ head, platforms: attested });
  // Store listing (acceptance theme S) blocks any mobile release before a manifest exists.
  if (scope.android || scope.ios) assertStoreListing();
  // Client version is not released on the website and does not occupy the version line.
  if (scope.android) assertAndroidCandidateVersion(m.version);
  if (clientPlatforms.some((p) => scope[p]))
    assertClientVersions(m.version, m.head, readClientClaims(m.version), scope);
  if (scope.backend) {
    const production = productionRuntime();
    const previous = readJSON(m.databaseRehearsal.path).previous;
    if (
      !previous ||
      previous.digest !== production.digest ||
      previous.gitRef !== production.gitRef ||
      previous.releaseId !== production.releaseId
    )
      throw new Error('现网镜像与演练回执不匹配');
    m.rollbackDigest = production.digest;
    m.rollbackRelease = production.releaseId;
    m.rollbackTaskDefinition = production.taskDefinition;
    m.previousHead = production.gitRef;
  } else {
    m.production = productionRuntime();
    m.previousHead = m.production.gitRef;
    assertClientOnlyCompatible(m.production.gitRef, head, {
      deploymentFingerprint: m.deploymentFingerprint,
      productionFingerprint: m.production.deploymentFingerprint,
    });
  }
  if (options['refresh-from']) {
    const source = path.resolve(options['refresh-from']);
    if (path.dirname(source) === path.dirname(file))
      throw new Error('重新准备官网必须使用新的发布目录');
    const unlock = lockManifest(source);
    try {
      const previous = loadManifest(source);
      checkEvidence(previous);
      reusePreparedClients(m, previous);
      m.refreshFrom = { path: source, sha256: fileDigest(source) };
    } finally {
      unlock();
    }
  }
  save(file, m);
  const verified = {
    ...(m.refreshFrom ? { refreshFrom: m.refreshFrom } : {}),
    localCI: m.localCI,
    ...(m.releaseGates ? { releaseGates: m.releaseGates } : {}),
    ...(m.manualAttestation ? { manualAttestation: m.manualAttestation } : {}),
  };
  transition(
    file,
    m,
    'local_verified',
    scope.backend
      ? { ...verified, databaseRehearsal: m.databaseRehearsal }
      : { ...verified, production: m.production, contracts: 'unchanged' },
  );
  return m;
}
function walk(dir, prefix = '') {
  return readdirSync(path.join(dir, prefix), { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((entry) => {
      const name = path.posix.join(prefix, entry.name);
      return entry.isDirectory() ? walk(dir, name) : [name];
    });
}
export function websiteVersionEnv(versions) {
  return {
    PRESSAY_MACOS_RELEASE_VERSION: versions.macos,
    PRESSAY_WINDOWS_RELEASE_VERSION: versions.windows,
    // Explicit absence prevents the local preview APK or an inherited shell value from leaking into a release.
    PRESSAY_ANDROID_RELEASE_VERSION: versions.android ?? '',
  };
}
function webReleaseId(m) {
  // When including the backend, the aggregated release comes with a copy of the website (the activated version is retained). The projection website is distinguished by a different suffix, and the object prefixes of both are not overlapping.
  if (m.backend) return `${m.backend.manifest.releaseId}-web`;
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\..+$/, '')
    .replace('T', '-');
  return `${stamp}-${m.head.slice(0, 12)}`;
}
function prepareWebsite(file, m, fresh) {
  const output = path.join(path.dirname(file), 'web-activated');
  if (!m.web) {
    // Only activated downloads are displayed on the website: The client platform for this round will follow the current online version.
    const versions = projectedClientVersions(m, m.backend?.websiteVersions);
    const reuse = reusableWebsite(m, versions, fresh);
    if (!reuse) {
      run(
        process.execPath,
        [
          path.join(productRoot, 'scripts/distribution/transaction/clean-build.mjs'),
          '@pressay/web...',
        ],
        {
          env: websiteVersionEnv(versions),
        },
      );
    }
    rmSync(output, { recursive: true, force: true });
    mkdirSync(output, { recursive: true });
    cpSync(path.join(gitRoot, 'artifacts/web/build/dist'), output, { recursive: true });
    if (reuse) verifyWebsiteCopy(m, output);
    const checksums =
      walk(output)
        .map((name) => `${fileDigest(path.join(output, name))}  ${name}`)
        .join('\n') + '\n';
    writeFileSync(path.join(output, 'checksums.sha256'), checksums);
    const archive = `${output}.tgz`;
    run('tar', ['--no-xattrs', '-czf', archive, '-C', output, '.'], {
      env: { COPYFILE_DISABLE: '1' },
    });
    m.web = {
      archive,
      sha256: fileDigest(archive),
      output,
      releaseId: webReleaseId(m),
      head: m.head,
      versions,
    };
    save(file, m);
  }
  // In the preparation phase, only the object and routing collection are uploaded, without flipping pointers; when the same release is retried, the summaries are checked one by one and skipped.
  if (fileDigest(m.web.archive) !== m.web.sha256) throw new Error('已准备官网摘要改变');
  verifyDownloadPages(m.web.output, m.web.versions);
  siteDeployment.stageSite('web', m.web.releaseId, m.web.output, sites());
}
/** Default evidence is reusable: the source code is clean, the release acceptance evidence has not been altered, and the record book HEAD has actually passed the default. */
export function defaultGateReusable(
  m,
  { dirty = identity().dirty, digest = fileDigest, read = readJSON } = {},
) {
  if (
    dirty ||
    !m.releaseGates ||
    !existsSync(m.releaseGates.path) ||
    digest(m.releaseGates.path) !== m.releaseGates.sha256
  )
    return false;
  return releaseGateRan(read(m.releaseGates.path), m.head, 'default');
}
/** Pre-check the actual implementation of dependencies; the criteria are located in preflight.mjs. Here, we only handle the live network, storage, and executor. */
function preflightDeps({ rehearse } = {}) {
  return {
    gitRemote: async (head) => {
      const refs = await mustExec('git', ['ls-remote', '--heads', '--tags', 'origin'], {
        cwd: gitRoot,
        timeoutMs: 30_000,
      });
      if (!refs.split('\n').some((line) => line.startsWith(head + '\trefs/')))
        throw new Error('候选 HEAD 尚未发布到远端引用');
    },
    productionRuntime,
    // Regaining the same SDK for parsing credentials with the full context: The CLI's role caching can mask the expiration of SSO sessions.
    awsSdkCredentials: () =>
      mustExec(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          "const {createRequire}=await import('node:module'); const require=createRequire(process.cwd()+'/package.json'); const {BedrockRuntimeClient}=createRequire(require.resolve('@deepflywheel/llm'))('@aws-sdk/client-bedrock-runtime'); await new BedrockRuntimeClient({region: 'us-west-2'}).config.credentials();",
        ],
        { cwd: path.join(productRoot, 'apps/server'), timeoutMs: 30_000 },
      ),
    productionHead: async () => productionRuntime().gitRef,
    isAncestor: async (ancestor, head) =>
      productionLineage(ancestor, head, { cwd: gitRoot }) !== null,
    productionLogin: () => verifyLogin({ rehearse }, false),
    clientVersions: async (version, head, scope) =>
      assertClientVersions(version, head, readClientClaims(version), scope),
    deployLockFree: async () => {
      const { bucket, key, region } = lockTarget();
      const result = await exec(
        'aws',
        ['s3api', 'head-object', '--bucket', bucket, '--key', key, '--region', region],
        { timeoutMs: 30_000 },
      );
      if (result.status === 0) throw new Error(`部署锁 s3://${bucket}/${key} 存在`);
      if (!/Not Found|404/u.test(result.stderr))
        throw new Error(`读取部署锁失败：${result.stderr.split('\n').at(-1)}`);
    },
    productionRuntimeStable: async () => {
      const { aws, resolved } = ecs();
      assertRuntime(serviceState(aws, resolved.primary).taskDefinition);
    },
    signing: async (platform) => {
      const target = clientTargets[platform];
      if (!target.preflightCommands) return target.preflight();
      for (const [command, args] of target.preflightCommands)
        await mustExec(command, args, { cwd: productRoot, timeoutMs: 150_000 });
    },
    previousWindowsInstaller: async (version) => {
      const { activated } = readClientClaims(version).windows;
      const base = `${clientTargets.windows.publicRoot}/${activated}/Pressay-${activated}-windows.exe`;
      for (const url of [base, `${base}.sha256`]) {
        const response = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(20_000) });
        if (!response.ok) throw new Error(`${url} 返回 ${response.status}`);
      }
    },
    kvsCapacity: (restaging) => {
      const warning = siteDeployment.assertKvsCapacity(
        sites().kvs.usage(),
        // stageSite checks the exact missing routes before writing.
        restaging ? 0 : siteDeployment.KVS_RELEASE_ESTIMATE_BYTES,
      );
      if (warning) process.stderr.write(`[前置检查] 提示：${warning}\n`);
    },
    devPorts: Object.values(devSmokePorts),
  };
}
async function preflight(stage, facts) {
  const warning = loadWarning();
  if (warning) process.stderr.write(`[前置检查] 提示：${warning}\n`);
  const report = await runPreflight(releaseChecks({ stage, ...facts }, preflightDeps(facts)));
  process.stderr.write(`${formatPreflight(report)}\n`);
  assertPreflight(report);
  return report;
}
async function prepareArtifacts(
  file,
  m,
  { stageOnly = false, screen = null, waiveFullRegression = null } = {},
) {
  if (m.state !== 'local_verified') throw new Error('prepare 需要 local_verified');
  // When the actual product acceptance is rewritten with complete access evidence from HEAD, the modification is immediately saved, and subsequent interruptions do not need to be judged again.
  if (process.platform === 'win32' && !m.scope.backend && waiveFullRegression !== null)
    throw new Error('不含后端不能申请模型回归豁免');
  if (
    screen !== null &&
    (process.platform !== 'darwin' ||
      !m.scope.backend ||
      clientPlatforms.some((k) => m.scope[k]) ||
      waiveFullRegression !== null ||
      (m.fullRegression && m.fullRegression.sha256 !== screen))
  )
    throw new Error('前置完整回归仅用于同轮 Mac 后端发布且不能豁免');
  if (checkEvidence(m)) save(file, m);
  // Before going live, run the candidate in the dev mode on the local machine first: the drift of the script and candidate behavior should be exposed before the paid regression, version number assignment, and switch to production.
  if (m.devSmoke?.head !== m.head) {
    await runDevSmoke({ logDirectory: path.join(path.dirname(file), 'dev-smoke') });
    m.devSmoke = { head: m.head, target: 'dev', passedAt: new Date().toISOString() };
    save(file, m);
  }
  if (process.platform !== 'win32' || m.scope.backend) {
    if (!m.fullRegression)
      m.fullRegression =
        screen !== null
          ? screenedFullRegression(
              m.head,
              path.join(path.dirname(file), 'full-regression-receipt.json'),
              screen,
            )
          : verifyFullRegression(
              m.head,
              path.join(path.dirname(file), 'full-regression-receipt.json'),
              undefined,
              { waiver: waiveFullRegression },
            );
    save(file, m);
    if (!m.contentRegression) {
      m.contentRegression = verifyContentRegression(
        m.head,
        path.join(path.dirname(file), 'content-regression-receipt.json'),
      );
      save(file, m);
    }
    // Onboarding practice quality (three locales) is decided by the server; it replaces the per-client
    // onboarding-quality acceptance cases and is reviewed case by case like the content regression.
    if (!m.onboardingRegression) {
      m.onboardingRegression = verifyContentRegression(
        m.head,
        path.join(path.dirname(file), 'onboarding-regression-receipt.json'),
        undefined,
        { suite: 'onboarding' },
      );
      save(file, m);
    }
    if (m.scope.backend && !m.segmentedNameRegression) {
      m.segmentedNameRegression = verifySegmentedNameRegression(
        m.head,
        path.join(path.dirname(file), 'segmented-name-regression.json'),
      );
    }
    save(file, m);
  }
  checkRegressions(m, true);
  const clients = prepareOrder.filter((p) => m.scope[p]);
  // Credentials precede any build: if signature or notarization on any platform is unavailable, the rest of the build will not be wasted.
  for (const platform of clients.filter((p) => !m[p]?.preparedAt))
    clientTargets[platform].preflight();
  for (const platform of clients) prepareClient(file, m, platform);
  const freshBackend = m.scope.backend && !m.backend;
  if (freshBackend) {
    // The release acceptance for the same clean HEAD has actually been passed by default. This evidence is reused, and the same acceptance is not run again before packaging by the deployer. If there is no evidence, the acceptance will still be run as usual.
    const reused = defaultGateReusable(m);
    // Both website builds use the same origin feed snapshot. The intermediate site only shows live installers.
    const live = readActivatedVersions();
    m.backend = withoutReleasePlatforms(() =>
      prepare('pressay', {
        skipVerify: reused,
        buildEnvironment: websiteVersionEnv(live),
      }),
    );
    m.backend.websiteVersions = live;
    m.backend.verify = reused
      ? { reused: 'releaseGates', sha256: m.releaseGates.sha256 }
      : { ran: 'default' };
    m.backend.sha256 = fileDigest(m.backend.packagePath);
    save(file, m);
  }
  // The website of the aggregated release and the Admin are uploaded during the preparation phase. Only the KVS pointers are translated during deployment.
  if (m.scope.backend) {
    verifyDownloadPages(path.join(m.backend.releaseRoot, 'apps/web'), m.backend.websiteVersions);
    for (const site of ['web', 'admin'])
      siteDeployment.stageSite(
        site,
        m.backend.manifest.releaseId,
        path.join(m.backend.releaseRoot, 'apps', site),
        sites(),
      );
  }
  if (m.scope.web) prepareWebsite(file, m, freshBackend);
  validateCandidate(m);
  // Staging never grants activation. The normal prepare pass still verifies the frozen artifacts.
  if (stageOnly) return;
  checkRegressions(m, true);
  m.releaseAcceptance = releaseAcceptance(m);
  const gates = releaseGateEvidencePath(m.head);
  m.releaseGates = { path: gates, sha256: fileDigest(gates) };
  validateLocalCI(readJSON(m.localCI.path), m.head, readJSON(gates), requiredGates(m.scope));
  save(file, m);
  transition(file, m, 'artifacts_ready', {
    releaseAcceptance: m.releaseAcceptance,
    devSmoke: m.devSmoke,
    ...(m.scope.backend ? { backend: m.backend.sha256 } : {}),
    ...(m.scope.web ? { web: m.web.sha256 } : {}),
    ...Object.fromEntries(clients.map((p) => [p, m[p].files])),
  });
}
function smoke(m) {
  run('pnpm', [...serverArgs, 'smoke:prod'], {
    env: {
      PROBE_CLIENT_VERSION: liveDesktopVersion(),
      PROBE_BASE_URL: siteOrigin(m),
      PROBE_SOCKET_URL: apiOrigin(m),
    },
    timeout: 90_000,
  });
}
function verifyProduct(m, audio, commandAudio) {
  smoke(m);
  run('pnpm', [...serverArgs, 'probe:provider-direct', path.resolve(audio)], {
    env: {
      PROBE_CLIENT_VERSION: liveDesktopVersion(),
      PROBE_BASE_URL: apiOrigin(m),
      PROBE_ACCESS_TOKEN: releaseProbeToken(m),
      PROBE_MATRIX: 'dictation,command',
      PROBE_COMMAND_AUDIO: path.resolve(commandAudio),
      PROBE_RECOVERY: '1',
    },
    timeout: 180_000,
  });
}
function assertAudio(audio, commandAudio) {
  if (!audio || !existsSync(audio))
    throw new Error('生产验证必须提供可用 PCM WAV --audio，用于口述模式与恢复探针');
  if (!commandAudio || !existsSync(commandAudio))
    throw new Error('生产验证需要 --command-audio 指令模式录音');
}
export function releaseProbeToken(m, env = process.env) {
  const file = m.rehearse ? env.DF_PRESSAY_DRILL_AUTH_PATH : env.DF_PRESSAY_PROBE_AUTH_PATH;
  if (!file || !path.isAbsolute(file)) throw new Error('未设置专用探针会话绝对路径');
  if (process.platform === 'win32') {
    if (!isPrivatePath(file)) throw new Error('探针会话必须是当前用户独占的普通文件');
  } else {
    const info = lstatSync(file);
    if (!info.isFile() || info.mode & 0o077 || info.uid !== process.getuid())
      throw new Error('探针会话必须是当前用户独占的普通文件');
  }
  const auth = readJSON(file);
  if (
    auth.origin !== apiOrigin(m) ||
    typeof auth.accessToken !== 'string' ||
    !/^[!-~]{20,}$/u.test(auth.accessToken)
  )
    throw new Error('探针会话无效或目标不匹配');
  return auth.accessToken;
}
export function assertHistoryFeedback(me) {
  const metadata = me?.feedbackCapabilities;
  if (
    metadata?.enabled !== true ||
    metadata.audio !== true ||
    !Number.isSafeInteger(metadata.maxAudioBytes) ||
    metadata.maxAudioBytes < 1
  )
    throw new Error('Production history feedback or recording storage is unavailable');
}
async function verifyLogin(m, checkFeedback = true) {
  const accessToken = releaseProbeToken(m);
  const response = await fetch(`${apiOrigin(m)}/api/v1/me`, {
    redirect: 'error',
    headers: {
      ...desktopProbeHeaders(liveDesktopVersion()),
      authorization: `Bearer ${accessToken}`,
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status !== 200) throw new Error(`生产登录会话不可用：HTTP ${response.status}`);
  if (checkFeedback) assertHistoryFeedback(await response.json());
  else await response.body?.cancel();
}
async function deployCandidate(file, m, audio, commandAudio) {
  if (m.state !== 'artifacts_ready') throw new Error('部署需要 artifacts_ready');
  assertAudio(audio, commandAudio);
  checkEvidence(m);
  if (
    fileDigest(m.backend.packagePath) !== m.backend.sha256 ||
    fileDigest(m.web.archive) !== m.web.sha256
  )
    throw new Error('已准备产物摘要改变');
  // Allow the candidate to repair an unavailable service. Validate after switching.
  await verifyLogin(m, false);
  const label = m.backend.manifest.releaseId;
  // Zero-interruption deployment: No maintenance required, no scale-down needed, no need for continuous writing of data.
  // The migration only performs expansion; failures are only reported to the code and website pointers. The database is not automatically restored.
  await deploy('pressay', {
    prepared: m.backend,
    ecs: { aws: ecs().aws },
    transaction: {
      lockId: m.lockId,
      assertPrevious: async (ctx) => {
        if (ctx.record.previous.taskDefinition !== m.rollbackTaskDefinition)
          throw new Error('现网修订与 manifest 记录的回滚目标不一致');
        assertWebsiteProjection(m);
        m.ecs = { previous: ctx.record.previous, candidate: ctx.record.candidate };
        save(file, m);
      },
      afterSwitch: async (ctx) => {
        m.snapshot = ctx.record.snapshot;
        activateBackendSites(m, siteDeployment, sites(), () => save(file, m));
        await awaitAlignedDownloads(siteOrigin(m), m.backend.websiteVersions);
      },
      afterRecovery: async (ctx) => {
        if (!m.ecs) return;
        m.snapshot = ctx.record.snapshot;
        rollbackSites(m, siteDeployment, sites());
      },
      canRollback: () =>
        ['artifacts_ready', 'backend_deployed', 'production_verified'].includes(m.state),
      onRecovered: async () => {
        // No migration, traffic switch or pointer write occurred before assertPrevious completed.
        if (!m.ecs) return;
        smoke(m);
        transition(file, m, 'rolled_back', {
          releaseId: m.rollbackRelease,
          snapshot: m.snapshot ?? null,
          dataRecovery: m.snapshot ? `manual: ${m.snapshot} 或时间点恢复` : null,
        });
      },
      verify: async (ctx) => {
        assertRuntime(ctx.record.candidate);
        await verifyLogin(m);
        transition(file, m, 'backend_deployed', {
          releaseId: label,
          taskDefinition: ctx.record.candidate,
          image: ctx.record.image.digest,
          snapshot: m.snapshot ?? null,
        });
        verifyProduct(m, audio, commandAudio);
        transition(file, m, 'production_verified', {
          runtimeHead: m.head,
          smoke: 'passed',
          providerDirect: ['dictation', 'command'],
          commandExecution: 'passed',
          recovery: 'passed',
        });
      },
      commit: async () => publishAndObserve(file, m),
    },
  });
}
/** Release only to the client and website without switching the backend: Use the same deployment lock to activate or switch to the website after performing the same set of production verifications on the unchanged live backend. */
async function releaseClients(file, m, audio, commandAudio) {
  if (m.state !== 'artifacts_ready') throw new Error('不切换后端的发布需要 artifacts_ready');
  assertAudio(audio, commandAudio);
  checkEvidence(m);
  if (m.scope.web && fileDigest(m.web.archive) !== m.web.sha256)
    throw new Error('已准备官网摘要改变');
  await verifyLogin(m);
  const releaseLock = acquireLock(ecs().aws, lockTarget(), {
    lockId: m.lockId,
    ref: m.head,
    releaseId: m.production.releaseId,
    startedAt: new Date().toISOString(),
  });
  try {
    assertRuntime(m.production.taskDefinition);
    verifyProduct(m, audio, commandAudio);
    assertWebsiteProjection(m);
    transition(file, m, 'production_verified', {
      runtimeHead: m.production.gitRef,
      releaseId: m.production.releaseId,
      backend: 'unchanged',
      smoke: 'passed',
      providerDirect: ['dictation', 'command'],
      commandExecution: 'passed',
      recovery: 'passed',
    });
  } catch (error) {
    // No switch to the live network before activation; release the lock to rerun.
    releaseLock();
    throw error;
  }
  await publishAndObserve(file, m);
  releaseLock();
}
async function publishAndObserve(file, m) {
  const clients = scoped(m).length > 0;
  if (clients && ['production_verified', 'activation_started'].includes(m.state))
    activateClients(file, m);
  // No client activation available on the website; switch directly to the website after production validation.
  if (m.state === (clients ? 'clients_activated' : 'production_verified') && m.scope.web) {
    assertWebsiteProjection(m);
    const previous = activateWebsite(m, siteDeployment, sites(), () => save(file, m));
    await awaitAlignedDownloads(siteOrigin(m), m.web.versions);
    transition(file, m, 'web_published', {
      releaseId: m.web.releaseId,
      previous: previous ?? 'none',
      sha256: m.web.sha256,
    });
  }
  if (m.state !== (m.scope.web ? 'web_published' : 'clients_activated'))
    throw new Error('官网切换阶段不允许继续');
  // The client is now activated externally, and only forward improvements are allowed.
  smoke(m);
  const runtime = m.scope.backend ? m.ecs.candidate : m.production.taskDefinition;
  const until = Date.now() + m.observationSeconds * 1000;
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(15_000, until - Date.now())));
    assertRuntime(runtime);
  }
  smoke(m);
  for (const platform of scoped(m)) verifyClientPublic(m, platform, true);
  transition(file, m, 'observed', {
    seconds: m.observationSeconds,
    health: 'passed',
    publicDownloads: 'passed',
  });
  if (m.scope.web || m.scope.backend) pruneRoutesAfterRelease(m);
}
/**
 * After observing and passing the validation, the old website route collection is cleaned up to free up KVS space for the next release.
 * Failure only alerts: This release has been successful, the next capacity access check will be conducted.
 */
function pruneRoutesAfterRelease(m) {
  try {
    const keep = [m.web?.previous, m.site?.web].filter(Boolean);
    const result = siteDeployment.pruneSiteRoutes(sites(), { keep });
    process.stderr.write(
      `[KVS 清理] 删除 ${result.releases.length} 个旧官网 release 的 ${result.deleted} 条路由键；` +
        `用量 ${result.before.size} → ${result.after.size} 字节\n`,
    );
  } catch (error) {
    process.stderr.write(
      `[KVS 清理] 失败（发布不受影响，按 Runbook「KVS 容量」手工清理）：${error.message}\n`,
    );
  }
}
/**
 * Manual recovery after interruption is synchronized with transaction rollback: Old revisions roll back according to the original number of tasks → Website and Admin pointers are reset.
 * Database unchanged: Migration is backward compatible, and old revisions will continue to serve on the new schema. Restoring data using a snapshot is an incident process.
 */
function recoverInterrupted(m) {
  if (!m.ecs) throw new Error('事务尚未登记回滚目标，现网未被切换，释放部署锁后重跑 run');
  const { aws, resolved } = ecs();
  rollService(aws, resolved.primary, {
    taskDefinition: m.ecs.previous.taskDefinition,
    desiredCount: m.ecs.previous.desiredCount,
  });
  rollbackSites(m, siteDeployment, sites());
}
export async function runRelease(args) {
  // The regression and production probe are started using tsx: The sub-processes of the entire transaction share a temporary directory that does not exceed the socket path limit.
  ensureSocketSafeTemporaryDirectory();
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      scope: { type: 'string' },
      authorization: { type: 'string' },
      rehearsal: { type: 'string' },
      observe: { type: 'string' },
      audio: { type: 'string' },
      'command-audio': { type: 'string' },
      'rehearse-site': { type: 'string' },
      'rehearse-api': { type: 'string' },
      'waive-full-regression': { type: 'string' },
      'refresh-from': { type: 'string' },
      'stage-only': { type: 'boolean' },
      'screen-sha256': { type: 'string' },
    },
  });
  const [action, filename] = positionals;
  if (values['screen-sha256'] !== undefined && (action !== 'prepare' || !values['stage-only']))
    throw new Error('--screen-sha256 requires prepare --stage-only');
  if (values['stage-only'] && action !== 'prepare')
    throw new Error('--stage-only requires prepare');
  if (values['refresh-from'] !== undefined && (action !== 'init' || !values['refresh-from']))
    throw new Error('--refresh-from 仅用于 init 且需要旧清单路径');
  if (action === 'preflight' && (values.scope || filename) && positionals.length <= 2) {
    // Individual pre-check: Check before a long task starts. --scope is used before init, and the manifest is checked according to its scope and stage.
    await configureSiteDeployment();
    let m = null;
    if (filename) {
      const file = path.resolve(filename);
      const unlock = lockManifest(file);
      try {
        m = loadManifest(file);
      } finally {
        unlock();
      }
    }
    if (m) assertDeploymentFingerprint(m);
    const stage = !m ? 'init' : m.state === 'local_verified' ? 'prepare' : 'run';
    await preflight(stage, {
      scope: m?.scope ?? releaseScope(values.scope),
      version: m?.version ?? candidateVersion(releaseScope(values.scope)),
      ...identity(),
      manifest: m ?? undefined,
      rehearse: m?.rehearse ?? rehearseOrigins(values) ?? undefined,
      audio: values.audio,
      commandAudio: values['command-audio'],
    });
    return;
  }
  if (
    !['init', 'prepare', 'run', 'resume', 'recover', 'status'].includes(action) ||
    !filename ||
    positionals.length !== 2
  ) {
    throw new Error(
      '用法：pnpm deploy:run init|prepare|run|resume|recover|status <manifest.json>；init 要求 --scope --authorization，含后端时另要求 --rehearsal，切换 DNS 前演练另给 --rehearse-site --rehearse-api；run 要求 --audio --command-audio；preflight --scope <范围> 或 preflight <manifest.json> 只做前置检查',
    );
  }
  if (action !== 'status') await configureSiteDeployment();
  const file = path.resolve(filename);
  mkdirSync(path.dirname(file), { recursive: true });
  const unlock = lockManifest(file);
  try {
    // Prechecks are performed before any long tasks: check once before init builds the manifest, once before prepare builds, and once before run switching. Proceed only if all checks pass.
    if (action === 'init' && values.scope) {
      await preflight('init', {
        scope: releaseScope(values.scope),
        version: candidateVersion(releaseScope(values.scope)),
        ...identity(),
        rehearse: rehearseOrigins(values) ?? undefined,
      });
    }
    const m = action === 'init' ? initialize(file, values) : loadManifest(file);
    if (action !== 'status') assertDeploymentFingerprint(m);
    if (action === 'prepare' || action === 'run') {
      await preflight(action, {
        scope: m.scope,
        version: m.version,
        ...identity(),
        manifest: m,
        rehearse: m.rehearse,
        audio: values.audio,
        commandAudio: values['command-audio'],
      });
    }
    // The public network verification of drill transactions (including installation package feed and download page) is conducted through the drill entry point, which is uniformly read by the storage side.
    if (m.rehearse) process.env.DF_PRESSAY_PUBLIC_ORIGIN = m.rehearse.site;
    if (process.platform === 'win32')
      process.env.DF_PRESSAY_RELEASE_BACKEND = m.scope.backend ? '1' : '0';
    process.env.DF_PRESSAY_RELEASE_PLATFORMS =
      [...clientPlatforms, 'ios'].filter((platform) => m.scope[platform]).join(',') || 'none';
    if (values['waive-full-regression'] !== undefined && action !== 'prepare')
      throw new Error('--waive-full-regression 只用于 prepare');
    if (action === 'prepare')
      await prepareArtifacts(file, m, {
        stageOnly: values['stage-only'],
        screen: values['screen-sha256'] ?? null,
        waiveFullRegression: values['waive-full-regression'] ?? null,
      });
    if (action === 'run') {
      if (m.state !== 'artifacts_ready' || m.ecs)
        throw new Error('Check the existing deployment before retrying');
      m.lockId = randomUUID();
      save(file, m);
      if (m.scope.backend) await deployCandidate(file, m, values.audio, values['command-audio']);
      else await releaseClients(file, m, values.audio, values['command-audio']);
    }
    if (action === 'recover') {
      if (!m.scope.backend)
        throw new Error('仅客户端发布在激活前没有生产切换，释放部署锁后直接重跑 run');
      if (!['artifacts_ready', 'backend_deployed', 'production_verified'].includes(m.state))
        throw new Error('激活开始后禁止自动退库');
      assertPreviousFeeds(m);
      const releaseLock = resumeLock(ecs().aws, lockTarget(), m);
      recoverInterrupted(m);
      smoke(m);
      transition(file, m, 'rolled_back', {
        releaseId: m.rollbackRelease,
        snapshot: m.snapshot ?? null,
        interrupted: true,
        dataRecovery: m.snapshot ? `manual: ${m.snapshot} 或时间点恢复` : null,
      });
      releaseLock();
    }
    if (action === 'resume') {
      const resumable = [
        'activation_started',
        'clients_activated',
        'web_published',
        ...(m.scope.backend ? [] : ['production_verified']),
      ];
      if (!resumable.includes(m.state) || !m.production_verified_at)
        throw new Error('只能恢复已经通过生产验证的同一事务');
      checkEvidence(m);
      assertRuntime(m.scope.backend ? m.ecs.candidate : m.production.taskDefinition);
      const releaseLock = resumeLock(ecs().aws, lockTarget(), m);
      await publishAndObserve(file, m);
      releaseLock();
    }
    console.log(
      JSON.stringify(
        { manifest: file, head: m.head, version: m.version, scope: m.scope, state: m.state },
        null,
        2,
      ),
    );
  } finally {
    unlock();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runRelease(process.argv.slice(2));
}
