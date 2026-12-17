import { URL } from 'node:url';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { launchPlan, verifyForeground } from '../../scripts/android-launch.mjs';

const base = 'com.deepflywheel.pressay';
const dev = base + '.dev';
const activity = (id: string) =>
  `topResumedActivity=ActivityRecord{123 u0 ${id}/${base}.MainActivity t1}`;

it('正式包与开发包共存时默认传入 dev 后缀，仅接受开发包在前台', async () => {
  const plan = launchPlan(['--no-packager']);
  expect(plan.args).toEqual(['--no-packager', '--appIdSuffix', 'dev']);
  expect(plan.id).toBe(dev);
  await expect(
    verifyForeground('模拟器', plan.id, () => activity(dev), 0),
  ).resolves.toBeUndefined();
  await expect(verifyForeground('模拟器', plan.id, () => activity(base), 0)).rejects.toThrow(
    '前台包名不匹配',
  );
});

it.each([
  ['debug', 'dev'],
  ['productionQa', 'qa'],
  ['developmentPlay', 'dev'],
  ['release', ''],
])('构建 %s 时启动包名和后缀与 Gradle 声明一致', (mode, suffix) => {
  const gradle = readFileSync(new URL('../../android/app/build.gradle', import.meta.url), 'utf8');
  const block = gradle
    .split('    buildTypes {')[1]
    .split('        ' + mode + ' {')[1]
    .split('\n        }')[0];
  expect(block.match(/applicationIdSuffix "(.*?)"/u)?.[1] ?? '').toBe(suffix ? '.' + suffix : '');
  const args = ['--mode=' + mode];
  const plan = launchPlan(args);
  expect(plan.id).toBe([base, suffix].filter(Boolean).join('.'));
  expect(plan.args).toEqual(suffix ? [...args, '--appIdSuffix', suffix] : args);
});

it('指定设备和匹配的完整包名时不重复添加后缀，冲突参数在启动前报错', () => {
  const args = ['--device', 'emulator-5574', '--appId', dev];
  expect(launchPlan(args)).toEqual({ id: dev, device: 'emulator-5574', args });
  expect(() => launchPlan(['--mode', 'debug', '--appIdSuffix=qa'])).toThrow('不匹配');
  expect(() => launchPlan(['--mode', 'unknown'])).toThrow('未知');
});

it('只有后台开发包记录时不能误判为启动成功', async () => {
  await expect(
    verifyForeground(
      '模拟器',
      dev,
      () => activity(dev).replace('topResumedActivity', 'lastPausedActivity'),
      0,
    ),
  ).rejects.toThrow('未知');
});
