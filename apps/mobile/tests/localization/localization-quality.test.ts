import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  LEGACY_MIGRATION_BASELINE_COUNT,
  assertLocalizationReleaseReady,
  inspectLocalizationQuality,
} from '../../scripts/localization/localization-quality.mjs';
import curated from '../../src/ui/curated-localizations.json';
import generated from '../../src/ui/generated-localizations.json';
import { translate } from '../../src/ui/i18n-core';

interface MachineRow {
  en: string;
  zhHant: string;
  reviewed?: boolean;
}
interface CuratedRow {
  zhCN: string;
  en: string;
  zhHant: string;
  provenance: 'curated';
  reviewed?: never;
}

const machine = generated as Record<string, MachineRow>;
const authored = curated as Record<string, CuratedRow>;

describe('移动端本地化质量门', () => {
  it('逐条复核后的 legacy 文案可在三语界面上屏', () => {
    expect(machine['麦克风已就绪'].reviewed).toBe(true);
    expect(translate('en-US', '麦克风已就绪')).toBe('Microphone ready');
    expect(translate('zh-TW', '麦克风已就绪')).toBe('麥克風已就緒');
  });

  it('通知、额度、安全与词典的关键文案来自完整策划条目', () => {
    for (const row of Object.values(authored)) {
      expect(row.provenance).toBe('curated');
      expect(row).not.toHaveProperty('reviewed');
    }

    expect(translate('en-US', 'mobile.notifications.quota_empty')).toBe('Quota used up');
    expect(translate('zh-TW', 'mobile.notifications.session_expired')).toBe('登入狀態已失效');
    expect(translate('zh-TW', '词典')).toBe('詞典');
    expect(translate('en-US', 'mobile.dictionary.add')).toBe('Add to Dictionary');
  });

  it('新增文案走语义策划目录，legacy 文案仍须逐条复核', () => {
    expect(machine['本周额度快用完了']).toBeUndefined();
    expect(translate('en-US', 'mobile.quota.notice.low_title')).toBe('Quota running low');
    expect(translate('zh-CN', 'mobile.voice.error.network_unavailable')).toBe(
      '网络不可用，请检查连接',
    );
    expect(machine['{seconds}s 后重发'].reviewed).toBe(true);
    expect(translate('en-US', '{seconds}s 后重发', { seconds: 3 })).toBe('Resend in 3s');
    expect(machine['累计字数'].reviewed).toBe(true);
    expect(translate('en-US', '累计字数')).toBe('Total words');
  });

  it('当前活动目录已全部达到正式发行标准', () => {
    const required = new Set([...Object.keys(machine), ...Object.keys(authored)]);
    const quality = inspectLocalizationQuality(required, machine, authored);

    expect(quality.problems).toEqual([]);
    expect(
      (quality.shippable as Record<string, MachineRow | CuratedRow>)[
        'mobile.notifications.quota_empty'
      ],
    ).toEqual(authored['mobile.notifications.quota_empty']);
    expect(quality.pending).toEqual([]);
    expect(() => assertLocalizationReleaseReady(quality)).not.toThrow();
  });

  it('未经复核的机器候选仍会被正式发行门禁阻止', () => {
    const quality = inspectLocalizationQuality(
      new Set(['待复核']),
      { 待复核: { en: 'Pending', zhHant: '待複核' } },
      {},
    );

    expect(quality.shippable).not.toHaveProperty('待复核');
    expect(quality.pending).toEqual(['待复核']);
    expect(() => assertLocalizationReleaseReady(quality)).toThrow(/正式发行/u);
  });

  it('简中 key 迁移表受冻结基线约束，新增通知不能伪装成 legacy', () => {
    expect(Object.keys(machine).length).toBeLessThanOrEqual(LEGACY_MIGRATION_BASELINE_COUNT);
    for (const key of Object.keys(authored).filter((value) => !value.startsWith('mobile.'))) {
      expect(machine, `${key} 不是既有 legacy key`).toHaveProperty(key);
    }
    for (const key of Object.keys(authored).filter((value) => value.startsWith('mobile.'))) {
      expect(machine).not.toHaveProperty(key);
    }
  });

  it('iOS 与 Android 的构建、上传入口都先跑同一严格门禁', () => {
    // The access control must occur before the first build or signature action at each entrance.
    for (const [file, firstAction] of [
      ['scripts/store/release-ios.mjs', "if (command === '"],
      ['scripts/store/release-android.mjs', 'resolveAndroidSigning();'],
    ] as const) {
      const source = readFileSync(path.resolve(file), 'utf8');
      const gate = source.indexOf('runLocalizationReleaseGate(appRoot);');
      expect(source).toContain("from '../localization/localization-release-gate.mjs'");
      expect(gate).toBeGreaterThan(0);
      expect(source.indexOf(firstAction), file).toBeGreaterThan(gate);
    }
    const android = readFileSync(path.resolve('scripts/store/release-android.mjs'), 'utf8');

    expect(android.indexOf("'./gradlew'")).toBeGreaterThan(
      android.indexOf('runLocalizationReleaseGate(appRoot);'),
    );
  });
});
