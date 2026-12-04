import { describe, expect, it } from 'vitest';
import {
  CLIENT_KINDS,
  CLIENT_KIND_PLATFORM,
  CLIENT_POLICY_SCHEMA,
  CLIENT_POLICY_LINE_SCHEMA,
  parseClientHeader,
  formatClientHeader,
  resolveClientPolicy,
} from './client-policy.js';

describe('客户端版本契约', () => {
  it('仅识别已登记名称与严格三段版本', () => {
    for (const version of [
      '01.2.3',
      '1.02.3',
      '1.2.03',
      '1.2',
      'v1.2.3',
      '1.2.3-beta',
      '1.2.3+build',
      '1.2.3\n',
    ]) {
      expect(parseClientHeader('pressay-macos/' + version)).toBeNull();
      expect(
        CLIENT_POLICY_LINE_SCHEMA.safeParse({
          minimumVersion: '0.0.0',
          recommendedVersion: version,
        }).success,
      ).toBe(false);
    }
    for (const kind of CLIENT_KINDS) {
      const identity = { kind, version: '1.2.3' };
      expect(parseClientHeader(formatClientHeader(identity))).toEqual(identity);
    }
    for (const value of [
      undefined,
      '',
      'pressay-linux/1.0.0',
      'pressay-macos',
      'pressay-ios/1.0.0,pressay-ios/1.0.0',
    ]) {
      expect(parseClientHeader(value)).toBeNull();
    }

    expect(parseClientHeader('pressay-android/1.0.0')?.kind).toBe('pressay-android-direct');
    expect(parseClientHeader('pressay-harmony/1.0.0')).toEqual({
      kind: 'pressay-harmony',
      version: '1.0.0',
    });
    expect(parseClientHeader('pressay-harmonyos/1.0.0')).toBeNull();
  });

  it('HarmonyOS 渠道按 android 平台归类，更新入口为官网下载页', () => {
    expect(CLIENT_KIND_PLATFORM['pressay-harmony']).toBe('android');
    const body = resolveClientPolicy(
      { kind: 'pressay-harmony', version: '1.0.0' },
      { minimumVersion: '1.1.0', recommendedVersion: '1.2.0' },
    );
    expect(body).toEqual({
      status: 'unsupported',
      minimumVersion: '1.1.0',
      recommendedVersion: '1.2.0',
      downloadUrl: 'https://pressay.ai/en/download/',
    });
  });

  it('[client-policy.version-lines] 两条版本线均必填，按三段整数比较，包含边界和大整数', () => {
    const line = { minimumVersion: '1.2.3', recommendedVersion: '1.10.0' };
    for (const value of [
      {},
      { ...line, minimumVersion: null },
      { minimumVersion: '1.0.0' },
      { ...line, minimumVersion: '2.0.0' },
    ]) {
      expect(CLIENT_POLICY_LINE_SCHEMA.safeParse(value).success).toBe(false);
    }
    for (const [version, expected] of [
      ['1.2.2', 'unsupported'],
      ['1.2.3', 'deprecated'],
      ['1.9.99', 'deprecated'],
      ['1.10.0', 'supported'],
      ['999999999999999999999.0.0', 'supported'],
    ] as const) {
      expect(resolveClientPolicy({ kind: 'pressay-ios', version }, line).status).toBe(expected);
    }
  });

  it('[client-policy.download-url] 响应必须包含绝对 HTTPS 更新入口与两条有效版本线', () => {
    const body = resolveClientPolicy(
      { kind: 'pressay-ios', version: '1.0.0' },
      { minimumVersion: '0.0.0', recommendedVersion: '1.0.0' },
    );

    expect(CLIENT_POLICY_SCHEMA.safeParse(body).success).toBe(true);
    for (const patch of [
      { downloadUrl: undefined },
      { downloadUrl: 'http://pressay.ai/' },
      { minimumVersion: null },
      { recommendedVersion: '1.0.1-beta' },
    ]) {
      expect(CLIENT_POLICY_SCHEMA.safeParse({ ...body, ...patch }).success).toBe(false);
    }
  });
});
