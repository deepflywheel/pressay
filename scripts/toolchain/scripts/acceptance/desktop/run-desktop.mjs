#!/usr/bin/env node
/**
 * Runs the scripted desktop acceptance cases against a running development candidate and writes a
 * per-case verdict with evidence paths.
 *
 *   node scripts/toolchain/scripts/acceptance/desktop/run-desktop.mjs [options]
 *
 *   --only D10,T14        run only these cases (default: all)
 *   --app-root <path>     product checkout whose development shell and diagnostic log to use
 *   --voice-key <name>    modifier bound to dictation on the candidate (default fn; ralt on Windows)
 *   --translate-modifier  second modifier of the translation shortcut (default lshift; rshift on Windows)
 *   --voice <name>        system voice that renders the speech files
 *   --rounds <n>          rounds for T14 (default 20)
 *   --skip D19,C13        leave these cases out of a full run
 *   --backend-port <n>    development backend the fault proxy forwards to (default 10040)
 *   --proxy-port <n>      local port of the fault proxy the candidate is pointed at (default 10048)
 *   --web-url <url>       development website, for the cases that hand over to a browser
 *   --speaker             allow the cases that play speech through the loudspeaker (D13)
 *   --keep-candidate      leave the instrumented candidate running afterwards
 *   --list                print the case identifiers and exit
 *
 * The backend and the renderer dev server must already be up (start the development stack first).
 * The runner restarts only the desktop shell, with a WAV file as the microphone and a local
 * debugging port. It takes the foreground and sends synthetic keys: do not use the machine while
 * it runs. On Windows it must be started inside the interactive desktop session. Exit code: 0 all criteria passed, 3 none failed but some were not judged, 1 a failure.
 */
import { mkdirSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { runCases, selectCases, writeResults } from '../report.mjs';
import { createFaultProxy } from '../fault-proxy.mjs';
import { CASES as CORE_CASES, createContext } from './cases.mjs';
import { CASES as ACCOUNT_CASES, ensureSignedIn } from './cases-account.mjs';
import { CASES as APP_CASES } from './cases-apps.mjs';
import { CASES as DELIVERY_CASES } from './cases-delivery.mjs';
import { CASES as LONG_CASES } from './cases-long.mjs';
import { CASES as NETWORK_CASES } from './cases-network.mjs';
import { CASES as WINDOW_CASES } from './cases-windows.mjs';
import { CASES as WINDOWS_APP_CASES } from './cases-windows-apps.mjs';
import { sleep } from './host-shared.mjs';

const CASES = [
  ...CORE_CASES,
  ...DELIVERY_CASES,
  ...WINDOW_CASES,
  ...ACCOUNT_CASES,
  ...NETWORK_CASES,
  ...APP_CASES,
  ...WINDOWS_APP_CASES,
  ...LONG_CASES,
];

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

const { values } = parseArgs({
  options: {
    only: { type: 'string' },
    'app-root': { type: 'string', default: repositoryRoot },
    'voice-key': { type: 'string' },
    'translate-modifier': { type: 'string' },
    'debug-port': { type: 'string', default: '10049' },
    'renderer-url': { type: 'string', default: 'http://localhost:10044/' },
    voice: { type: 'string' },
    rounds: { type: 'string', default: '20' },
    skip: { type: 'string' },
    'backend-port': { type: 'string', default: '10040' },
    'proxy-port': { type: 'string', default: '10048' },
    'web-url': { type: 'string', default: 'http://127.0.0.1:10041' },
    speaker: { type: 'boolean', default: false },
    out: { type: 'string' },
    'keep-candidate': { type: 'boolean', default: false },
    account: { type: 'string' },
    // Development database container, for the client version policy rows of I5.
    'db-container': { type: 'string' },
    // A signed candidate disk image for I6.
    dmg: { type: 'string' },
    list: { type: 'boolean', default: false },
  },
});

if (values.list) {
  for (const item of CASES) console.log(`${item.id}\t${item.title}`);
  process.exit(0);
}
const PLATFORMS = {
  darwin: {
    name: 'macos',
    label: 'macOS',
    voiceKey: 'fn',
    translateModifier: 'lshift',
    voice: 'Tingting',
    create: async (options) => (await import('./macos-host.mjs')).createMacHost(options),
  },
  win32: {
    name: 'windows',
    label: 'Windows',
    voiceKey: 'ralt',
    translateModifier: 'rshift',
    voice: 'Microsoft Huihui Desktop',
    create: async (options) => (await import('./windows-host.mjs')).createWindowsHost(options),
  },
};
const platform = PLATFORMS[process.platform];
if (!platform) {
  console.error(`No desktop host driver for ${process.platform}.`);
  process.exit(2);
}

const selected = selectCases(CASES, {
  only: values.only,
  skip: values.skip,
  platform: process.platform,
});

const appRoot = path.resolve(values['app-root']);
const head = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
  cwd: appRoot,
  encoding: 'utf8',
}).trim();
const stamp = new Date().toISOString().replace(/[-:]/gu, '').slice(0, 15);
const out = path.resolve(
  values.out ??
    path.join(repositoryRoot, `artifacts/acceptance/desktop-${platform.name}`, `${head}-${stamp}`),
);
mkdirSync(out, { recursive: true });

const host = await platform.create({
  appRoot,
  workDir: path.join(repositoryRoot, `artifacts/acceptance/desktop-${platform.name}/work`),
  voiceKey: values['voice-key'] ?? platform.voiceKey,
  translateModifier: values['translate-modifier'] ?? platform.translateModifier,
  debugPort: Number(values['debug-port']),
  rendererUrl: values['renderer-url'],
  voice: values.voice ?? platform.voice,
  rounds: Number(values.rounds),
  webUrl: values['web-url'],
  speaker: values.speaker,
  backendPort: Number(values['backend-port']),
  dbContainer: values['db-container'],
  dmg: values.dmg,
});

// The candidate always reaches the backend through the fault proxy, so a network case changes
// the proxy's mode instead of restarting the candidate or touching the machine's network.
const proxy = await createFaultProxy({
  listenPort: Number(values['proxy-port']),
  targetPort: Number(values['backend-port']),
});
host.launchDefaults = {
  env: { PRESSAY_API_BASE_URL: proxy.url },
  args: [`--pressay-acceptance-proxy=${proxy.port}`],
};
const context = (directory) => Object.assign(createContext(host, directory), { network: proxy });

host.prepare();
// The first delivery after a start is recorded on its own line of the report. On Windows it has
// been seen to fall back to the clipboard; judged here, it does not land on whichever case runs
// first.
let startupDelivery = null;
const startupDeliveryNeeded = !host.running() || !host.instrumented();
if (startupDeliveryNeeded) {
  if (host.running()) await host.quit();
  await host.launch();
}
// `--account` runs the cases as another development test account (one whose usage no other
// device is changing at the time); the account signed in before is put back at the end.
const signedIn = await ensureSignedIn(host, values.account);
console.log(`account: ${signedIn.email}`);
if (startupDeliveryNeeded) {
  mkdirSync(path.join(out, 'startup'), { recursive: true });
  const startup = context(path.join(out, 'startup'));
  try {
    await host.editor.open();
    const run = await startup.voice({
      say: '启动后的第一次口述',
      expectFrontmost: host.editorName,
    });
    startup.evidence('events.json', run.events);
    startupDelivery = run.outcome ?? run.terminal ?? 'none';
  } catch (error) {
    startupDelivery = `error: ${error.message}`;
  }
  host.keys.release();
  host.editor.closeAll();
  console.log(`startup delivery: ${startupDelivery}`);
}
const original = (await host.bridge('window.pressay.settings.get()')).preferences;
let results = [];
try {
  results = await runCases({
    cases: selected,
    out,
    makeContext: context,
    beforeCase: async () => {
      await proxy.set('pass');
      // A case may leave the candidate stopped or started with one-off options.
      if (host.running() && host.dirty) await host.quit();
      if (!host.running()) await host.launch();
    },
    afterCase: async () => {
      await proxy.set('pass');
      host.keys.release();
      try {
        host.editor.closeAll();
      } catch {
        // the editor may not be running
      }
      await sleep(1500);
    },
  });
} finally {
  if (values.account && signedIn.previous && signedIn.previous !== signedIn.email) {
    if (!host.running()) await host.launch();
    await ensureSignedIn(host, signedIn.previous).catch((error) =>
      console.log(`could not sign back in to ${signedIn.previous}: ${error.message}`),
    );
  }
  if (host.running()) {
    await host
      .bridge(
        `window.pressay.settings.update({ preferences: { translationLanguages: ${JSON.stringify(original.translationLanguages)} } })`,
      )
      .catch(() => {});
    if (!values['keep-candidate']) await host.quit().catch(() => {});
  }
  await proxy.close();
}

process.exit(
  writeResults({
    out,
    title: `桌面验收脚本结果（${platform.label}，${head}）`,
    notes: [
      '语料通路：文件麦克风（不外放）。「未判」的判据需要真实麦克风或聊天宿主，不计为通过。',
      ...(startupDelivery
        ? [
            `启动后首次交付：${startupDelivery === 'inserted' ? '写入目标' : `未写入目标（${startupDelivery}）`}。此项单列，不计入下面任何用例。`,
          ]
        : []),
    ],
    summary: {
      platform: platform.name,
      host: hostname(),
      head,
      appRoot,
      microphone: 'file',
      startupDelivery,
      startedAt: stamp,
    },
    results,
  }),
);
