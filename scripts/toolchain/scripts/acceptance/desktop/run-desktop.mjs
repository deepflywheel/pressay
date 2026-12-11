#!/usr/bin/env node
/**
 * Runs the scripted desktop acceptance cases against a running development candidate and writes a
 * per-case verdict with evidence paths.
 *
 *   node scripts/toolchain/scripts/acceptance/desktop/run-desktop.mjs [options]
 *
 *   --only D10,T14        run only these cases (default: all)
 *   --app-root <path>     product checkout whose development shell and diagnostic log to use
 *   --voice-key <name>    modifier bound to dictation on the candidate (default fn)
 *   --translate-modifier  second modifier of the translation shortcut (default lshift)
 *   --rounds <n>          rounds for T14 (default 20)
 *   --keep-candidate      leave the instrumented candidate running afterwards
 *   --list                print the case identifiers and exit
 *
 * The backend and the renderer dev server must already be up (start the development stack first).
 * The runner restarts only the desktop shell, with a WAV file as the microphone and a local
 * debugging port. It takes the foreground and sends synthetic keys: do not use the machine while
 * it runs. Exit code: 0 all criteria passed, 3 none failed but some were not judged, 1 a failure.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { CASES, createContext } from './cases.mjs';
import { createMacHost, sleep } from './macos-host.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');

const { values } = parseArgs({
  options: {
    only: { type: 'string' },
    'app-root': { type: 'string', default: repositoryRoot },
    'voice-key': { type: 'string', default: 'fn' },
    'translate-modifier': { type: 'string', default: 'lshift' },
    'debug-port': { type: 'string', default: '10049' },
    'renderer-url': { type: 'string', default: 'http://localhost:10044/' },
    voice: { type: 'string', default: 'Tingting' },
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
if (process.platform !== 'darwin') {
  console.error('This runner drives macOS only; the Windows driver is not written yet.');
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
  values.out ?? path.join(repositoryRoot, 'artifacts/acceptance/desktop-macos', `${head}-${stamp}`),
);
mkdirSync(out, { recursive: true });

const host = createMacHost({
  appRoot,
  workDir: path.join(repositoryRoot, 'artifacts/acceptance/desktop-macos/work'),
  voiceKey: values['voice-key'],
  translateModifier: values['translate-modifier'],
  debugPort: Number(values['debug-port']),
  rendererUrl: values['renderer-url'],
  voice: values.voice,
  rounds: Number(values.rounds),
});

const verdict = (checks) => {
  if (checks.some((check) => check.status === 'fail')) return 'fail';
  if (checks.length === 0) return 'error';
  return checks.some((check) => check.status === 'skipped') ? 'partial' : 'pass';
};
const MARK = { pass: '通过', fail: '失败', partial: '部分', error: '出错', skipped: '未判' };

host.prepare();
if (!host.running() || !host.instrumented()) {
  if (host.running()) await host.quit();
  await host.launch();
}
const original = (await host.bridge('window.pressay.settings.get()')).preferences;
const results = [];
try {
  for (const item of selected) {
    const directory = path.join(out, item.id);
    mkdirSync(directory, { recursive: true });
    const context = createContext(host, directory);
    const startedAt = Date.now();
    let error = null;
    process.stdout.write(`${item.id} … `);
    try {
      if (!host.running()) await host.launch();
      await item.run(context);
    } catch (caught) {
      error = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught);
      context.fail('脚本执行出错', error.split('\n')[0]);
    } finally {
      host.keys.release();
      try {
        host.textEdit.closeAll();
      } catch {
        // TextEdit may not be running
      }
    }
    const result = {
      id: item.id,
      title: item.title,
      status: error ? 'error' : verdict(context.checks),
      seconds: Math.round((Date.now() - startedAt) / 1000),
      checks: context.checks,
      observations: context.observations,
      error,
      evidence: path.relative(out, directory),
    };
    writeFileSync(path.join(directory, 'result.json'), JSON.stringify(result, null, 2));
    results.push(result);
    console.log(`${MARK[result.status]}（${result.seconds} 秒）`);
    for (const check of result.checks.filter((entry) => entry.status !== 'pass')) {
      console.log(
        `    ${MARK[check.status]}：${check.name}${check.detail ? ` — ${check.detail}` : ''}`,
      );
    }
    await sleep(1500);
  }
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

const summary = {
  platform: 'macos',
  host: hostname(),
  head,
  appRoot,
  microphone: 'file',
  startedAt: stamp,
  totals: Object.fromEntries(
    ['pass', 'partial', 'fail', 'error'].map((status) => [
      status,
      results.filter((result) => result.status === status).length,
    ]),
  ),
  results,
};
writeFileSync(path.join(out, 'results.json'), JSON.stringify(summary, null, 2));
const lines = [
  `# 桌面验收脚本结果（macOS，${head}）`,
  '',
  `- 语料通路：文件麦克风（不外放）。「未判」的判据需要真实麦克风或聊天宿主，不计为通过。`,
  `- 证据目录：\`${out}\``,
  '',
  '| 用例 | 结论 | 耗时 | 未通过或未判的判据 |',
  '| --- | --- | --- | --- |',
  ...results.map((result) => {
    const open = result.checks
      .filter((check) => check.status !== 'pass')
      .map(
        (check) =>
          `${MARK[check.status]}：${check.name}${check.detail ? `（${check.detail.replace(/\|/gu, '／')}）` : ''}`,
      )
      .join('<br>');
    return `| ${result.id} | ${MARK[result.status]} | ${result.seconds} 秒 | ${open || '—'} |`;
  }),
  '',
];
writeFileSync(path.join(out, 'results.md'), lines.join('\n'));
console.log(`\n${JSON.stringify(summary.totals)}\n${path.join(out, 'results.md')}`);
// 0: every criterion passed. 3: nothing failed but some criteria were not judged. 1: a failure.
const failed = results.some((result) => result.status === 'fail' || result.status === 'error');
process.exit(failed ? 1 : results.some((result) => result.status === 'partial') ? 3 : 0);
