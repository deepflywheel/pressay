import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';

import {
  SCREENSHOT_SIZES,
  STORE_LOCALES,
  checkStoreListing,
  manifestDataTypes,
  mobileRoot,
  pngInfo,
} from '../../scripts/store/check-store-listing.mjs';
import { storeLabel } from '../../scripts/store/store-label.mjs';

const FILES = [
  'package.json',
  'store',
  'ios/PressayMobile/PrivacyInfo.xcprivacy',
  'ios/PressayMobile.xcodeproj/project.pbxproj',
  'android/app/build.gradle',
];

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A copy of the listing sources that a test may change without touching the repository. */
function listingCopy() {
  const root = mkdtempSync(path.join(tmpdir(), 'pressay-store-listing-'));
  roots.push(root);
  for (const file of FILES) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    cpSync(path.join(mobileRoot, file), path.join(root, file), { recursive: true });
  }
  return root;
}

type Json = Record<string, unknown>;
type Shot = { file: string; scene: string };
type Plan = Record<string, { shots: Shot[] }>;

function edit<T = Json>(root: string, file: string, change: (json: T) => void) {
  const target = path.join(root, file);
  const json = JSON.parse(readFileSync(target, 'utf8'));
  change(json);
  writeFileSync(target, JSON.stringify(json, null, 2));
}

function crc32(bytes: Buffer) {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function chunk(type: string, data: Buffer) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** A header-only PNG: the check reads the header chunks, not the pixels. */
function png(width: number, height: number, { colorType = 2, transparency = false } = {}) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = colorType;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    ...(transparency ? [chunk('tRNS', Buffer.from([0, 0, 0, 0, 0, 0]))] : []),
    chunk('IDAT', deflateSync(Buffer.alloc(0))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function writeScreenshots(root: string) {
  const plan = JSON.parse(
    readFileSync(path.join(root, 'store/app-store/screenshots.json'), 'utf8'),
  );
  const appStore = path.join(root, 'shots/app-store');
  const play = path.join(root, 'shots/play');
  for (const [locale, entry] of Object.entries(plan as Plan)) {
    const map = STORE_LOCALES[locale as keyof typeof STORE_LOCALES];
    mkdirSync(path.join(appStore, map.appStore), { recursive: true });
    mkdirSync(path.join(play, map.play), { recursive: true });
    for (const shot of entry.shots) {
      const { width, height } = SCREENSHOT_SIZES.appStore;
      writeFileSync(path.join(appStore, map.appStore, shot.file), png(width, height));
      writeFileSync(
        path.join(play, map.play, shot.file),
        png(SCREENSHOT_SIZES.play.width, SCREENSHOT_SIZES.play.height),
      );
    }
    writeFileSync(path.join(play, map.play, 'feature-graphic.png'), png(1024, 500));
  }
  writeFileSync(path.join(play, 'icon-512.png'), png(512, 512));
  return { appStore, play };
}

describe('商店与上架检查', () => {
  it.each(Object.values(STORE_LOCALES))(
    'App Store $appStore 与 Play $play 均按应用内对应语言说明写后学词的接收方与条件',
    ({ appStore, play }) => {
      const ios = JSON.parse(
        readFileSync(path.join(mobileRoot, `store/app-store/${appStore}.json`), 'utf8'),
      );
      const android = JSON.parse(
        readFileSync(path.join(mobileRoot, `store/play-store/${play}.json`), 'utf8'),
      );
      for (const description of [ios.description, android.fullDescription]) {
        expect(description).toContain(storeLabel(play, 'mobile.consent.learning_routing'));
        expect(description).toMatch(
          /短输入框的全部内容|短輸入框的全部內容|entire contents of a short field/u,
        );
        expect(description).toMatch(
          /应用标识不会交给模型|App 識別碼不會交給模型|model never receives the app identifier/u,
        );
      }
    },
  );

  it('仓库里的商店资料全部通过', () => {
    expect(checkStoreListing()).toEqual([]);
  });

  it('读出 PNG 尺寸与 alpha', () => {
    expect(pngInfo(png(1284, 2778))).toEqual({ width: 1284, height: 2778, alpha: false });
    expect(pngInfo(png(10, 20, { colorType: 6 }))?.alpha).toBe(true);
    expect(pngInfo(png(10, 20, { transparency: true }))?.alpha).toBe(true);
    expect(pngInfo(Buffer.from('not a png'))).toBeNull();
  });

  it('解析 Privacy Manifest 的数据类型、关联与用途', () => {
    const xml = readFileSync(
      path.join(mobileRoot, 'ios/PressayMobile/PrivacyInfo.xcprivacy'),
      'utf8',
    );
    expect(manifestDataTypes(xml)['NSPrivacyCollectedDataTypeAudioData']).toEqual({
      linked: true,
      tracking: false,
      purposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
    });
  });

  it('S1 截图齐全且尺寸正确时通过，缺图、尺寸不对或带 alpha 时拦截', () => {
    const root = listingCopy();
    const dirs = writeScreenshots(root);
    expect(
      checkStoreListing({ root, appStoreScreenshots: dirs.appStore, playScreenshots: dirs.play }),
    ).toEqual([]);
    rmSync(path.join(dirs.appStore, 'zh-Hant/08-privacy.png'));
    writeFileSync(path.join(dirs.play, 'zh-CN/02-speed.png'), png(1284, 2778));
    writeFileSync(
      path.join(dirs.play, 'en-US/feature-graphic.png'),
      png(1024, 500, { colorType: 6 }),
    );
    const issues = checkStoreListing({
      root,
      appStoreScreenshots: dirs.appStore,
      playScreenshots: dirs.play,
    });
    expect(issues).toHaveLength(3);
    const report = issues.join('\n').split(path.sep).join('/');
    expect(report).toMatch(/缺少截图.*zh-Hant\/08-privacy\.png/u);
    expect(report).toMatch(/1440×2560.*zh-CN\/02-speed\.png/u);
    expect(report).toMatch(/alpha.*en-US\/feature-graphic\.png/u);
  });

  it('S1 截图计划缺场景、顺序错或文件名不按顺序时拦截', () => {
    const root = listingCopy();
    edit<Plan>(root, 'store/app-store/screenshots.json', (plan) => {
      plan['zh-Hans'].shots.reverse();
      plan['en-US'].shots.pop();
    });
    const issues = checkStoreListing({ root });
    expect(issues.some((i) => i.startsWith('S1 en-US 截图场景'))).toBe(true);
    expect(issues.some((i) => i.startsWith('S1 zh-Hans 第 1 张文件名'))).toBe(true);
  });

  it('S3 文案超长、缺字段或两商店描述不一致时拦截', () => {
    const root = listingCopy();
    edit<{ subtitle: string; keywords?: string }>(root, 'store/app-store/zh-Hant.json', (copy) => {
      copy.subtitle = '超'.repeat(31);
      delete copy.keywords;
    });
    edit<{ fullDescription: string }>(root, 'store/play-store/en-US.json', (copy) => {
      copy.fullDescription += ' Extra.';
    });
    const issues = checkStoreListing({ root }).join('\n');
    expect(issues).toMatch(/zh-Hant subtitle 超过 30 字符/u);
    expect(issues).toMatch(/zh-Hant 缺少 keywords/u);
    expect(issues).toMatch(/en-US 的 App Store 描述与 Google Play en-US 完整描述不一致/u);
  });

  it('S4 商店记录、包、Xcode 与 Gradle 的版本或 build 不一致时拦截', () => {
    const root = listingCopy();
    edit<{ version: string; build: string }>(root, 'store/app-store/config.json', (config) => {
      config.version = '9.9.9';
      config.build = '999';
    });
    const issues = checkStoreListing({ root }).join('\n');
    expect(issues).toMatch(/包版本 .* 与 App Store 记录 9\.9\.9 不一致/u);
    expect(issues).toMatch(/MARKETING_VERSION/u);
    expect(issues).toMatch(/CURRENT_PROJECT_VERSION/u);
    expect(issues).toMatch(/Android versionName/u);
  });

  it('S5 隐私答案与 Privacy Manifest 不一致、审核信息缺项时拦截', () => {
    const root = listingCopy();
    edit<{ dataTypes: { type: string; purposes: string[] }[] }>(
      root,
      'store/app-store/privacy.json',
      (privacy) => {
        privacy.dataTypes = privacy.dataTypes.filter(
          (item: { type: string }) => item.type !== 'AUDIO_DATA',
        );
        privacy.dataTypes[0].purposes.push('ANALYTICS');
      },
    );
    const review = path.join(root, 'review.json');
    writeFileSync(
      review,
      JSON.stringify({ contact: { firstName: 'A' }, demoAccountRequired: true }),
    );
    const issues = checkStoreListing({ root, reviewFile: review }).join('\n');
    expect(issues).toMatch(/隐私答案缺少 .*NSPrivacyCollectedDataTypeAudioData/u);
    expect(issues).toMatch(/NSPrivacyCollectedDataTypeEmailAddress 在 .* 与隐私答案不一致/u);
    expect(issues).toMatch(
      /审核信息缺少：contact\.lastName、contact\.phoneEnv、contact\.email、demoAccount\.name/u,
    );
  });
});
