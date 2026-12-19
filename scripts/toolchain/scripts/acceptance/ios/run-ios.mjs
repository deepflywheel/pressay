#!/usr/bin/env node
/**
 * Runs the scripted iPhone acceptance cases against a Debug build on a connected device.
 *
 *   node scripts/toolchain/scripts/acceptance/ios/run-ios.mjs --device <udid> [--only D2,D7] [--list]
 *
 * Preconditions: the Debug app (it contains the acceptance microphone file substitute) is
 * installed and signed in, the Pressay keyboard is enabled with full access, the development
 * stack the app talks to is up, and the device driver is serving (driver.mjs serve). The phone
 * must stay unlocked. Exit code: 0 all criteria passed, 3 none failed but some were not judged,
 * 1 a failure.
 *
 * --own-network   the runner forwards the backend port to the device itself for the whole run, so
 *                 network cases (R4–R8) can cut, stall or slow it; stop any other forward first.
 * --dev-db <name> container of the local development database; O1 resets the second account's iOS
 *                 onboarding flag there and sets it back afterwards.
 * --policy-db <name> container of the development database whose client version policy I8 changes
 *                 and restores (mobile/policy.mjs).
 * --fresh-app     force-quits and reopens Pressay before every case, not only the cold ones (COLD_CASES).
 * Permission cases change Pressay's switches in the Settings application and restore them.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runCases, selectCases, writeResults } from '../report.mjs';
import { CASES as SHARED_CASES, createContext, sleep } from '../mobile/cases.mjs';
import { CASES as VOICE_CASES } from '../mobile/cases-voice.mjs';
import { CASES as IOS_CASES } from './cases-ios.mjs';
import { createIosHost } from './ios-host.mjs';
import { createPolicy } from '../mobile/policy.mjs';

const CASES = [...SHARED_CASES, ...IOS_CASES];

/**
 * Cases that start with a cold Pressay process. Dictation degrades with each run inside one app
 * process on the Debug build (field notes 2026-12-13), so every case that dictates through the
 * keyboard (all of mobile/cases-voice.mjs) and the iOS cases that dictate or need a first launch
 * (R2, R3, R4, O1) get a fresh process; settings, account and history cases keep the warm one.
 */
const COLD_CASES = new Set([...VOICE_CASES.map((item) => item.id), 'R2', 'R3', 'R4', 'O1']);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const { values } = parseArgs({
  options: {
    only: { type: 'string' },
    device: { type: 'string' },
    bundle: { type: 'string', default: 'com.deepflywheel.pressay' },
    port: { type: 'string', default: '8100' },
    skip: { type: 'string' },
    account: { type: 'string', default: 'dev@df.test' },
    'second-account': { type: 'string' },
    'candidate-package': { type: 'string' },
    'previous-package': { type: 'string' },
    'delete-second-account': { type: 'boolean', default: false },
    'candidate-version': { type: 'string' },
    'backend-port': { type: 'string', default: '10040' },
    'lan-host': { type: 'string' },
    'no-passcode': { type: 'boolean', default: false },
    'own-network': { type: 'boolean', default: false },
    'dev-db': { type: 'string' },
    'policy-db': { type: 'string' },
    'fresh-app': { type: 'boolean', default: false },
    voice: { type: 'string', default: 'Tingting' },
    out: { type: 'string' },
    list: { type: 'boolean', default: false },
  },
});
if (values.list) {
  for (const item of CASES) console.log(`${item.id}\t${item.title}`);
  process.exit(0);
}
if (!values.device) throw new Error('--device <udid> is required');
const selected = selectCases(CASES, {
  only: values.only,
  skip: values.skip,
  platform: 'ios',
});

const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
  cwd: root,
  encoding: 'utf8',
}).trim();
const stamp = new Date().toISOString().replace(/[-:]/gu, '').slice(0, 15);
const out = path.resolve(
  values.out ?? path.join(root, 'artifacts/acceptance/ios', `${head}-${stamp}`),
);
mkdirSync(out, { recursive: true });
const host = createIosHost({
  device: values.device,
  bundle: values.bundle,
  port: Number(values.port),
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
  lanHost: values['lan-host'],
  passcode: values['no-passcode'] ? false : undefined,
  // Container of the local development database; O1 resets an account's onboarding flag there.
  devDb: values['dev-db'] ?? null,
  workDir: path.join(root, 'artifacts/acceptance/ios/work'),
});
// With --own-network the host forwards the backend port for the whole run, so network cases can
// cut or slow it; nothing else may forward that port meanwhile.
if (values['own-network']) await host.device.network('online');
if (values['policy-db']) host.policy = createPolicy({ container: values['policy-db'] });
else host.limits.policy = '没有给出开发后端数据库容器（--policy-db），改不了版本策略';
if (!(await host.ready())) {
  console.error(
    'The iPhone driver does not answer. Start `driver.mjs serve`, unlock the phone, and approve UI automation if the phone asks.',
  );
  process.exit(2);
}

const results = await runCases({
  cases: selected,
  out,
  makeContext: (directory) => createContext(host, directory),
  // Once the Pressay keyboard has left the system list, nothing more can be judged: stop the run.
  beforeCase: async (item) => {
    if (host.keyboardGone) throw new Error('Pressay 键盘已从系统已启用键盘列表消失，整轮在此停止');
    // A fresh process for the cold cases (COLD_CASES), or for every case with --fresh-app. The
    // degradation itself is reported on its own, not decided by each case.
    if (values['fresh-app'] || COLD_CASES.has(item.id)) {
      await host.app.kill();
      await host.app.open();
      await sleep(3000);
    }
  },
  afterCase: async (item) => {
    await host.settle().catch(() => {});
    const actions = host.takeActions();
    if (actions.length) {
      writeFileSync(path.join(out, item.id, 'script-actions.txt'), `${actions.join('\n')}\n`);
    }
    if (host.keyboardGone && !existsSync(path.join(out, 'keyboard-gone.json'))) {
      writeFileSync(
        path.join(out, 'keyboard-gone.json'),
        `${JSON.stringify({ case: item.id, ...host.keyboardGone }, null, 2)}\n`,
      );
    }
    await sleep(1500);
  },
});
process.exit(
  writeResults({
    out,
    title: `iPhone 验收脚本结果（${head}）`,
    notes: [
      '语料通路：文件替换麦克风样本（不外放）。「未判」的判据不计为通过。',
      values['fresh-app']
        ? '每条用例前强退并重开 Pressay（--fresh-app）：同一进程内连续口述会逐次变差，这一缺陷单独记录，不由各用例代判。'
        : '口述类用例（cases-voice 与 R2、R3、R4、O1）前强退并重开 Pressay：同一进程内连续口述会逐次变差，这一缺陷单独记录，不由各用例代判。',
    ],
    summary: { platform: 'ios', device: values.device, head, microphone: 'file', startedAt: stamp },
    results,
  }),
);
