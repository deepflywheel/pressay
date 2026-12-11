/**
 * HarmonyOS host driver for the scripted mobile acceptance cases.
 *
 * Everything goes through hdc: the interface is read with `uitest dumpLayout` (it includes the
 * input method window), taps go through `uitest uiInput`, and speech is a WAV file sent into the
 * debuggable app's sandbox, which the build substitutes for microphone samples.
 *
 * The keyboard's buttons carry no accessibility label on HarmonyOS, so they are found by the
 * status text and by geometry: the main voice button is the largest button, cancel is the topmost
 * button while recording, and the command key is the bottom-left button.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { sleep } from '../mobile/cases.mjs';
import { createCorpus } from '../mobile/speech.mjs';

const DEVICE_FILE = '/data/local/tmp/pressay-acceptance';
const NOTES = 'com.huawei.hmos.notepad';
const LABELS = { START: '点击说话', STOP: '再次点击以完成', CANCEL: '取消录音', COMMAND: '帮我写' };

/** Flattens a dumpLayout tree; every node carries the bundle and ability of its window. */
function parseNodes(json) {
  const nodes = [];
  const walk = (node, owner, ability) => {
    const attributes = node.attributes ?? {};
    const bounds = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/u.exec(attributes.bounds ?? '');
    if (bounds) {
      const [left, top, right, bottom] = bounds.slice(1).map(Number);
      nodes.push({
        text: attributes.text ?? '',
        type: attributes.type ?? '',
        id: attributes.id ?? '',
        owner,
        ability,
        left,
        top,
        area: (right - left) * (bottom - top),
        x: Math.round((left + right) / 2),
        y: Math.round((top + bottom) / 2),
      });
    }
    for (const child of node.children ?? []) walk(child, owner, ability);
  };
  for (const window of json.children ?? []) {
    walk(window, window.attributes?.bundleName ?? '', window.attributes?.abilityName ?? '');
  }
  return nodes;
}

export function createHarmonyHost(options) {
  const { hdc, device, bundle, workDir, voice } = options;
  mkdirSync(workDir, { recursive: true });

  const run = (args) => {
    const result = spawnSync(hdc, ['-t', device, ...args], {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
    });
    if (result.error) throw result.error;
    const output = `${result.stdout}${result.stderr}`;
    if (result.status !== 0 || /Not match target|\[Fail\]/u.test(output)) {
      throw new Error(`hdc ${args.join(' ')} failed: ${output.slice(0, 300)}`);
    }
    return result.stdout;
  };
  /** hdc drops the device for some seconds after certain layout dumps; wait and retry. */
  const shell = async (command) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return run(['shell', command]);
      } catch (error) {
        if (attempt >= 8) throw error;
        await sleep(3000);
      }
    }
  };
  const dump = async () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await shell(`uitest dumpLayout -p ${DEVICE_FILE}.json`);
      const text = await shell(`cat ${DEVICE_FILE}.json`);
      try {
        return parseNodes(JSON.parse(text));
      } catch {
        await sleep(1000);
      }
    }
    return [];
  };
  const tap = (node) => shell(`uitest uiInput click ${node.x} ${node.y}`);
  /** Nodes of the Pressay keyboard window (the app's own window belongs to EntryAbility). */
  const keyboard = async () =>
    (await dump()).filter((node) => node.owner === bundle && node.ability !== 'EntryAbility');
  const status = (nodes) => nodes.filter((node) => node.type === 'Text').map((node) => node.text);
  const recording = (nodes) => status(nodes).some((text) => text.includes(LABELS.STOP));
  const idle = (nodes) => status(nodes).some((text) => text.includes(LABELS.START));
  const body = (nodes) =>
    nodes.find((node) => node.owner === NOTES && node.id.startsWith('content_area'));

  const host = {
    options,
    labels: LABELS,
    screenshotExtension: 'jpeg',
    /**
     * A command run records through the input method's own microphone for its whole length, and
     * the input method's sandbox cannot see the acceptance file in the app's private storage.
     * Dictation hands over to the main app's capture (which plays the file) after about 0.2 s.
     */
    limits: {
      command:
        '鸿蒙的指令录音全程由输入法自己的麦克风采集，文件语料到不了，按清单正文用真实麦克风执行',
    },

    ready() {
      const result = spawnSync(hdc, ['list', 'targets'], { encoding: 'utf8' });
      return result.status === 0 && result.stdout.split(/\s+/u).includes(device);
    },

    async screenshot() {
      const local = path.join(workDir, 'screen.jpeg');
      await shell(`rm -f ${DEVICE_FILE}.jpeg; snapshot_display -f ${DEVICE_FILE}.jpeg`);
      run(['file', 'recv', `${DEVICE_FILE}.jpeg`, local]);
      return readFileSync(local);
    },

    speech: {
      ...createCorpus({ directory: path.join(workDir, 'corpus'), voice }),
      /** Makes `file` what the app and its keyboard capture from the next recording on. */
      load(file) {
        run([
          'file',
          'send',
          '-b',
          bundle,
          file,
          'data/storage/el2/base/haps/entry/files/acceptance-microphone.wav',
        ]);
      },
    },

    keyboard: {
      /** The states the keyboard is in, as the labels the shared cases ask for. */
      async labels() {
        const nodes = await keyboard();
        if (recording(nodes)) return [LABELS.STOP, LABELS.CANCEL];
        return idle(nodes) ? [LABELS.START, LABELS.COMMAND] : [];
      },
      has: async (label) => (await host.keyboard.labels()).includes(label),
      async tap(label) {
        const nodes = await keyboard();
        const buttons = nodes.filter((node) => node.type === 'Button');
        const active = recording(nodes);
        let node;
        if (label === LABELS.CANCEL && active) {
          node = buttons.toSorted((a, b) => a.top - b.top)[0];
        } else if (label === LABELS.COMMAND && idle(nodes)) {
          node = buttons.filter((item) => item.x < 300).toSorted((a, b) => b.top - a.top)[0];
        } else if ((label === LABELS.STOP && active) || (label === LABELS.START && idle(nodes))) {
          node = buttons.toSorted((a, b) => b.area - a.area)[0];
        }
        if (!node) return { ok: false, error: `not found: ${label}` };
        await tap(node);
        return { ok: true };
      },
    },

    target: {
      text: async () => body(await dump())?.text ?? '',
      /** Opens a new, empty note with the body focused and the voice keyboard up. */
      async open() {
        await shell(`aa force-stop ${NOTES}`);
        await shell(`aa start -b ${NOTES} -a MainAbility`);
        await sleep(2500);
        for (let attempt = 0; attempt < 4; attempt += 1) {
          const nodes = await dump();
          const create = nodes.find((node) => node.owner === NOTES && node.id === 'createNote');
          if (create) {
            await tap(create);
            break;
          }
          const quit = nodes.find((node) => node.owner === NOTES && node.id === 'quitEditor');
          await (quit ? tap(quit) : shell('uitest uiInput keyEvent Back'));
          await sleep(1500);
        }
        await sleep(2000);
        const input = body(await dump());
        if (!input) throw new Error('Notes: no note body after creating a note');
        await tap(input);
        for (let attempt = 0; attempt < 8; attempt += 1) {
          await sleep(1500);
          if (await host.keyboard.has(LABELS.START)) return;
        }
        throw new Error('the Pressay voice keyboard did not appear');
      },
      /** Types ASCII text at the caret. */
      async type(value) {
        await shell(`uitest uiInput text '${value.replace(/'/gu, '')}'`);
        await sleep(800);
      },
    },

    app: {
      /** Texts of the newest history entries, newest first (time prefix removed). */
      async history(limit = 3) {
        await shell(`aa start -b ${bundle} -a EntryAbility`);
        await sleep(2500);
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const nodes = (await dump()).filter((node) => node.owner === bundle);
          const tab = nodes.find((node) => node.type === 'Custom' && node.text === '历史记录');
          if (tab) await tap(tab);
          await sleep(2500);
          const rows = (await dump())
            .filter((node) => node.owner === bundle && node.type === 'Button')
            .filter((node) => /^\d{1,2}:\d{2}, /u.test(node.text))
            .map((node) => node.text.replace(/^\d{1,2}:\d{2}, /u, ''));
          if (rows.length > 0) return rows.slice(0, limit);
        }
        return [];
      },
    },
  };
  return host;
}
