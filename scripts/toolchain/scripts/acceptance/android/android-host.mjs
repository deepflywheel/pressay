/**
 * Android host driver for the scripted mobile acceptance cases.
 *
 * Everything goes through adb: taps by the accessibility label of the Pressay keyboard's buttons
 * (read with `uiautomator dump --windows`, which includes the input method window), the target
 * text from the target application's edit field, and speech as a WAV file copied into the Debug
 * app's private files, which the build substitutes for microphone samples.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { sleep } from '../mobile/cases.mjs';
import { createCorpus } from '../mobile/speech.mjs';

const DEVICE_FILE = '/data/local/tmp/pressay-acceptance';
const LABELS = { START: '点击说话', STOP: '再次点击以完成', CANCEL: '取消录音', COMMAND: '帮我写' };

/** A button's label holds its name, with a mode prefix or a state description around it. */
const named = (label, name) => label.includes(name);

const decode = (value) =>
  value
    .replace(/&#(\d+);/gu, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&amp;/gu, '&');

/** Nodes of a uiautomator dump with the attributes the cases use. */
function parseNodes(xml) {
  const nodes = [];
  for (const [tag] of xml.matchAll(/<node [^>]*>/gu)) {
    const attribute = (name) => decode(new RegExp(` ${name}="([^"]*)"`, 'u').exec(tag)?.[1] ?? '');
    const bounds = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/u.exec(attribute('bounds'));
    if (!bounds) continue;
    const [left, top, right, bottom] = bounds.slice(1).map(Number);
    nodes.push({
      // An empty field reports its placeholder as text; the hint attribute tells them apart.
      text: attribute('text') === attribute('hint') ? '' : attribute('text'),
      label: attribute('content-desc'),
      type: attribute('class'),
      owner: attribute('package'),
      x: Math.round((left + right) / 2),
      y: Math.round((top + bottom) / 2),
    });
  }
  return nodes;
}

export function createAndroidHost(options) {
  const { adb, device, bundle, target, workDir, voice } = options;
  const targetPackage = target.split('/')[0];

  const run = (args, { binary = false } = {}) => {
    const result = spawnSync(adb, ['-s', device, ...args], {
      encoding: binary ? 'buffer' : 'utf8',
      maxBuffer: 1 << 28,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`adb ${args.join(' ')} failed: ${String(result.stderr || result.stdout)}`);
    }
    return result.stdout;
  };
  const shell = (command) => run(['shell', command]);

  /** Dumps the interface; `windows` adds every window, the keyboard's included. */
  const dump = (windows) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const xml = shell(
        `uiautomator dump ${windows ? '--windows ' : ''}${DEVICE_FILE}.xml >/dev/null 2>&1; cat ${DEVICE_FILE}.xml`,
      );
      if (xml.includes('<node')) return parseNodes(xml);
    }
    return [];
  };
  const tap = (node) => shell(`input tap ${node.x} ${node.y}`);
  const field = (nodes) =>
    nodes.find((node) => node.owner === targetPackage && node.type.endsWith('EditText'));

  const host = {
    options,
    labels: LABELS,

    ready() {
      const result = spawnSync(adb, ['-s', device, 'get-state'], { encoding: 'utf8' });
      return result.status === 0 && result.stdout.trim() === 'device';
    },

    screenshot: async () => run(['exec-out', 'screencap', '-p'], { binary: true }),

    // --- speech ------------------------------------------------------------------------------

    speech: {
      ...createCorpus({ directory: path.join(workDir, 'corpus'), voice }),
      /** Makes `file` what the app and its keyboard capture from the next recording on. */
      load(file) {
        run(['push', file, `${DEVICE_FILE}.wav`]);
        shell(`run-as ${bundle} cp ${DEVICE_FILE}.wav files/acceptance-microphone.wav`);
      },
    },

    // --- keyboard and target -----------------------------------------------------------------

    keyboard: {
      /** Labels of the Pressay keyboard's buttons that are on screen. */
      async labels() {
        return dump(true)
          .filter((node) => node.owner === bundle && node.label)
          .map((node) => node.label);
      },
      has: async (label) => (await host.keyboard.labels()).some((item) => named(item, label)),
      async tap(label) {
        const node = dump(true).find((item) => item.owner === bundle && named(item.label, label));
        if (!node) return { ok: false, error: `not found: ${label}` };
        tap(node);
        return { ok: true };
      },
    },

    target: {
      text: async () => field(dump(false))?.text ?? '',
      /** Restarts the target application with an empty, focused field and the voice keyboard up. */
      async open() {
        shell(`am start -S -W -n ${target} >/dev/null`);
        await sleep(1500);
        const input = field(dump(false));
        if (!input) throw new Error(`no edit field in ${target}`);
        tap(input);
        await sleep(1500);
        if (input.text) {
          shell('input keycombination 113 29; input keyevent 67');
          await sleep(500);
        }
        for (let attempt = 0; attempt < 8; attempt += 1) {
          if (await host.keyboard.has(LABELS.START)) return;
          await sleep(1500);
        }
        throw new Error('the Pressay voice keyboard did not appear');
      },
      /** Types ASCII text into the focused field. */
      async type(value) {
        shell(`input text '${value.replace(/'/gu, '').replace(/ /gu, '%s')}'`);
        await sleep(600);
      },
    },

    // --- Pressay app -----------------------------------------------------------------------------

    app: {
      /** Texts of the newest history entries, newest first (time prefix removed). */
      async history(limit = 3) {
        shell(`monkey -p ${bundle} -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1`);
        await sleep(2500);
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const tab = dump(false).find(
            (node) => node.owner === bundle && node.label === '历史记录',
          );
          if (tab) tap(tab);
          await sleep(2500);
          const rows = dump(false)
            .filter((node) => node.owner === bundle && /^\d{1,2}:\d{2}, /u.test(node.label))
            .map((node) => node.label.replace(/^\d{1,2}:\d{2}, /u, ''));
          if (rows.length > 0) return rows.slice(0, limit);
        }
        return [];
      },
    },
  };
  return host;
}
