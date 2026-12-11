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
import { runCases, writeResults } from '../report.mjs';
import { CASES, createContext } from './cases.mjs';
import { sleep } from './host-shared.mjs';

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
    out: { type: 'string' },
    'keep-candidate': { type: 'boolean', default: false },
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

const selected = values.only
  ? values.only.split(',').map((id) => {
      const found = CASES.find((item) => item.id === id.trim());
      if (!found) throw new Error(`unknown case ${id}; use --list`);
      return found;
    })
  : CASES;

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
});

host.prepare();
// The first delivery after a start is recorded on its own line of the report. On Windows it has
// been seen to fall back to the clipboard; judged here, it does not land on whichever case runs
// first.
let startupDelivery = null;
if (!host.running() || !host.instrumented()) {
  if (host.running()) await host.quit();
  await host.launch();
  mkdirSync(path.join(out, 'startup'), { recursive: true });
  const startup = createContext(host, path.join(out, 'startup'));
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
    makeContext: (directory) => createContext(host, directory),
    beforeCase: async () => {
      if (!host.running()) await host.launch();
    },
    afterCase: async () => {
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
  if (host.running()) {
    await host
      .bridge(
        `window.pressay.settings.update({ preferences: { translationLanguages: ${JSON.stringify(original.translationLanguages)} } })`,
      )
      .catch(() => {});
    if (!values['keep-candidate']) await host.quit().catch(() => {});
  }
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
