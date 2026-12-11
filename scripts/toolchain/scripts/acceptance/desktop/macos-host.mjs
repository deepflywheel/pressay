/**
 * macOS host driver for the desktop acceptance runner.
 *
 * It drives the candidate the way a user does: global shortcuts are synthetic HID events, speech is
 * a WAV file that Chromium serves as the microphone (real recognition, real backend, no speaker),
 * and verdicts come from three independent places: the target application's text, the desktop
 * diagnostic log, and the application's own bridge (history, dictionary, settings) over the
 * Chromium debugging port.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const KEY = { escape: 53, z: 6, a: 0, up: 126, down: 125, left: 123, right: 124, return: 36 };

function run(command, args, options = {}) {
  // pbcopy and pbpaste fall back to a legacy encoding without a UTF-8 locale.
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    env: { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' },
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

const osascript = (...lines) =>
  run(
    'osascript',
    lines.flatMap((line) => ['-e', line]),
  );

export function createMacHost(options) {
  const { appRoot, workDir, voiceKey, translateModifier, debugPort } = options;
  mkdirSync(workDir, { recursive: true });
  const tool = path.join(workDir, 'host-tool');
  const microphone = path.join(workDir, 'microphone.wav');
  const corpus = path.join(workDir, 'corpus');
  mkdirSync(corpus, { recursive: true });
  const devlog = path.join(appRoot, 'artifacts/devlogs/desktop.ndjson');
  const executable = path.join(
    appRoot,
    'artifacts/desktop/runtime-shells/dev/Pressay Dev.app/Contents/MacOS/Pressay Dev',
  );
  const pattern = 'Pressay Dev.app/Contents/MacOS/Pressay Dev';

  const key = (...args) => run(tool, args.map(String));

  const pids = (match) => {
    const result = spawnSync('pgrep', ['-f', match], { encoding: 'utf8' });
    return result.stdout.split('\n').filter(Boolean).map(Number);
  };

  /** Debuggable renderers; empty while the candidate is still starting. */
  const pages = async () => {
    try {
      return await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
    } catch {
      return [];
    }
  };

  /** Evaluates an expression in a renderer that has the desktop bridge and returns its JSON value. */
  async function bridge(expression, page = 'hub.html') {
    const list = await pages();
    const target = list.find((item) => item.url.includes(page)) ?? list[0];
    if (!target)
      throw new Error('no debuggable renderer; is the candidate running with the debug port?');
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    try {
      const reply = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('renderer evaluation timed out')), 20_000);
        socket.addEventListener('message', (event) => {
          const message = JSON.parse(event.data);
          if (message.id !== 1) return;
          clearTimeout(timer);
          resolve(message);
        });
        socket.send(
          JSON.stringify({
            id: 1,
            method: 'Runtime.evaluate',
            params: {
              expression: `(async () => JSON.stringify(await (${expression})))()`,
              awaitPromise: true,
              returnByValue: true,
            },
          }),
        );
      });
      if (reply.result?.exceptionDetails) {
        throw new Error(
          reply.result.exceptionDetails.exception?.description ?? 'renderer evaluation failed',
        );
      }
      const value = reply.result?.result?.value;
      return value === undefined ? undefined : JSON.parse(value);
    } finally {
      socket.close();
    }
  }

  const host = {
    options,
    devlog,
    microphone,
    KEY,

    prepare() {
      const sourceFile = path.join(here, 'host-tool.swift');
      if (!existsSync(tool) || statSync(tool).mtimeMs < statSync(sourceFile).mtimeMs) {
        run('swiftc', ['-O', sourceFile, '-o', tool]);
      }
    },

    // --- candidate process -------------------------------------------------------------------

    running: () => pids(pattern).length > 0,
    helperPids: () => pids('native/mac-helper/pressay-mac-helper'),

    async launch() {
      if (!existsSync(executable)) {
        throw new Error(
          `development shell missing at ${executable}; start the dev stack once first`,
        );
      }
      if (!existsSync(microphone)) await host.speech.silence(1);
      const log = openSync(path.join(workDir, 'candidate.log'), 'a');
      const child = spawn(
        executable,
        [
          path.join(appRoot, 'apps/desktop/scripts/dev/dev-electron-entry.mjs'),
          path.join(appRoot, 'artifacts/desktop/dist-dev/main/index.js'),
          '--no-sandbox',
          '--pressay-profile=development',
          '--use-fake-device-for-media-stream',
          `--use-file-for-fake-audio-capture=${microphone}%noloop`,
          `--remote-debugging-port=${debugPort}`,
        ],
        {
          cwd: path.join(appRoot, 'apps/desktop'),
          detached: true,
          stdio: ['ignore', log, log],
          env: {
            ...process.env,
            DEV_LOG_DIR: path.dirname(devlog),
            DEV_LOG_ENABLED: '1',
            PRESSAY_CAPTURE: '1',
            NODE_ENV: 'development',
            CI: '1',
            VITE_DEV_SERVER_URL: options.rendererUrl,
            DF_PORTS_LEASE_FILE: path.join(appRoot, 'artifacts/commands/dev/port-leases.json'),
          },
        },
      );
      child.unref();
      closeSync(log);
      const deadline = Date.now() + 40_000;
      while (Date.now() < deadline) {
        await sleep(500);
        const list = await pages();
        if (
          list.some((item) => item.url.includes('hub.html') || item.url.includes('capsule.html'))
        ) {
          await sleep(2500);
          return;
        }
      }
      throw new Error('candidate did not expose a renderer within 40 s');
    },

    async quit({ force = false } = {}) {
      for (const pid of pids(pattern)) {
        try {
          process.kill(pid, force ? 'SIGKILL' : 'SIGTERM');
        } catch {
          // already gone
        }
      }
      const deadline = Date.now() + 10_000;
      while (host.running() && Date.now() < deadline) await sleep(200);
      if (host.running()) throw new Error('candidate did not exit');
    },

    /** True when the running candidate was started with the file microphone and the debug port. */
    instrumented() {
      const result = spawnSync('pgrep', ['-fl', pattern], { encoding: 'utf8' });
      return (
        result.stdout.includes(`--use-file-for-fake-audio-capture=${microphone}%noloop`) &&
        result.stdout.includes(`--remote-debugging-port=${debugPort}`)
      );
    },

    bridge,

    // --- keys --------------------------------------------------------------------------------

    keys: {
      release: () => key('release'),
      voice: () => key('tap', voiceKey),
      translate: () => key('combo', voiceKey, translateModifier),
      command: () => key('combo', voiceKey, 'k49'),
      escape: () => key('key', KEY.escape),
      undo: () => key('key', KEY.z, 'lcmd'),
      redo: () => key('key', KEY.z, 'lcmd', 'lshift'),
      /** Selects `length` characters starting at `start` in a single-style text field. */
      select(start, length) {
        key('key', KEY.up, 'lcmd');
        if (start > 0) key('repeat', KEY.right, start);
        if (length > 0) key('repeat', KEY.right, length, 'lshift');
      },
      caretToEnd: () => key('key', KEY.down, 'lcmd'),
    },

    // --- speech ------------------------------------------------------------------------------

    speech: {
      /** Renders text offline with the system voice; nothing is played. Returns seconds. */
      render(text, { voice = options.voice, rate } = {}) {
        const name = createHash('sha256')
          .update(`${voice}|${rate ?? ''}|${text}`)
          .digest('hex');
        const file = path.join(corpus, `${name.slice(0, 16)}.wav`);
        if (!existsSync(file)) {
          run('say', [
            '-v',
            voice,
            ...(rate ? ['-r', String(rate)] : []),
            '-o',
            file,
            '--data-format=LEI16@48000',
            text,
          ]);
        }
        return { file, seconds: host.speech.duration(file) };
      },
      duration(file) {
        const info = run('afinfo', [file]);
        return Number(/estimated duration: ([\d.]+)/u.exec(info)?.[1] ?? 0);
      },
      /** Makes `file` what the microphone delivers from the next capture on. */
      load(file) {
        copyFileSync(file, microphone);
        return host.speech.duration(file);
      },
      say(text, renderOptions) {
        const rendered = host.speech.render(text, renderOptions);
        copyFileSync(rendered.file, microphone);
        return rendered.seconds;
      },
      async silence(seconds) {
        const file = path.join(corpus, `silence-${seconds}.wav`);
        if (!existsSync(file)) {
          const samples = Math.round(seconds * 48_000);
          const header = Buffer.alloc(44);
          header.write('RIFF', 0);
          header.writeUInt32LE(36 + samples * 2, 4);
          header.write('WAVEfmt ', 8);
          header.writeUInt32LE(16, 16);
          header.writeUInt16LE(1, 20);
          header.writeUInt16LE(1, 22);
          header.writeUInt32LE(48_000, 24);
          header.writeUInt32LE(96_000, 28);
          header.writeUInt16LE(2, 32);
          header.writeUInt16LE(16, 34);
          header.write('data', 36);
          header.writeUInt32LE(samples * 2, 40);
          writeFileSync(file, Buffer.concat([header, Buffer.alloc(samples * 2)]));
        }
        copyFileSync(file, microphone);
        return seconds;
      },
    },

    // --- target application and pasteboard -----------------------------------------------------

    frontmost: () =>
      osascript(
        'tell application "System Events" to get name of first process whose frontmost is true',
      ).trim(),

    textEdit: {
      async open(text = '') {
        osascript('tell application "TextEdit"', 'activate', 'make new document', 'end tell');
        await host.textEdit.activate();
        if (text) host.textEdit.set(text);
        await sleep(300);
      },
      /** Brings TextEdit to the front and confirms it; another app may grab the foreground. */
      async activate() {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          osascript('tell application "TextEdit" to activate');
          await sleep(700);
          if (host.frontmost() === 'TextEdit') return;
        }
        throw new Error(`TextEdit did not come to the front; frontmost is ${host.frontmost()}`);
      },
      get: () =>
        osascript('tell application "TextEdit" to get text of document 1').replace(/\n$/u, ''),
      set: (text) =>
        run('osascript', [
          '-e',
          'on run argv',
          '-e',
          'tell application "TextEdit" to set text of document 1 to (item 1 of argv)',
          '-e',
          'end run',
          text,
        ]),
      closeAll() {
        osascript('tell application "TextEdit" to close every document saving no');
      },
      async restart() {
        spawnSync('osascript', ['-e', 'tell application "TextEdit" to quit saving no']);
        await sleep(1500);
        await host.textEdit.open();
      },
    },

    finder: async () => {
      osascript('tell application "Finder" to activate');
      await sleep(600);
    },

    pasteboard: {
      getText: () => run('pbpaste', []),
      setText: (text) => run('pbcopy', [], { input: text }),
      fingerprint: () => key('pasteboard').trim(),
      setFile: (file) => key('pasteboard-file', file),
      setImage: (file) => key('pasteboard-image', file),
      setRichText(html) {
        const file = path.join(workDir, 'pasteboard.html');
        writeFileSync(file, `<meta charset="utf-8">${html}`);
        key('pasteboard-rich', file);
      },
    },

    // --- diagnostic log ------------------------------------------------------------------------

    log: {
      mark: () => (existsSync(devlog) ? readFileSync(devlog, 'utf8').split('\n').length - 1 : 0),
      since(mark) {
        if (!existsSync(devlog)) return [];
        return readFileSync(devlog, 'utf8')
          .split('\n')
          .slice(mark)
          .filter(Boolean)
          .flatMap((line) => {
            try {
              const entry = JSON.parse(line);
              const attributes = { ...entry.attributes };
              delete attributes['pressay.app'];
              return [{ time: entry.time, name: entry['event.name'] ?? '', attributes }];
            } catch {
              return [];
            }
          });
      },
    },
  };
  return host;
}
