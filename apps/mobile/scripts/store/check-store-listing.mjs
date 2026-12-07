#!/usr/bin/env node
// Store listing check (acceptance theme S): screenshot specification, trilingual copy, version and build,
// privacy answers against the Privacy Manifest, age rating and review information.
// Static and offline. Each issue found blocks the release; the same check runs before an iOS or Android
// release is prepared and again before screenshots are uploaded, so problems surface before the store does.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Store screenshot locale → App Store locale file and Google Play locale directory. */
export const STORE_LOCALES = {
  'en-US': { appStore: 'en-US', play: 'en-US' },
  'zh-Hans': { appStore: 'zh-Hans', play: 'zh-CN' },
  'zh-Hant': { appStore: 'zh-Hant', play: 'zh-TW' },
};
/** Eight screenshots per locale, in this order; the file name prefix is the display order. */
export const SCREENSHOT_SCENES = [
  'slogan',
  'speed',
  'filler',
  'format',
  'write',
  'translate',
  'anyApp',
  'privacy',
];
export const SCREENSHOT_SIZES = {
  appStore: { width: 1284, height: 2778 },
  play: { width: 1440, height: 2560 },
  playFeatureGraphic: { width: 1024, height: 500 },
  playIcon: { width: 512, height: 512 },
};
/** Character limits of each store field (Unicode code points). */
export const TEXT_LIMITS = {
  appStore: {
    name: 30,
    subtitle: 30,
    keywords: 100,
    promotionalText: 170,
    description: 4000,
  },
  play: { title: 30, shortDescription: 80, fullDescription: 4000 },
};
const APP_STORE_TEXT_FIELDS = [
  'name',
  'subtitle',
  'description',
  'keywords',
  'promotionalText',
  'privacyPolicyUrl',
  'marketingUrl',
  'supportUrl',
];
const PLAY_TEXT_FIELDS = ['title', 'shortDescription', 'fullDescription'];
/** App Store Connect data types and purposes → Privacy Manifest keys. */
const PRIVACY_TYPES = {
  EMAIL_ADDRESS: 'NSPrivacyCollectedDataTypeEmailAddress',
  USER_ID: 'NSPrivacyCollectedDataTypeUserID',
  AUDIO_DATA: 'NSPrivacyCollectedDataTypeAudioData',
  OTHER_USER_CONTENT: 'NSPrivacyCollectedDataTypeOtherUserContent',
  OTHER_USAGE_DATA: 'NSPrivacyCollectedDataTypeOtherUsageData',
  CUSTOMER_SUPPORT: 'NSPrivacyCollectedDataTypeCustomerSupport',
  CRASH_DATA: 'NSPrivacyCollectedDataTypeCrashData',
  PERFORMANCE_DATA: 'NSPrivacyCollectedDataTypePerformanceData',
  PURCHASE_HISTORY: 'NSPrivacyCollectedDataTypePurchaseHistory',
  PRODUCT_INTERACTION: 'NSPrivacyCollectedDataTypeProductInteraction',
};
const PRIVACY_PURPOSES = {
  APP_FUNCTIONALITY: 'NSPrivacyCollectedDataTypePurposeAppFunctionality',
  ANALYTICS: 'NSPrivacyCollectedDataTypePurposeAnalytics',
  PRODUCT_PERSONALIZATION: 'NSPrivacyCollectedDataTypePurposeProductPersonalization',
  DEVELOPERS_ADVERTISING: 'NSPrivacyCollectedDataTypePurposeDeveloperAdvertising',
  THIRD_PARTY_ADVERTISING: 'NSPrivacyCollectedDataTypePurposeThirdPartyAdvertising',
  OTHER_PURPOSES: 'NSPrivacyCollectedDataTypePurposeOther',
};
const PRIVACY_MANIFESTS = ['ios/PressayMobile/PrivacyInfo.xcprivacy'];
const REVIEW_FIELDS = [
  'contact.firstName',
  'contact.lastName',
  'contact.phoneEnv',
  'contact.email',
];

const length = (text) => [...text].length;
const readJson = (root, file) => JSON.parse(readFileSync(path.join(root, file), 'utf8'));

/** Width, height and alpha of a PNG from its header chunks; `null` when the file is not a PNG. */
export function pngInfo(bytes) {
  const signature = '89504e470d0a1a0a';
  if (bytes.length < 33 || bytes.subarray(0, 8).toString('hex') !== signature) return null;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const colorType = bytes[25];
  let alpha = colorType === 4 || colorType === 6;
  // A tRNS chunk adds transparency to grayscale, truecolor and palette images.
  for (let offset = 8; offset + 8 <= bytes.length; ) {
    const size = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString('latin1');
    if (type === 'tRNS') alpha = true;
    if (type === 'IDAT' || type === 'IEND') break;
    offset += size + 12;
  }
  return { width, height, alpha };
}

function checkImage(issues, file, { width, height }) {
  if (!existsSync(file)) return issues.push(`S1 缺少截图：${file}`);
  const info = pngInfo(readFileSync(file));
  if (!info) return issues.push(`S1 不是 PNG：${file}`);
  if (info.width !== width || info.height !== height)
    issues.push(`S1 尺寸应为 ${width}×${height}，实为 ${info.width}×${info.height}：${file}`);
  if (info.alpha) issues.push(`S1 不得带 alpha：${file}`);
}

/** S1: the screenshot plan is trilingual, eight per locale, in scene order, with file names matching that order. */
function checkScreenshotPlan(issues, root) {
  const plan = readJson(root, 'store/app-store/screenshots.json');
  const locales = Object.keys(plan);
  if (locales.join() !== Object.keys(STORE_LOCALES).join())
    issues.push(
      `S1 截图语言应为 ${Object.keys(STORE_LOCALES).join('、')}，实为 ${locales.join('、')}`,
    );
  for (const [locale, entry] of Object.entries(plan)) {
    const shots = entry.shots ?? [];
    const scenes = shots.map((shot) => shot.scene);
    if (scenes.join() !== SCREENSHOT_SCENES.join())
      issues.push(
        `S1 ${locale} 截图场景与顺序应为 ${SCREENSHOT_SCENES.join('、')}，实为 ${scenes.join('、')}`,
      );
    shots.forEach((shot, index) => {
      if (!new RegExp(`^0${index + 1}-[a-z-]+\\.png$`, 'u').test(shot.file ?? ''))
        issues.push(`S1 ${locale} 第 ${index + 1} 张文件名须以 0${index + 1}- 开头：${shot.file}`);
      if (typeof shot.title !== 'string' || !shot.title.trim())
        issues.push(`S1 ${locale} ${shot.file} 缺少标题`);
      else if (shot.title.split('\n').length > 2)
        issues.push(`S1 ${locale} ${shot.file} 标题超过两行`);
    });
  }
  return plan;
}

/** S1 on rendered files: present only when a screenshot directory is given (generation output or upload source). */
function checkScreenshotFiles(issues, plan, { appStore, play }) {
  for (const [locale, entry] of Object.entries(plan)) {
    const map = STORE_LOCALES[locale];
    if (!map) continue;
    for (const shot of entry.shots ?? []) {
      if (appStore)
        checkImage(issues, path.join(appStore, map.appStore, shot.file), SCREENSHOT_SIZES.appStore);
      if (play) checkImage(issues, path.join(play, map.play, shot.file), SCREENSHOT_SIZES.play);
    }
    if (play)
      checkImage(
        issues,
        path.join(play, map.play, 'feature-graphic.png'),
        SCREENSHOT_SIZES.playFeatureGraphic,
      );
  }
  if (play) checkImage(issues, path.join(play, 'icon-512.png'), SCREENSHOT_SIZES.playIcon);
}

function checkText(issues, store, locale, values, fields, limits) {
  for (const field of fields) {
    const value = values[field];
    if (typeof value !== 'string' || !value.trim()) {
      issues.push(`S3 ${store} ${locale} 缺少 ${field}`);
      continue;
    }
    if (limits[field] && length(value) > limits[field])
      issues.push(`S3 ${store} ${locale} ${field} 超过 ${limits[field]} 字符（${length(value)}）`);
  }
  const extra = Object.keys(values).filter((key) => !fields.includes(key));
  if (extra.length) issues.push(`S3 ${store} ${locale} 有未登记字段：${extra.join('、')}`);
}

/** S3: copy is complete in all three locales, within store limits, and links point at the locale's own pages. */
function checkCopy(issues, root) {
  for (const { appStore, play } of Object.values(STORE_LOCALES)) {
    const ios = readJson(root, `store/app-store/${appStore}.json`);
    checkText(issues, 'App Store', appStore, ios, APP_STORE_TEXT_FIELDS, TEXT_LIMITS.appStore);
    if (typeof ios.keywords === 'string' && /,\s|\s,/u.test(ios.keywords))
      issues.push(`S3 App Store ${appStore} 关键词逗号两侧不得有空格`);
    const segment = appStore.toLowerCase();
    if (
      typeof ios.privacyPolicyUrl === 'string' &&
      !ios.privacyPolicyUrl.includes(`/${segment === 'en-us' ? 'en' : segment}/`)
    )
      issues.push(`S3 App Store ${appStore} 隐私政策链接未指向同语言页面：${ios.privacyPolicyUrl}`);
    const android = readJson(root, `store/play-store/${play}.json`);
    checkText(issues, 'Google Play', play, android, PLAY_TEXT_FIELDS, TEXT_LIMITS.play);
    if (
      android.fullDescription !== undefined &&
      ios.description !== undefined &&
      android.fullDescription !== ios.description
    )
      issues.push(`S3 ${appStore} 的 App Store 描述与 Google Play ${play} 完整描述不一致`);
  }
}

/** S4: one version and build across the store record, the package, Xcode and Gradle. */
function checkVersion(issues, root) {
  const config = readJson(root, 'store/app-store/config.json');
  const pkg = readJson(root, 'package.json');
  if (!/^\d+\.\d+\.\d+$/u.test(config.version ?? ''))
    issues.push(`S4 App Store 版本号格式不合法：${config.version}`);
  if (!/^\d+$/u.test(config.build ?? ''))
    issues.push(`S4 App Store build 必须是纯数字：${config.build}`);
  if (pkg.version !== config.version)
    issues.push(`S4 移动端包版本 ${pkg.version} 与 App Store 记录 ${config.version} 不一致`);
  const pbx = readFileSync(path.join(root, 'ios/PressayMobile.xcodeproj/project.pbxproj'), 'utf8');
  const marketing = new Set([...pbx.matchAll(/MARKETING_VERSION = ([^;]+);/gu)].map((m) => m[1]));
  const builds = new Set(
    [...pbx.matchAll(/CURRENT_PROJECT_VERSION = ([^;]+);/gu)].map((m) => m[1]),
  );
  if (marketing.size !== 1 || !marketing.has(config.version))
    issues.push(
      `S4 Xcode MARKETING_VERSION（${[...marketing].join('、')}）与 ${config.version} 不一致，先运行 ios:sync-version`,
    );
  if (builds.size !== 1 || !builds.has(config.build))
    issues.push(
      `S4 Xcode CURRENT_PROJECT_VERSION（${[...builds].join('、')}）与 build ${config.build} 不一致，先运行 ios:sync-version`,
    );
  const gradle = readFileSync(path.join(root, 'android/app/build.gradle'), 'utf8');
  const versionName = gradle.match(/^\s*versionName "([^"]+)"/mu)?.[1];
  if (versionName !== config.version)
    issues.push(`S4 Android versionName ${versionName} 与 ${config.version} 不一致`);
  if (!/^\s*versionCode \d+$/mu.test(gradle)) issues.push('S4 Android versionCode 缺失或不是整数');
}

/**
 * Privacy Manifest collected data types as `{ type → { linked, tracking, purposes } }`.
 * @param {string} xml
 * @returns {Record<string, { linked: boolean, tracking: boolean, purposes: string[] }>}
 */
export function manifestDataTypes(xml) {
  const types = {};
  for (const block of xml.split('<key>NSPrivacyCollectedDataType</key>').slice(1)) {
    const type = block.match(/<string>(NSPrivacyCollectedDataType[A-Za-z]+)<\/string>/u)?.[1];
    if (!type) continue;
    const flag = (key) =>
      new RegExp(`<key>${key}</key>\\s*<(true|false)/>`, 'u').exec(block)?.[1] === 'true';
    const purposes = block
      .match(/<key>NSPrivacyCollectedDataTypePurposes<\/key>\s*<array>([\s\S]*?)<\/array>/u)?.[1]
      ?.match(/NSPrivacyCollectedDataTypePurpose[A-Za-z]+/gu);
    types[type] = {
      linked: flag('NSPrivacyCollectedDataTypeLinked'),
      tracking: flag('NSPrivacyCollectedDataTypeTracking'),
      purposes: [...new Set(purposes ?? [])].sort(),
    };
  }
  return types;
}

/** S5: App Store privacy answers match the Privacy Manifest; age rating and review information are complete. */
function checkPrivacyAndReview(issues, root, { reviewFile }) {
  const privacy = readJson(root, 'store/app-store/privacy.json');
  const expected = {};
  for (const item of privacy.dataTypes ?? []) {
    const type = PRIVACY_TYPES[item.type];
    if (!type) {
      issues.push(`S5 隐私答案的数据类型未登记对应的 Privacy Manifest 键：${item.type}`);
      continue;
    }
    const purposes = (item.purposes ?? []).map((p) => PRIVACY_PURPOSES[p] ?? `?${p}`).sort();
    expected[type] = {
      linked: item.linkedToUser === true,
      tracking: privacy.tracking === true,
      purposes,
    };
  }
  for (const file of PRIVACY_MANIFESTS) {
    const xml = readFileSync(path.join(root, file), 'utf8');
    if (/<key>NSPrivacyTracking<\/key>\s*<true\/>/u.test(xml) !== (privacy.tracking === true))
      issues.push(`S5 ${file} 的 NSPrivacyTracking 与隐私答案 tracking=${privacy.tracking} 不一致`);
    const actual = manifestDataTypes(xml);
    for (const type of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
      if (!actual[type]) issues.push(`S5 ${file} 缺少隐私答案里的 ${type}`);
      else if (!expected[type]) issues.push(`S5 隐私答案缺少 ${file} 里的 ${type}`);
      else if (JSON.stringify(actual[type]) !== JSON.stringify(expected[type]))
        issues.push(
          `S5 ${type} 在 ${file} 与隐私答案不一致：${JSON.stringify(actual[type])} ≠ ${JSON.stringify(expected[type])}`,
        );
    }
  }
  const age = readJson(root, 'store/app-store/age-rating.json');
  const blank = Object.entries(age).filter(([, value]) => value === null || value === '');
  if (!Object.keys(age).length || blank.length)
    issues.push(`S5 年龄分级不完整：${blank.map(([key]) => key).join('、') || '空'}`);
  const review = reviewFile
    ? JSON.parse(readFileSync(reviewFile, 'utf8'))
    : readJson(root, 'store/app-store/review.example.json');
  const missing = REVIEW_FIELDS.filter((field) => {
    const value = field.split('.').reduce((node, key) => node?.[key], review);
    return typeof value !== 'string' || !value.trim();
  });
  if (review.demoAccountRequired && !review.demoAccount?.name) missing.push('demoAccount.name');
  if (review.demoAccountRequired && !review.demoAccount?.passwordEnv)
    missing.push('demoAccount.passwordEnv');
  if (missing.length) issues.push(`S5 审核信息缺少：${missing.join('、')}`);
}

/**
 * Run every store listing check and return the issues; an empty list passes.
 * @param {{ root?: string, appStoreScreenshots?: string, playScreenshots?: string, reviewFile?: string }} [options]
 */
export function checkStoreListing({
  root = mobileRoot,
  appStoreScreenshots,
  playScreenshots,
  reviewFile,
} = {}) {
  const issues = [];
  const plan = checkScreenshotPlan(issues, root);
  checkScreenshotFiles(issues, plan, { appStore: appStoreScreenshots, play: playScreenshots });
  checkCopy(issues, root);
  checkVersion(issues, root);
  checkPrivacyAndReview(issues, root, { reviewFile });
  return issues;
}

/** Throw with every issue listed; used by the release transaction and the upload scripts. */
export function assertStoreListing(options) {
  const issues = checkStoreListing(options);
  if (issues.length)
    throw new Error(
      `商店与上架检查未通过（${issues.length} 项）：\n${issues.map((i) => `- ${i}`).join('\n')}`,
    );
}

const isDirectory = (dir) => dir && existsSync(dir) && readdirSync(dir).length > 0;

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const artifacts = path.resolve(mobileRoot, '../../artifacts/mobile');
  const appStore =
    process.env.APP_STORE_SCREENSHOT_ROOT ?? path.join(artifacts, 'app-store/screenshots');
  const play =
    process.env.PLAY_STORE_SCREENSHOT_ROOT ?? path.join(artifacts, 'play-store/screenshots');
  const requireScreenshots = process.argv.includes('--screenshots');
  const options = {
    appStoreScreenshots: requireScreenshots || isDirectory(appStore) ? appStore : undefined,
    playScreenshots: requireScreenshots || isDirectory(play) ? play : undefined,
    reviewFile: process.env.PRESSAY_APP_STORE_REVIEW_FILE,
  };
  const issues = checkStoreListing(options);
  if (issues.length) {
    process.stderr.write(
      `商店与上架检查未通过（${issues.length} 项）：\n${issues.map((i) => `- ${i}`).join('\n')}\n`,
    );
    process.exit(1);
  }
  const checked = [
    options.appStoreScreenshots && 'App Store 截图',
    options.playScreenshots && 'Google Play 截图',
  ]
    .filter(Boolean)
    .join('、');
  process.stdout.write(
    `商店与上架检查通过${checked ? `（含${checked}）` : '（未检查截图文件）'}。\n`,
  );
}
