import { expectSourceToContain } from '../support/mobile-source';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  assertTargetEmulatorReady,
  assertTargetEmulatorUnchanged,
  avdDirectoryCandidates,
  avdSearchRoots,
  ephemeralAvdConfig,
  ephemeralAvdLayout,
  ephemeralAvdLaunchArgs,
  ephemeralAvdName,
  parseAvdConsoleName,
  readAvdConsoleName,
  parseAvdExpectation,
  parseConnectedEmulatorSerials,
  parseConnectedEmulatorTransports,
  parseIni,
  selectTargetEmulator,
  validatedEphemeralAvdConfig,
} from '../../../../scripts/toolchain/scripts/platform-testing/android-emulator-selection.mjs';

describe('Android instrumentation emulator 选择', () => {
  const bootId = '11111111-2222-4333-8444-555555555555';
  const ownedAvd = ephemeralAvdName('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
  it('从 config.ini 的 target、system image 与 abi.type 双向确认 API/ABI', () => {
    expect(
      parseAvdExpectation(
        [
          'target=android-35',
          'abi.type=arm64-v8a',
          'image.sysdir.1=system-images/android-35/google_apis/arm64-v8a/',
        ].join('\n'),
      ),
    ).toEqual({ api: 35, abi: 'arm64-v8a' });
  });

  it('拒绝 config.ini 内互相冲突或缺失的身份字段', () => {
    expect(() =>
      parseAvdExpectation(
        [
          'target=android-34',
          'abi.type=x86_64',
          'image.sysdir.1=system-images/android-35/google_apis/arm64-v8a/',
        ].join('\n'),
      ),
    ).toThrow(/API.*互相冲突/u);
    expect(() => parseAvdExpectation('target=android-35')).toThrow(/ABI.*缺失/u);
  });

  it('ini 值保留首个等号之后的完整内容', () => {
    expect(parseIni('path=/tmp/a=b\n# ignored\n')).toEqual({ path: '/tmp/a=b' });
  });

  it('AVD 根目录遵循 emulator 优先级，pointer path.rel 相对 .android', () => {
    expect(
      avdSearchRoots(
        {
          ANDROID_AVD_HOME: '/explicit/avd',
          ANDROID_USER_HOME: '/ignored/user',
        },
        '/ignored/home',
      ),
    ).toEqual(['/explicit/avd']);
    expect(
      avdDirectoryCandidates(
        'Pressay_API_35',
        '/Users/test/.android/avd',
        'path.rel=avd/Pressay_API_35.avd',
      ),
    ).toEqual(['/Users/test/.android/avd/Pressay_API_35.avd']);
  });

  it('自启 AVD 只 wipe 临时 clone 并禁用快照写回', () => {
    expect(ephemeralAvdLaunchArgs(ownedAvd)).toEqual([
      '-avd',
      ownedAvd,
      '-no-snapshot',
      '-wipe-data',
      '-no-window',
      '-no-audio',
      '-no-boot-anim',
      '-gpu',
      'swiftshader_indirect',
    ]);
    expect(() => ephemeralAvdLaunchArgs('')).toThrow(/非空名称/u);
    expect(ephemeralAvdLayout(ownedAvd, '/private/tmp/pressay-android-qa-run', 35)).toEqual({
      avdHome: '/private/tmp/pressay-android-qa-run/avd',
      avdDirectory: `/private/tmp/pressay-android-qa-run/avd/${ownedAvd}.avd`,
      configPath: `/private/tmp/pressay-android-qa-run/avd/${ownedAvd}.avd/config.ini`,
      pointerPath: `/private/tmp/pressay-android-qa-run/avd/${ownedAvd}.ini`,
      pointerSource: [
        'avd.ini.encoding=UTF-8',
        `path=/private/tmp/pressay-android-qa-run/avd/${ownedAvd}.avd`,
        'target=android-35',
        '',
      ].join('\n'),
    });
    expect(() => ephemeralAvdLayout(ownedAvd, 'relative', 35)).toThrow(/参数无效/u);
  });

  it('临时 clone 拒绝所有显式 host path，避免 wipe 回写源 AVD', () => {
    const safe = [
      'target=android-35',
      'abi.type=arm64-v8a',
      'image.sysdir.1=system-images/android-35/google_apis/arm64-v8a/',
    ].join('\n');

    expect(validatedEphemeralAvdConfig(safe)).toBe(`${safe}\n`);
    const placeholder = 'disk.dataPartition.path=<temp>';
    expect(ephemeralAvdConfig(safe + '\n' + placeholder, ownedAvd)).not.toContain(
      'disk.dataPartition.path',
    );
    for (const extra of [
      'disk.dataPartition.path=/data.img',
      'disk.dataPartition.path=<temp>/disk',
      'skin.path=<temp>',
    ]) {
      expect(() => validatedEphemeralAvdConfig([safe, extra, placeholder].join('\n'))).toThrow(
        /host path/u,
      );
    }
    const rewritten = ephemeralAvdConfig(
      `${safe}\nAvdId=Pressay_API_35\navd.ini.displayname=Pressay API 35\n`,
      ownedAvd,
    );

    expect(parseIni(rewritten)).toMatchObject({
      AvdId: ownedAvd,
      'avd.ini.displayname': ownedAvd,
    });
    for (const key of [
      'disk.dataPartition.path',
      'hw.sdCard.path',
      'disk.cachePartition.path',
      'disk.encryptionKeyPartition.path',
      'disk.snapStorage.path',
      'skin.path',
      'path',
    ]) {
      expect(() => validatedEphemeralAvdConfig(`${safe}\n${key}=/source/mutable.img\n`)).toThrow(
        new RegExp(key.replaceAll('.', '\\.'), 'u'),
      );
    }
  });

  it('ADB 列表排除物理机、offline 与 unauthorized 设备', () => {
    expect(
      parseConnectedEmulatorSerials(
        [
          'List of devices attached',
          'emulator-5554\tdevice',
          'emulator-5556\toffline',
          'R5CT123456\tdevice',
          'emulator-5558\tunauthorized',
        ].join('\n'),
      ),
    ).toEqual(['emulator-5554']);
    expect(
      parseConnectedEmulatorTransports(
        [
          'List of devices attached',
          'emulator-5554 device product:sdk model:Pixel transport_id:7',
          'emulator-5556 offline transport_id:8',
          'R5CT123456 device product:phone transport_id:9',
        ].join('\n'),
      ),
    ).toEqual([{ serial: 'emulator-5554', transportId: 7 }]);
  });

  it('同一配置源的双并发 clone 只按各自唯一 console name 选择', () => {
    const otherOwnedAvd = ephemeralAvdName('ffffffff-1111-4222-8333-444444444444');

    expect(otherOwnedAvd).not.toBe(ownedAvd);
    expect(parseAvdConsoleName('Wrong_API_34\nOK\n')).toBe('Wrong_API_34');
    const candidates = [
      { serial: 'emulator-5554', avdName: 'Pressay_API_35' },
      { serial: 'emulator-5556', avdName: ownedAvd },
      { serial: 'emulator-5558', avdName: otherOwnedAvd },
    ];

    expect(selectTargetEmulator(candidates, ownedAvd)).toBe('emulator-5556');
    expect(selectTargetEmulator(candidates, otherOwnedAvd)).toBe('emulator-5558');
    expect(selectTargetEmulator(candidates, 'missing')).toBeUndefined();
    expect(() =>
      assertTargetEmulatorReady(
        {
          serial: 'emulator-5558',
          avdName: otherOwnedAvd,
          api: 35,
          abi: 'arm64-v8a',
          bootComplete: true,
          bootId,
        },
        { avdName: ownedAvd, api: 35, abi: 'arm64-v8a' },
      ),
    ).toThrow(new RegExp(`AVD=${otherOwnedAvd}`, 'u'));
  });

  it('双模拟器并存时 console 按 serial 查询，设备命令仍可绑定 transport id', () => {
    const consoles = new Map([
      ['emulator-5554', 'Other_QA'],
      ['emulator-5556', ownedAvd],
    ]);
    const capture = (args: string[]) => {
      if (args[0] !== '-s') throw new Error('more than one emulator detected; use -s');
      if (args.slice(2).join(' ') !== 'emu avd name') throw new Error('unexpected console command');
      return `${consoles.get(args[1])}\nOK\n`;
    };
    const target = { serial: 'emulator-5556', transportId: 124 };

    expect(readAvdConsoleName(target, capture)).toBe(ownedAvd);
    expect(readAvdConsoleName({ serial: 'emulator-5554', transportId: 123 }, capture)).toBe(
      'Other_QA',
    );
    expect(() => readAvdConsoleName({ serial: 'physical-device' }, capture)).toThrow(
      /emulator serial/u,
    );
  });

  it.each([
    [
      { avdName: 'Wrong_API_35', api: 35, abi: 'arm64-v8a', bootComplete: true, bootId },
      /AVD=Wrong_API_35/u,
    ],
    [{ avdName: ownedAvd, api: 34, abi: 'arm64-v8a', bootComplete: true, bootId }, /API=34/u],
    [{ avdName: ownedAvd, api: 35, abi: 'x86_64', bootComplete: true, bootId }, /ABI=x86_64/u],
    [
      { avdName: ownedAvd, api: 35, abi: 'arm64-v8a', bootComplete: false, bootId },
      /boot=incomplete/u,
    ],
  ])('destructive 操作前拒绝错误 AVD/API/ABI/boot：%o', (identity, message) => {
    expect(() =>
      assertTargetEmulatorReady(
        { serial: 'emulator-5554', ...identity },
        { avdName: ownedAvd, api: 35, abi: 'arm64-v8a' },
      ),
    ).toThrow(message);
  });

  it('身份全部吻合时才通过最终门禁', () => {
    expect(() =>
      assertTargetEmulatorReady(
        {
          serial: 'emulator-5554',
          avdName: ownedAvd,
          api: 35,
          abi: 'arm64-v8a',
          bootComplete: true,
          bootId,
        },
        { avdName: ownedAvd, api: 35, abi: 'arm64-v8a' },
      ),
    ).not.toThrow();
  });

  it('serial 被同名新启动实例复用时仍按 boot_id 拒绝 destructive 操作', () => {
    const expected = {
      serial: 'emulator-5554',
      avdName: ownedAvd,
      api: 35,
      abi: 'arm64-v8a',
      bootComplete: true,
      bootId,
      transportId: 7,
    };

    expect(() =>
      assertTargetEmulatorUnchanged(
        { ...expected, bootId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' },
        expected,
      ),
    ).toThrow(/已更换.*boot-id/u);
    expect(() =>
      assertTargetEmulatorUnchanged({ ...expected, serial: 'emulator-5556' }, expected),
    ).toThrow(/已更换.*serial/u);
    expect(() => assertTargetEmulatorUnchanged({ ...expected, transportId: 8 }, expected)).toThrow(
      /已更换.*transport/u,
    );
  });

  it('runner 的启动、选择与身份期待只消费本轮 clone name', () => {
    const runner = readFileSync(
      path.resolve('scripts/verification/test-android-instrumentation.mjs'),
      'utf8',
    );

    expectSourceToContain(runner, "const ownedAvd = ephemeralAvdName(randomUUID(), 'Pressay_QA');");
    expectSourceToContain(runner, 'selectTargetEmulator(candidates, ownedAvd)');
    expectSourceToContain(runner, 'ephemeralAvdLayout(ownedAvd');
    expectSourceToContain(runner, 'ephemeralAvdLaunchArgs(ownedAvd)');
    expectSourceToContain(runner, 'expectedIdentity = {avdName: ownedAvd');
    expect(runner).not.toContain('selectTargetEmulator(candidates, sourceAvd)');
    expect(runner).not.toContain('runningTargetEmulator');
    expect(runner).not.toContain("['emu', 'kill']");
    expectSourceToContain(runner, "['-t', String(boundIdentity.transportId), ...args]");
  });
});
