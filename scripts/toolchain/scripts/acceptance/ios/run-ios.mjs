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
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runCases, selectCases, writeResults } from '../report.mjs';
import { CASES, createContext, sleep } from '../mobile/cases.mjs';
import { createIosHost } from './ios-host.mjs';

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
    'settings-script': { type: 'boolean', default: false },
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
  settingsScript: values['settings-script'],
  workDir: path.join(root, 'artifacts/acceptance/ios/work'),
});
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
  beforeCase: () => {
    if (host.keyboardGone) throw new Error('Pressay 键盘已从系统已启用键盘列表消失，整轮在此停止');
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
    notes: ['语料通路：文件替换麦克风样本（不外放）。「未判」的判据不计为通过。'],
    summary: { platform: 'ios', device: values.device, head, microphone: 'file', startedAt: stamp },
    results,
  }),
);
