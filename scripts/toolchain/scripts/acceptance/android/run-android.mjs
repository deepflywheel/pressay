#!/usr/bin/env node
/**
 * Runs the scripted mobile acceptance cases against a Debug build on a connected Android device.
 *
 *   node scripts/toolchain/scripts/acceptance/android/run-android.mjs --device <serial> [--only D2,D7] [--list]
 *
 * Preconditions: the Debug app (it contains the acceptance microphone file substitute) is
 * installed and signed in, the Pressay keyboard is the current input method, the development
 * stack the app talks to is reachable from the device, and the target application (an app with one
 * plain edit field) is installed. The phone must stay unlocked. Exit code: 0 all criteria passed,
 * 3 none failed but some were not judged, 1 a failure.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createPolicy } from '../mobile/policy.mjs';
import { runCases, selectCases, writeResults } from '../report.mjs';
import { CASES, createContext, sleep } from '../mobile/cases.mjs';
import { createAndroidHost } from './android-host.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const { values } = parseArgs({
  options: {
    'policy-db': { type: 'string' },
    only: { type: 'string' },
    device: { type: 'string' },
    adb: { type: 'string', default: 'adb' },
    skip: { type: 'string' },
    account: { type: 'string', default: 'dev@df.test' },
    'second-account': { type: 'string' },
    'candidate-package': { type: 'string' },
    'previous-package': { type: 'string' },
    'delete-second-account': { type: 'boolean', default: false },
    'candidate-version': { type: 'string' },
    'backend-port': { type: 'string', default: '10040' },
    'other-app': { type: 'string' },
    'password-field': { type: 'string' },
    'phone-field': { type: 'string' },
    'plain-field': { type: 'string' },
    'system-ime': { type: 'string' },
    bundle: { type: 'string', default: 'com.deepflywheel.pressay.dev' },
    target: {
      type: 'string',
      default: 'com.deepflywheel.pressayacceptance.inputhost/.ScratchActivity',
    },
    voice: {
      type: 'string',
      default: process.platform === 'darwin' ? 'Tingting' : 'Microsoft Huihui Desktop',
    },
    out: { type: 'string' },
    list: { type: 'boolean', default: false },
  },
});
if (values.list) {
  for (const item of CASES) console.log(`${item.id}\t${item.title}`);
  process.exit(0);
}
if (!values.device) throw new Error('--device <serial> is required');
const selected = selectCases(CASES, {
  only: values.only,
  skip: values.skip,
  platform: 'android',
});

const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
  cwd: root,
  encoding: 'utf8',
}).trim();
const stamp = new Date().toISOString().replace(/[-:]/gu, '').slice(0, 15);
const out = path.resolve(
  values.out ?? path.join(root, 'artifacts/acceptance/android', `${head}-${stamp}`),
);
mkdirSync(out, { recursive: true });
const host = createAndroidHost({
  adb: values.adb,
  device: values.device,
  bundle: values.bundle,
  target: values.target,
  voice: values.voice,
  accounts: {
    primary: values.account,
    secondary: values['second-account'] ?? undefined,
    deleteSecondary: values['delete-second-account'],
  },
  packages: {
    candidate: values['candidate-package'] ?? null,
    previous: values['previous-package'] ?? null,
    candidateVersion: values['candidate-version'] ?? null,
  },
  backendPort: Number(values['backend-port']),
  backendPorts: [Number(values['backend-port'])],
  other: values['other-app'],
  fields:
    values['password-field'] && values['plain-field']
      ? {
          password: values['password-field'],
          phone: values['phone-field'],
          plain: values['plain-field'],
        }
      : undefined,
  systemIme: values['system-ime'],
  workDir: path.join(root, 'artifacts/acceptance/android/work'),
});
if (values['policy-db']) host.policy = createPolicy({ container: values['policy-db'] });
else host.limits.policy = '没有给出开发后端数据库容器（--policy-db），改不了版本策略';
if (!host.ready()) {
  console.error(`adb does not see device ${values.device} in the device state.`);
  process.exit(2);
}

// Every repeated tap and keyboard recovery the host made during a case is written to the case's
// evidence, and the case cannot pass on it: a repeat leaves an unjudged criterion behind.
let current = null;
const results = await runCases({
  cases: selected,
  out,
  makeContext: (directory) => {
    host.retaps.length = 0;
    current = createContext(host, directory);
    return current;
  },
  afterCase: async () => {
    const retaps = host.retaps.splice(0);
    if (current && retaps.length > 0) {
      current.evidence('retaps.json', retaps);
      current.note('补点', retaps.length);
      const navigation = retaps.filter((entry) => entry.kind === 'navigation');
      const keyboard = retaps.filter((entry) => entry.kind === 'keyboard');
      if (navigation.length > 0) {
        current.skip(
          '主 App 点按首次无响应、补点后生效',
          `${navigation.length} 次：${[...new Set(navigation.map((entry) => entry.label))].join('、')}；补点的界面若属被测行为，该判据不算通过`,
        );
      }
      if (keyboard.length > 0) {
        current.skip(
          '离开主 App 后 Pressay 语音键盘无响应，回到主 App 后才恢复（疑似产品缺陷）',
          `${keyboard.length} 次；脚本重新打开主 App 后继续，见 retaps.json`,
        );
      }
    }
    await sleep(1500);
  },
});
process.exit(
  writeResults({
    out,
    title: `Android 验收脚本结果（${head}）`,
    notes: ['语料通路：文件替换麦克风样本（不外放）。「未判」的判据不计为通过。'],
    summary: {
      platform: 'android',
      device: values.device,
      head,
      microphone: 'file',
      startedAt: stamp,
    },
    results,
  }),
);
