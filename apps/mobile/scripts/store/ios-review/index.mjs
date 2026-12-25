import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installFrameworkSymbols, verifyFrameworks } from './frameworks.mjs';

const directory = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(directory, '../../..');
const repoRoot = path.resolve(appRoot, '../..');
const hash = (content) => createHash('sha256').update(content).digest('hex');
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
export const sourceUrls = {
  guidelines: 'https://developer.apple.com/app-store/review/guidelines/',
  agreements: 'https://developer.apple.com/support/terms/',
  requirements: 'https://developer.apple.com/news/upcoming-requirements/',
  submitting: 'https://developer.apple.com/app-store/submitting/',
  privacy: 'https://developer.apple.com/app-store/user-privacy-and-data-use/',
  sdk: 'https://developer.apple.com/support/third-party-SDK-requirements/',
  export:
    'https://developer.apple.com/help/app-store-connect/manage-app-information/overview-of-export-compliance/',
  trader:
    'https://developer.apple.com/help/app-store-connect/manage-compliance-information/manage-european-union-digital-services-act-trader-requirements/',
};
export const supplementalIds = [
  'before-submit',
  'agreements',
  'toolchain',
  'sdk',
  'export',
  'territories',
];
export const submissionIds = [
  'physical-device',
  'rejection-history',
  'app-privacy',
  'commercial',
  'review-access',
  'release-authorization',
];

export function parseOfficialPage(html) {
  const scratch = mkdtempSync(path.join(tmpdir(), 'pressay-apple-policy-'));
  try {
    const input = path.join(scratch, 'official.html');
    writeFileSync(input, html);
    return JSON.parse(
      execFileSync('python3', [path.join(directory, 'sources.py'), input], {
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        timeout: 10_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export async function readOfficialSources(fetcher = fetch) {
  const sources = {};
  let ids;
  await Promise.all(
    Object.entries(sourceUrls).map(async ([key, url]) => {
      const response = await fetcher(url, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok)
        throw new Error(`无法读取 Apple ${key}（${response.status}），停止 iOS 发布`);
      const page = parseOfficialPage(await response.text());
      sources[key] = { url, sha256: hash(page.text) };
      if (key === 'guidelines') {
        if (
          ![
            'before-you-submit',
            'safety',
            'performance',
            'business',
            'design',
            'legal',
            'after-you-submit',
          ].every((section) => page.sections.includes(section))
        )
          throw new Error('Apple 审核准则正文不完整');
        ids = page.ids;
      }
    }),
  );
  if (!ids?.includes('2.5.1') || !ids.includes('4.4.1') || !ids.includes('5.1.1')) {
    throw new Error('Apple 编号解析不完整，停止 iOS 发布');
  }
  return { sources, ids };
}

function walk(root) {
  return readdirSync(root)
    .sort()
    .flatMap((name) => {
      const file = path.join(root, name);
      return lstatSync(file).isDirectory() ? walk(file) : [file];
    });
}

// Rejection of regression and non-public interfaces currently explicitly relied upon; this is an additional deterministic block, without claiming to exhaust all private APIs.
// The fourth column indicates the date when the responsible person accepted the risks in writing: The risks are still reported item by item, but have been downgraded to risk alerts without blocking.
// For registration, please refer to the product behavior. Unregistered non-public interfaces will continue to be blocked.
export const ACCEPTED_RISK = '负责人 hekang 于 2026-11-28 书面接受风险，命中仍提示，不阻断';
const forbidden = [
  [
    '2.5.1',
    /LSApplicationWorkspace|openApplicationWithBundleID/u,
    '引用已知非公开应用管理接口，违反公开 API 限制',
  ],
  [
    '2.5.1',
    /AVPictureInPicturePlatformAdapter|pictureInPictureProxyContentType:|_proxyControlsStyle|setControlsStyle:/u,
    '引用非公开 PiP 接口，违反公开 API 限制；此结论不表示 Apple 已针对本 PiP 拒审',
    ACCEPTED_RISK,
  ],
  [
    '2.5.1',
    /_UIKeyboardArbiterClient|_UIKeyboardChangedInformation/u,
    '引用非公开键盘仲裁接口，违反公开 API 限制',
    ACCEPTED_RISK,
  ],
];
export function scanText(text, file, keyboard = false) {
  const findings = forbidden
    .filter(([, pattern]) => pattern.test(text))
    .map(([id, , reason, accepted]) =>
      accepted
        ? { id, status: 'risk', file, reason: `${reason}；${accepted}` }
        : { id, status: 'violation', file, reason },
    );
  if (/\bPictureInPictureStandby\b/u.test(text) && /\bAVPictureInPictureController\b/u.test(text)) {
    findings.push({
      id: '2.5.4',
      status: 'risk',
      file,
      reason:
        '极小或不可见 PiP 用于采音承载，其可见性与后台用途尚无 Apple 个案结论；保留功能并提示风险',
    });
  }
  if (keyboard && /pressay:\/\/(?:standby-recovery|keyboards)/u.test(text)) {
    const launchesApp =
      /application\.open\s*\(\s*url\b|current\.perform\s*\(\s*legacy\s*,\s*with:\s*url\b/u.test(
        text,
      );
    findings.push({
      id: '4.4.1',
      status: 'risk',
      file,
      reason: launchesApp
        ? `命中现有键盘打开主 App 的实际调用，4.4.1 禁止键盘打开设置以外的 App；${ACCEPTED_RISK}`
        : '仅发现主 App URL 字符串，尚不足以确认实际跳转；需核对调用路径',
    });
  }
  return findings;
}

export function enforceFindings(findings, warn = console.warn) {
  if (findings.some((item) => !['risk', 'violation'].includes(item.status)))
    throw new Error('iOS 发现未完成分类，停止检查');
  const risks = findings.filter((item) => item.status === 'risk');
  for (const item of risks) warn(`[iOS 风险提示] ${item.id}: ${item.file} — ${item.reason}`);
  const violations = findings.filter((item) => item.status === 'violation');
  if (violations.length)
    throw new Error(
      `iOS 明确条款不符合，停止发布：\n${violations
        .map((item) => `${item.id}: ${item.file} — ${item.reason}`)
        .join('\n')}`,
    );
  return risks;
}

export function scanSources(root = appRoot, warn = console.warn) {
  const folders = ['ios/PressayMobile', 'ios/PressayKeyboard', 'ios/Shared'];
  const findings = folders.flatMap((folder) => {
    const target = path.join(root, folder);
    if (!existsSync(target)) throw new Error(`缺少 iOS 源码目录 ${folder}`);
    return walk(target)
      .filter((file) => /\.(swift|m|mm|h)$/u.test(file))
      .flatMap((file) =>
        scanText(
          readFileSync(file, 'utf8'),
          path.relative(root, file),
          folder.endsWith('PressayKeyboard'),
        ),
      );
  });
  return enforceFindings(findings, warn);
}

export function assertRows(rows, expected, base, label, allowAssessment = true) {
  if (
    !Array.isArray(rows) ||
    rows.length !== expected.length ||
    new Set(rows.map((row) => row.id)).size !== expected.length ||
    rows.some((row) => !expected.includes(row.id))
  )
    throw new Error(`${label}条款覆盖不完整或重复`);
  for (const row of rows) {
    if (row.status === 'violation')
      throw new Error(`${label} ${row.id} 明确违反条款，停止发布：${row.reason}`);
    if (
      !(allowAssessment ? ['pass', 'not-applicable', 'risk'] : ['pass']).includes(row.status) ||
      typeof row.reason !== 'string' ||
      row.reason.trim().length < 12
    ) {
      throw new Error(`${label} ${row.id} 未通过或缺少判断说明`);
    }
    if (!Array.isArray(row.evidence) || !row.evidence.length)
      throw new Error(`${label} ${row.id} 缺少证据`);
    for (const reference of row.evidence) {
      if (typeof reference !== 'string' || path.isAbsolute(reference))
        throw new Error('证据须为记录目录内相对路径');
      const file = realpathSync(path.resolve(base, reference));
      if (
        !file.startsWith(`${realpathSync(base)}${path.sep}`) ||
        !lstatSync(file).isFile() ||
        !lstatSync(file).size
      ) {
        throw new Error(`${label} ${row.id} 证据无效`);
      }
    }
  }
  return rows
    .filter((row) => row.status === 'risk')
    .map((row) => ({ id: row.id, status: 'risk', file: label, reason: row.reason }));
}

export function assertReport(report, { head, config, official, stage, base, archiveDigest }) {
  if (
    report.schema !== 1 ||
    report.head !== head ||
    report.appId !== config.appId ||
    report.version !== config.version ||
    report.build !== config.build ||
    !report.reviewer?.trim()
  ) {
    throw new Error('iOS 检查记录不属于当前候选或缺少检查人');
  }
  const checkedAt = Date.parse(report.checkedAt);
  if (
    !Number.isFinite(checkedAt) ||
    checkedAt > Date.now() ||
    Date.now() - checkedAt > 24 * 60 * 60 * 1000
  ) {
    throw new Error('iOS 检查记录超过 24 小时或检查时间无效，重新核对');
  }
  for (const [key, source] of Object.entries(official.sources)) {
    if (report.sources?.[key]?.url !== source.url || report.sources[key].sha256 !== source.sha256) {
      throw new Error(`Apple ${key} 条款变化或缺少核对，重新生成并检查全部记录`);
    }
  }
  const risks = [
    ...assertRows(report.guidelines, official.ids, base, '审核准则'),
    ...assertRows(report.supplemental, supplementalIds, base, '补充要求'),
  ];
  if (stage === 'submit') {
    if (report.archiveDigest !== archiveDigest)
      throw new Error('正式审核证据与当前 Archive 不一致');
    assertRows(report.submission, submissionIds, base, '正式审核', false);
  }
  return risks;
}

export function assertRejectedItems(items, versionId, report, base) {
  for (const item of items.filter((value) => value.attributes.state === 'REJECTED')) {
    if (item.relationships.appStoreVersion?.data?.id !== versionId) {
      throw new Error(`被拒条目 ${item.id} 不属于当前版本，禁止自动解决`);
    }
    const rows = report.resolvedItems?.filter((row) => row.id === item.id);
    if (rows?.length !== 1 || !rows[0].guideline?.trim())
      throw new Error(`被拒条目 ${item.id} 缺少修复记录`);
    assertRows(rows, [item.id], base, '拒审修复', false);
  }
}

export function digestArchive(application) {
  const digest = createHash('sha256');
  for (const file of walk(application)) {
    const stat = lstatSync(file);
    if (
      stat.isSymbolicLink() &&
      !realpathSync(file).startsWith(`${realpathSync(application)}${path.sep}`)
    ) {
      throw new Error('Archive 符号链接越出 App，不能证明交付内容');
    }
    digest.update(`${path.relative(application, file)}\0${stat.mode}\0`);
    digest.update(stat.isSymbolicLink() ? readlinkSync(file) : readFileSync(file));
    digest.update('\0');
  }
  return digest.digest('hex');
}

function archiveRoot(config) {
  return path.join(
    repoRoot,
    'artifacts/mobile/ios',
    `Pressay-${config.version}-${config.build}.xcarchive`,
  );
}

function applicationInArchive(config) {
  const applications = path.join(archiveRoot(config), 'Products/Applications');
  const apps = readdirSync(applications).filter((name) => name.endsWith('.app'));
  if (apps.length !== 1) throw new Error('Archive 必须恰有一个主 App');
  return path.join(applications, apps[0]);
}

function plist(file) {
  return JSON.parse(
    execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }),
  );
}

export function checkArchive(config, head) {
  // The app name of Archive shall be based on the actual PRODUCT_NAME of the signed project, and no guesswork will be used for the path.
  const application = applicationInArchive(config);
  const archiveDigest = digestArchive(application);
  const provenance = json(path.join(archiveRoot(config), 'ios-review-provenance.json'));
  if (provenance.head !== head || provenance.digest !== archiveDigest) {
    throw new Error('Archive 不属于当前干净 HEAD 或内容已变更，重新归档');
  }
  verifyFrameworks(archiveRoot(config), application);
  const identity = readFileSync(path.join(appRoot, 'ios/Config/Pressay.xcconfig'), 'utf8').match(
    /^DF_BUNDLE_PREFIX\s*=\s*(\S+)/mu,
  )?.[1];
  if (!identity) throw new Error('缺少 iOS 身份定义');
  const bundles = [
    application,
    ...readdirSync(path.join(application, 'PlugIns')).map((name) =>
      path.join(application, 'PlugIns', name),
    ),
  ];
  if (bundles.length !== 2) throw new Error('Archive 必须包含唯一键盘扩展');
  for (const bundle of bundles) {
    const info = plist(path.join(bundle, 'Info.plist'));
    if (info.CFBundleIdentifier !== (bundle === application ? identity : `${identity}.keyboard`)) {
      throw new Error('Archive App / 扩展身份不属于 Pressay');
    }
    if (
      info.CFBundleShortVersionString !== config.version ||
      info.CFBundleVersion !== config.build ||
      !existsSync(path.join(bundle, 'PrivacyInfo.xcprivacy'))
    )
      throw new Error('Archive 版本或隐私清单不完整');
  }
  const findings = [];
  let binaries = 0;
  for (const file of walk(application).filter((file) => !lstatSync(file).isSymbolicLink())) {
    const type = execFileSync('file', ['-b', file], { encoding: 'utf8' });
    if (!type.includes('Mach-O')) continue;
    binaries += 1;
    const strings = execFileSync('strings', ['-a', file], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    findings.push(
      ...scanText(strings, path.relative(application, file), file.includes('/PlugIns/')),
    );
  }
  if (binaries < 2) throw new Error('Archive 缺少主 App / 扩展二进制');
  enforceFindings(findings);
  return archiveDigest;
}

function candidate() {
  const git = (args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  if (git(['status', '--porcelain'])) throw new Error('iOS 条款检查要求干净候选 HEAD');
  const config = json(path.join(appRoot, 'store/app-store/config.json'));
  if (process.env.PRESSAY_STORE_BUILD && process.env.PRESSAY_STORE_BUILD !== config.build) {
    throw new Error('构建号覆盖不属于冻结候选，先更新配置并提交');
  }
  return { head: git(['rev-parse', 'HEAD']), config };
}

export const beginIosArchive = candidate;

/** Only archives are recorded when the build is successful and the HEAD remains unchanged throughout; uploading does not support older packages that do not conform to the version requirements. */
export async function completeIosArchive(started) {
  const archive = archiveRoot(started.config);
  const application = applicationInArchive(started.config);
  await installFrameworkSymbols(archive);
  verifyFrameworks(archive, application);
  const current = candidate();
  if (current.head !== started.head) throw new Error('归档期间候选 HEAD 变化');
  writeFileSync(
    path.join(archive, 'ios-review-provenance.json'),
    `${JSON.stringify({ head: current.head, digest: digestArchive(application) })}\n`,
  );
}

export async function runIosReviewGate(stage) {
  if (!['source', 'upload', 'submit'].includes(stage)) throw new Error('未知 iOS 条款检查阶段');
  scanSources();
  const { head, config } = candidate();
  const reportPath = process.env.PRESSAY_IOS_REVIEW_REPORT;
  if (!reportPath) throw new Error('缺少 PRESSAY_IOS_REVIEW_REPORT，先生成并完成 iOS 条款检查');
  const report = json(reportPath);
  const official = await readOfficialSources();
  const archiveDigest = stage === 'source' ? undefined : checkArchive(config, head);
  const risks = assertReport(report, {
    head,
    config,
    official,
    stage,
    base: path.dirname(path.resolve(reportPath)),
    archiveDigest,
  });
  enforceFindings(risks);
  console.log(
    `iOS 条款检查完成，允许继续（风险另见提示）：${stage}，${official.ids.length} 条编号，${head}，build ${config.build}`,
  );
  return { report, base: path.dirname(path.resolve(reportPath)) };
}

async function cli() {
  const args = process.argv.slice(2);
  if (args[0] === '--') args.shift();
  const [command, target] = args;
  if (command === 'template') {
    if (!target) throw new Error('用法：index.mjs template <Git 外检查记录.json>');
    const { head, config } = candidate();
    const official = await readOfficialSources();
    const rows = (ids) => ids.map((id) => ({ id, status: 'pending', reason: '', evidence: [] }));
    writeFileSync(
      target,
      `${JSON.stringify(
        {
          schema: 1,
          head,
          appId: config.appId,
          version: config.version,
          build: config.build,
          reviewer: '',
          checkedAt: '',
          sources: official.sources,
          guidelines: rows(official.ids),
          supplemental: rows(supplementalIds),
          submission: rows(submissionIds),
          archiveDigest: '',
          resolvedItems: [],
        },
        null,
        2,
      )}\n`,
      { flag: 'wx' },
    );
    console.log(`已生成待检查记录：${target}`);
  } else if (command === 'archive-digest') {
    const { head, config } = candidate();
    console.log(checkArchive(config, head));
  } else await runIosReviewGate(command);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await cli();
}
