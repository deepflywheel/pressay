import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { selectedPressayReleasePlatforms } from '../../../../scripts/distribution/release-platforms.mjs';
import { describe, expect, it, vi } from 'vitest';

import {
  assertNoExternalSimulatorSelection,
  assertOwnedSimulatorUdid,
  IOS_XCTEST_LOCK_PATH,
  iosXCTestBuildArguments,
  machineLockArguments,
  ownedSimulatorCleanupCommands,
  prepareIOSSimulatorBuild,
  runOwnedSimulatorXCTest,
  selectIOSSimulatorTarget,
  temporarySimulatorName,
} from '../../scripts/ios-xctest-control.mjs';

describe('iOS host XCTest ownership', () => {
  it('创建模拟器前恢复依赖，库或锁文件准备失败立即停止', () => {
    const calls: string[] = [];
    const run = vi.fn((command: string, args: string[], options: { cwd: string }) => {
      calls.push(command);
      expect(args).toEqual(['install', '--deployment']);
      expect(options.cwd).toBe(path.join('/mobile', 'ios'));
      return { status: 0 };
    });
    prepareIOSSimulatorBuild({
      mobileRoot: '/mobile',
      ensureLibrime: (target: string) => calls.push(target),
      run,
    });

    expect(calls).toEqual(['ios', 'pod']);
    const unused = vi.fn();

    expect(() =>
      prepareIOSSimulatorBuild({
        mobileRoot: '/mobile',
        ensureLibrime: () => {
          throw new Error('library failed');
        },
        run: unused,
      }),
    ).toThrow('library failed');
    expect(unused).not.toHaveBeenCalled();
    expect(() =>
      prepareIOSSimulatorBuild({
        mobileRoot: '/mobile',
        ensureLibrime: () => {},
        run: () => ({ status: 1 }),
      }),
    ).toThrow('CocoaPods');
    expect(() =>
      prepareIOSSimulatorBuild({
        mobileRoot: '/mobile',
        ensureLibrime: () => {},
        run: () => ({ error: new Error('missing pod') }),
      }),
    ).toThrow('missing pod');
  });
  const udid = '11111111-2222-4333-8444-555555555555';
  it('构建只使用本轮设备，DerivedData 和原生结果归产品产物目录', () => {
    const owner = path.resolve(tmpdir(), 'fixture/project');
    const mobile = path.join(owner, 'apps/mobile');
    const args = iosXCTestBuildArguments(mobile, udid);
    const derived = args[args.indexOf('-derivedDataPath') + 1];

    expect(path.isAbsolute(derived)).toBe(true);
    expect(path.relative(owner, derived)).toBe(
      path.join('artifacts/mobile/tests/native/DerivedData'),
    );
    expect(args[args.indexOf('-destination') + 1]).toBe(`platform=iOS Simulator,id=${udid}`);
    expect(args).toContain('CODE_SIGNING_ALLOWED=NO');
    expect(() => iosXCTestBuildArguments(mobile, 'all')).toThrow('owned device');
  });
  const deviceType = {
    identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro',
    name: 'iPhone 17 Pro',
  };
  const runtime = {
    identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-26-5',
    version: '26.5',
    isAvailable: true,
    supportedDeviceTypes: [{ identifier: 'watch', name: 'Apple Watch' }, deviceType],
  };

  it('拒绝所有 legacy 或新增的 PRESSAY_IOS_TEST_* 环境入口', () => {
    expect(() => assertNoExternalSimulatorSelection({ PATH: '/usr/bin' })).not.toThrow();
    expect(() =>
      assertNoExternalSimulatorSelection({
        PRESSAY_IOS_TEST_SIMULATOR: 'User iPhone',
      }),
    ).toThrow(/不接受设备选择环境变量.*PRESSAY_IOS_TEST_SIMULATOR/u);
    expect(() =>
      assertNoExternalSimulatorSelection({
        PRESSAY_IOS_TEST_DEVICE_UDID: udid,
      }),
    ).toThrow(/PRESSAY_IOS_TEST_DEVICE_UDID/u);
    for (const key of ['PRESSAY_IOS_SIMULATOR', 'PRESSAY_IOS_DEVICE_TYPE']) {
      expect(() => assertNoExternalSimulatorSelection({ [key]: 'User iPhone' })).toThrow(
        /不接受设备选择/u,
      );
    }
  });

  it('同机并发轮次生成不同临时名称且锁文件不落在 worktree', () => {
    const first = temporarySimulatorName('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
    const second = temporarySimulatorName('ffffffff-1111-4222-8333-444444444444');

    expect(first).not.toBe(second);
    expect(first).toMatch(/^Pressay-Native-Tests-[0-9a-f]{32}$/u);
    expect(IOS_XCTEST_LOCK_PATH).toBe(
      path.resolve('../..', 'artifacts/commands/verify/locks/ios-xctest.lock'),
    );
    expect(machineLockArguments('/tmp/worker.mjs')).toEqual([
      '-k',
      IOS_XCTEST_LOCK_PATH,
      process.execPath,
      '/tmp/worker.mjs',
    ]);
  });

  it('runtime 与 Pro device type 成对选择，确定且显性拒绝缺失工具链', () => {
    expect(
      selectIOSSimulatorTarget([
        { ...runtime, identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-18-0', version: '18.0' },
        runtime,
        { ...runtime, identifier: 'com.apple.CoreSimulator.SimRuntime.tvOS-26-5', version: '26.6' },
      ]),
    ).toEqual({ runtime, deviceType });
    expect(() => selectIOSSimulatorTarget([])).toThrow(/没有可用/u);
    expect(() => selectIOSSimulatorTarget([{ ...runtime, supportedDeviceTypes: [] }])).toThrow(
      /没有可用/u,
    );
  });

  it('只服务单一新机型的更新 runtime 不选：版本最新但不支持 iPhone Pro 时退到下一个', () => {
    const duoOnly = {
      identifier: 'com.apple.CoreSimulator.SimRuntime.iOS-27-1',
      version: '27.1',
      isAvailable: true,
      supportedDeviceTypes: [
        { identifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-Duo', name: 'iPhone Duo' },
      ],
    };

    expect(selectIOSSimulatorTarget([duoOnly, runtime])).toEqual({ runtime, deviceType });
    // Specify the model exactly, no return to any other iPhone.
    expect(
      selectIOSSimulatorTarget([duoOnly, runtime], { deviceTypeName: 'iPhone 17 Pro' }),
    ).toEqual({ runtime, deviceType });
    expect(() =>
      selectIOSSimulatorTarget([duoOnly, runtime], { deviceTypeIdentifier: 'missing' }),
    ).toThrow(/没有可用.*missing/u);
  });

  it('失败后只 shutdown/delete create 返回的 UDID，绝不清理名称或 all', () => {
    const cleanup = vi.fn();
    const commands: string[][] = [];
    const capture = vi.fn((args: string[]) => {
      commands.push(args);
      if (args.includes('runtimes')) return JSON.stringify({ runtimes: [runtime] });
      if (args.includes('devicetypes')) return JSON.stringify({ devicetypes: [deviceType] });
      if (args.includes('create')) return udid;
      return '';
    });

    expect(() =>
      runOwnedSimulatorXCTest({
        capture,
        runXcodebuild: () => {
          throw new Error('xcodebuild failed');
        },
        cleanup,
        runId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      }),
    ).toThrow(/xcodebuild failed/u);
    expect(cleanup).toHaveBeenCalledExactlyOnceWith(udid);
    expect(commands.some((command) => command.includes('create'))).toBe(true);
    expect(commands.some((command) => command.includes('devices'))).toBe(false);
    expect(ownedSimulatorCleanupCommands(udid)).toEqual([
      ['simctl', 'shutdown', udid],
      ['simctl', 'delete', udid],
    ]);
    expect(ownedSimulatorCleanupCommands(udid).flat()).not.toContain('all');
  });

  it('create 未返回 owned UDID 时不猜设备、不执行 cleanup', () => {
    const cleanup = vi.fn();
    const capture = vi.fn((args: string[]) => {
      if (args.includes('runtimes')) return JSON.stringify({ runtimes: [runtime] });
      if (args.includes('devicetypes')) return JSON.stringify({ devicetypes: [deviceType] });
      if (args.includes('create')) throw new Error('create failed');
      return '';
    });

    expect(() =>
      runOwnedSimulatorXCTest({
        capture,
        runXcodebuild: vi.fn(),
        cleanup,
      }),
    ).toThrow(/create failed/u);
    expect(cleanup).not.toHaveBeenCalled();
    expect(() => assertOwnedSimulatorUdid('all')).toThrow(/有效/u);
  });

  it('公开入口只负责 lockf，locked worker 不按名称列举或接管设备', () => {
    const scripts = path.resolve('scripts/verification');
    const entry = readFileSync(path.join(scripts, 'test-ios-xctest.mjs'), 'utf8');
    const worker = readFileSync(path.join(scripts, 'test-ios-xctest-locked.mjs'), 'utf8');

    expect(entry).toContain("spawnSync('/usr/bin/lockf'");
    expect(entry).toContain('machineLockArguments(worker)');
    expect(entry).not.toContain("'simctl'");
    expect(worker).toContain('runOwnedSimulatorXCTest');
    expect(worker).toContain('ownedSimulatorCleanupCommands(ownedUdid)');
    expect(worker).not.toContain("'list', 'devices'");
    expect(worker).not.toContain('shutdown all');
  });

  it('worker 与共享 scheme 都锁定 Release，Debug 不能绕过生产同源门禁', () => {
    const worker = readFileSync(
      path.resolve('scripts/verification/test-ios-xctest-locked.mjs'),
      'utf8',
    );
    const scheme = readFileSync(
      path.resolve(
        'ios/PressayMobile.xcodeproj/xcshareddata/xcschemes/PressayNativeTests.xcscheme',
      ),
      'utf8',
    );

    expect(worker).toContain('const base = iosXCTestBuildArguments(mobileRoot, ownedUdid)');
    const args = iosXCTestBuildArguments(path.resolve('fixture/mobile'), udid);

    expect(args[args.indexOf('-configuration') + 1]).toBe('Release');
    expect(args).toContain('ONLY_ACTIVE_ARCH=YES');
    expect(args).not.toContain('Debug');
    expect(worker).not.toContain("'-configuration', 'Debug'");
    expect(scheme).toContain('buildConfiguration="Release"');
    expect(scheme).not.toContain('buildConfiguration="Debug"');
  });

  it('编译与执行分开限时：编译负载波动不计入测试执行的 300 秒', () => {
    const worker = readFileSync(
      path.resolve('scripts/verification/test-ios-xctest-locked.mjs'),
      'utf8',
    );

    expect(worker).toContain("[...base, 'build-for-testing']");
    expect(worker).toContain("[...base, 'test-without-building']");
    expect(worker).not.toMatch(/'CODE_SIGNING_ALLOWED=NO',\s*'test',/u);
    expect(worker).toContain('const TEST_TIMEOUT_MS = 300_000;');
    expect(worker).toContain('timeout: TEST_TIMEOUT_MS');
    expect(worker).toContain('timeout: BUILD_TIMEOUT_MS');
  });

  // A test case initiates multiple independent processes; each sub-process retains its own upper limit.
  // The integration fixture uses real macOS lockf and parent-process ownership.
  const iosQA = it.runIf(selectedPressayReleasePlatforms()?.includes('ios') ?? true);
  iosQA(
    'Release QA 的真实编排保留全部判据，成功与各阶段失败只清理本轮设备',
    () => {
      const temporary = mkdtempSync(path.join(tmpdir(), 'df-ios-qa-'));
      const preload = path.join(temporary, 'qa-fixture.cjs');
      const log = path.join(temporary, 'commands.jsonl');
      writeFileSync(
        preload,
        `
const cp=require('node:child_process'),fs=require('node:fs'),original=cp.spawnSync,exists=fs.existsSync;
const log=process.env.QA_FIXTURE_LOG,fail=process.env.QA_FIXTURE_FAIL;
const udid=${JSON.stringify(udid)},runtime=${JSON.stringify(runtime)};
const record=(command,args)=>fs.appendFileSync(log,JSON.stringify({command,args})+'\\n');
cp.execFileSync=function(command,args){
 if(args[0]?.endsWith('/build-librime.mjs')) {record('librime',args);return '';}
 if(command==='xcrun'&&args.join(' ')==='simctl list devices --json') {
  record('verify-deletion',args);
  return JSON.stringify({devices:{fixture:fail==='remaining'?[{udid}]:[]}});
 }
 if(command==='/usr/bin/lockf'&&args.includes('--recover')) {
  record('recover-owned-device',args);
  return '';
 }
 throw new Error('unexpected exec: '+command);
};
fs.existsSync=function(file){
 if(String(file).includes('/ios-simulator-qa/'))return !(fail==='missing-bundle'&&String(file).endsWith('/main.jsbundle'));
 if(String(file).endsWith('/PressayMobile.xcworkspace'))return true;
 return exists.call(this,file);
};
cp.spawnSync=function(command,args,...rest){
 if(['/usr/bin/lockf','/usr/bin/getconf','/bin/ps'].includes(command))return original.call(this,command,args,...rest);
 record(command,args);
 const failed=(command==='pod'&&fail==='pods')||(command==='xcodebuild'&&fail==='build')||(command==='codesign'&&fail==='signature')
  ||(command==='xcrun'&&args[1]===fail);
 if(failed)return {status:1,stdout:'',stderr:'injected '+fail};
 if(command==='xcrun'&&args[1]==='shutdown'&&fail==='shutdown-error')return {status:null,error:new Error('shutdown failed')};
 let stdout='';
 if(command==='xcrun'){
  if(args[1]==='list'&&args[2]==='runtimes')stdout=JSON.stringify({runtimes:[runtime]});
  else if(args[1]==='create')stdout=udid;
  else if(!['boot','bootstatus','terminate','install','spawn','launch','shutdown','delete'].includes(args[1]))throw new Error('unexpected simctl: '+args);
 }else if(command==='plutil')stdout=args.includes('DFAppGroup')?(fail==='group'?'invalid':'group.qa'):args.includes('CFBundleIdentifier')?(fail==='identity'?'other.app':'com.deepflywheel.pressay'):(fail==='entitlement'?'wrong.group':'group.qa');
 else if(!['pod','xcodebuild','codesign'].includes(command))throw new Error('unexpected command: '+command);
 return {status:0,stdout,stderr:''};
};
require('node:module').syncBuiltinESMExports();`,
      );
      try {
        // The simulator is a fixture. Keep real lockf and parent ownership checks, but
        // resolve their artifact paths inside this fixture so a live XCTest cannot block it.
        const mobile = path.join(temporary, 'apps/mobile');
        for (const script of [
          'scripts/build-ios-simulator-qa.mjs',
          'scripts/ensure-librime.mjs',
          'scripts/ios-simulator-recovery.mjs',
          'scripts/ios-test-requirements.mjs',
          'scripts/ios-xctest-control.mjs',
          '../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs',
          '../../scripts/toolchain/scripts/platform-testing/ios-simulator.mjs',
        ]) {
          const destination = path.resolve(mobile, script);
          mkdirSync(path.dirname(destination), { recursive: true });
          copyFileSync(path.resolve(script), destination);
        }
        const entry = path.join(mobile, 'scripts/build-ios-simulator-qa.mjs');
        const names = new Set<string>();
        for (const failure of [
          '',
          'pods',
          'create',
          'boot',
          'build',
          'missing-bundle',
          'group',
          'entitlement',
          'signature',
          'identity',
          'install',
          'launch',
          'shutdown-error',
          'delete',
          'remaining',
        ]) {
          writeFileSync(log, '');
          const result = spawnSync(process.execPath, [entry], {
            encoding: 'utf8',
            timeout: 60_000,
            env: {
              ...process.env,
              NODE_OPTIONS: `--require=${preload}`,
              QA_FIXTURE_LOG: log,
              QA_FIXTURE_FAIL: failure,
            },
          });
          const commands = readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as { command: string; args: string[] });
          expect(result.error, failure).toBeUndefined();
          expect(result.status, result.stdout + result.stderr).toBe(failure ? 1 : 0);
          const simulator = commands.filter((item) => item.command === 'xcrun');
          expect(commands.find((item) => item.command === 'pod')?.args).toEqual([
            'install',
            '--deployment',
          ]);
          if (failure === 'pods') {
            expect(simulator).toHaveLength(0);
            continue;
          }
          const created = simulator.find((item) => item.args[1] === 'create');
          expect(created?.args[2]).toMatch(/^Pressay-Native-Tests-[0-9a-f]{32}$/u);
          expect(created?.args[3]).toBe(deviceType.identifier);
          expect(names.has(created!.args[2])).toBe(false);
          names.add(created!.args[2]);
          expect(
            simulator.some((item) => item.args.includes('devices') || item.args.includes('all')),
          ).toBe(false);
          const recovery = commands.filter((item) => item.command === 'recover-owned-device');
          expect(recovery.map((item) => item.args.at(-3))).toEqual(
            ['shutdown-error', 'delete', 'remaining'].includes(failure) ? [udid] : [],
          );
          const cleaned = simulator.filter((item) => ['shutdown', 'delete'].includes(item.args[1]));
          expect(cleaned.map((item) => item.args)).toEqual(
            failure === 'create' ? [] : ownedSimulatorCleanupCommands(udid),
          );
          if (!failure) {
            expect(
              existsSync(path.join(temporary, 'artifacts/commands/verify/locks/ios-xctest.lock')),
            ).toBe(true);
            expect(commands.filter((item) => item.command === 'verify-deletion')).toHaveLength(1);
            const build = commands.find((item) => item.command === 'xcodebuild')!;
            expect(build.args).toEqual(
              expect.arrayContaining([
                'Release',
                'CODE_SIGN_STYLE=Automatic',
                `platform=iOS Simulator,id=${udid}`,
              ]),
            );
            expect(
              commands.filter((item) => item.command === 'plutil' && item.args.includes('-p')),
            ).toHaveLength(2);
            expect(commands.filter((item) => item.command === 'codesign')).toHaveLength(3);
            expect(simulator.some((item) => item.args[1] === 'install')).toBe(true);
            expect(simulator.some((item) => item.args[1] === 'launch')).toBe(true);
          }
        }
        writeFileSync(log, '');
        const unowned = spawnSync(process.execPath, [entry, '--locked'], {
          encoding: 'utf8',
          timeout: 30_000,
          env: { ...process.env, NODE_OPTIONS: `--require=${preload}`, QA_FIXTURE_LOG: log },
        });

        expect(unowned.error).toBeUndefined();
        expect(unowned.status).not.toBe(0);
        expect(unowned.stderr).toMatch(/缺少资源锁/u);
        expect(readFileSync(log, 'utf8')).toBe('');
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    },
    120_000,
  );
});
