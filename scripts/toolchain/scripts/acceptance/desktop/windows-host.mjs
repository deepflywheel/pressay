/**
 * Windows host driver for the desktop acceptance runner; same surface as the macOS driver.
 *
 * It must run inside the interactive desktop session (synthetic keys, clipboard, and window
 * focus do not cross sessions). Global shortcuts are SendInput events, speech is a WAV file that
 * Chromium serves as the microphone, the target application is Notepad, and verdicts come from
 * Notepad's text, the desktop diagnostic log, and the application's own bridge.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createBridge,
  createLog,
  createUi,
  sleep,
  wavSeconds,
  writeSilence,
} from './host-shared.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FRAMEWORK = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319';

/** The path `where` finds for a program name, or null. */
const which = (name) =>
  spawnSync('where', [name], { encoding: 'utf8' }).stdout?.split(/\r?\n/u)[0] || null;

export function createWindowsHost(options) {
  const { appRoot, workDir, voiceKey, translateModifier, debugPort } = options;
  mkdirSync(workDir, { recursive: true });
  const tool = path.join(workDir, 'host-tool.exe');
  const microphone = path.join(workDir, 'microphone.wav');
  const corpus = path.join(workDir, 'corpus');
  mkdirSync(corpus, { recursive: true });
  const devlog = path.join(appRoot, 'artifacts/devlogs/desktop.ndjson');
  const entry = path.join(appRoot, 'apps/desktop/scripts/dev/dev-electron-entry.mjs');
  const { pages, bridge } = createBridge(debugPort);

  const key = (args, input) => {
    const result = spawnSync(tool, args.map(String), { encoding: 'utf8', input });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`host-tool ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
    }
    return result.stdout;
  };

  /** Command lines of the candidate's main processes (not its renderer or utility children). */
  const candidates = () =>
    key(['processes', 'electron.exe'])
      .split('\n')
      .map((line) => line.split('\t'))
      .filter(([, command = '']) => command.includes(entry) && !command.includes('--type='))
      .map(([pid, command]) => ({ pid: Number(pid), command }));

  const host = {
    options,
    devlog,
    microphone,
    prepare() {
      const sourceFile = path.join(here, 'host-tool.cs');
      if (existsSync(tool) && statSync(tool).mtimeMs >= statSync(sourceFile).mtimeMs) return;
      const built = spawnSync(
        path.join(FRAMEWORK, 'csc.exe'),
        [
          '/nologo',
          '/optimize',
          `/out:${tool}`,
          '/r:System.Windows.Forms.dll',
          '/r:System.Drawing.dll',
          '/r:System.Management.dll',
          `/r:${path.join(FRAMEWORK, 'WPF', 'UIAutomationClient.dll')}`,
          `/r:${path.join(FRAMEWORK, 'WPF', 'UIAutomationTypes.dll')}`,
          `/r:${path.join(FRAMEWORK, 'WPF', 'WindowsBase.dll')}`,
          `/r:${path.join(FRAMEWORK, 'WPF', 'System.Speech.dll')}`,
          sourceFile,
        ],
        { encoding: 'utf8' },
      );
      if (built.status !== 0)
        throw new Error(`host-tool build failed: ${built.stdout}${built.stderr}`);
    },

    // --- candidate process -------------------------------------------------------------------

    running: () => candidates().length > 0,
    helperPids: () =>
      key(['processes', 'pressay-windows-helper.exe'])
        .split('\n')
        .filter(Boolean)
        .map((line) => Number(line.split('\t')[0])),

    async launch(overrides = {}) {
      const launchOptions = { ...host.launchDefaults, ...overrides };
      host.launched = launchOptions;
      host.dirty = Object.keys(overrides).length > 0;
      const executable = createRequire(path.join(appRoot, 'apps/desktop/package.json'))('electron');
      if (!existsSync(microphone)) await host.speech.silence(1);
      const log = openSync(path.join(workDir, 'candidate.log'), 'a');
      const child = spawn(
        executable,
        [
          entry,
          path.join(appRoot, 'artifacts/desktop/dist-dev/main/index.js'),
          '--no-sandbox',
          '--pressay-profile=development',
          ...(launchOptions.microphone === 'real'
            ? []
            : [
                '--use-fake-device-for-media-stream',
                `--use-file-for-fake-audio-capture=${microphone}%noloop`,
              ]),
          `--remote-debugging-port=${debugPort}`,
          ...(launchOptions.args ?? []),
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
            ...(launchOptions.env ?? {}),
          },
        },
      );
      child.unref();
      closeSync(log);
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        await sleep(500);
        const list = await pages();
        if (
          list.some((item) => item.url.includes('hub.html') || item.url.includes('capsule.html'))
        ) {
          // Known finding, not hidden by waiting longer: the first delivery after a start
          // intermittently falls back to the clipboard (injection reason paste_not_consumed, 4 of
          // 9 cold starts, none of the warm runs, same with a 15 s wait).
          await sleep(2500);
          return;
        }
      }
      throw new Error('candidate did not expose a renderer within 60 s');
    },

    /**
     * Ends the candidate without waiting. The development supervisor restarts a killed shell
     * after half a second; a launch issued right after this call takes the single instance lock
     * first, and the supervisor's replacement then exits on its own.
     */
    async quit() {
      for (const { pid } of candidates()) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F']);
    },

    /** True when the running candidate was started with the file microphone and the debug port. */
    instrumented: () =>
      candidates().some(
        ({ command }) =>
          command.includes(`--use-file-for-fake-audio-capture=${microphone}%noloop`) &&
          command.includes(`--remote-debugging-port=${debugPort}`) &&
          (host.launchDefaults.args ?? []).every((arg) => command.includes(arg)),
      ),

    bridge,
    ui: createUi(bridge, pages),
    /** Options every launch uses unless a case overrides them: `{ env, args, microphone }`. */
    launchDefaults: {},
    /** Options of the launch that produced the running candidate, or null when it was found running. */
    launched: null,
    /** True when the running candidate was started with one-off options; the runner restarts it. */
    dirty: false,
    /** Quits and starts the candidate again, with one-off launch options. */
    async relaunch(overrides = {}) {
      if (host.running()) await host.quit();
      await host.launch(overrides);
    },

    // --- keys --------------------------------------------------------------------------------

    keys: {
      release: () => key(['release']),
      voice: () => key(['tap', voiceKey]),
      translate: () => key(['combo', voiceKey, translateModifier]),
      command: () => key(['combo', voiceKey, 'space']),
      escape: () => key(['key', 'escape']),
      undo: () => key(['key', 'z', 'lctrl']),
      /** The classic edit control keeps one undo level and redoes with a second Ctrl+Z. */
      redo: () => key(['key', key(['front']).split('\t')[2] === 'Edit' ? 'z' : 'y', 'lctrl']),
      paste: () => key(['key', 'v', 'lctrl']),
      /** Raw key steps in order: `{ down }` or `{ up }` (a host-tool key name) or `{ wait }` in milliseconds. */
      sequence: (steps) =>
        key([
          'seq',
          ...steps.map((step) =>
            step.wait !== undefined
              ? `w:${step.wait}`
              : step.down
                ? `d:${step.down}`
                : `u:${step.up}`,
          ),
        ]),
      /** Selects `length` characters starting at `start`; offsets count a line break as one. */
      select(start, length) {
        const raw = key(['editor-get']);
        const offset = (index) => {
          let position = 0;
          for (let seen = 0; seen < index && position < raw.length; seen += 1) {
            position += raw.startsWith('\r\n', position) ? 2 : 1;
          }
          return position;
        };
        key(['editor-select', offset(start), offset(start + length) - offset(start)]);
      },
      caretToEnd: () => key(['editor-end']),
    },

    // --- speech ------------------------------------------------------------------------------

    speech: {
      /** Renders text offline with a system voice; nothing is played. */
      render(text, { voice = options.voice, rate } = {}) {
        const name = createHash('sha256')
          .update(`${voice}|${rate ?? ''}|${text}`)
          .digest('hex');
        const file = path.join(corpus, `${name.slice(0, 16)}.wav`);
        if (!existsSync(file)) key(['say', voice, file, ...(rate ? [rate] : [])], text);
        return { file, seconds: wavSeconds(file) };
      },
      duration: wavSeconds,
      /** Makes `file` what the microphone delivers from the next capture on. */
      load(file) {
        copyFileSync(file, microphone);
        return wavSeconds(file);
      },
      say(text, renderOptions) {
        const rendered = host.speech.render(text, renderOptions);
        copyFileSync(rendered.file, microphone);
        return rendered.seconds;
      },
      async silence(seconds) {
        const file = path.join(corpus, `silence-${seconds}.wav`);
        if (!existsSync(file)) writeSilence(file, seconds);
        copyFileSync(file, microphone);
        return seconds;
      },
    },

    // --- target application and clipboard ------------------------------------------------------

    frontmost() {
      const [name] = key(['front']).split('\t');
      return name.toLowerCase() === 'notepad' ? 'Notepad' : name;
    },

    /** Foreground process, window title, focused control class, and menu mode; for evidence. */
    focus: () => key(['front']).replace(/\t/gu, ' | '),

    /**
     * The focused element through UI Automation: its process, control type, and text when it
     * exposes one through the value or text pattern (`null` when it does not).
     */
    focused() {
      const [process = '', role = '', ...value] = key(['focused'])
        .replace(/\r?\n$/u, '')
        .split('\t');
      const text = value.join('\t').replace(/\r\n/gu, '\n');
      return { process, role, value: text === '<<no value>>' ? null : text };
    },

    /** Applications by process name (without .exe), as Windows names them. */
    apps: {
      installed: (name) => host.apps.running(name) || Boolean(which(name)),
      running: (name) => key(['processes', `${name}.exe`]).trim() !== '',
      async activate(name) {
        for (let attempt = 0; attempt < 10; attempt += 1) {
          if (spawnSync(tool, ['activate', name]).status === 0) {
            await sleep(500);
            if (host.frontmost().toLowerCase() === name.toLowerCase()) return;
          }
          await sleep(700);
        }
        throw new Error(`${name} did not come to the front; frontmost is ${host.frontmost()}`);
      },
      quit(name) {
        spawnSync('taskkill', ['/IM', `${name}.exe`], { encoding: 'utf8' });
      },
    },

    editorName: 'Notepad',
    editor: {
      async open(text = '') {
        key(['editor-open']);
        if (text) host.editor.set(text);
        await sleep(300);
      },
      async activate() {
        key(['editor-activate']);
        await sleep(300);
        if (host.frontmost() !== 'Notepad') {
          throw new Error(`Notepad did not come to the front; frontmost is ${host.frontmost()}`);
        }
      },
      get: () => key(['editor-get']).replace(/\r\n/gu, '\n'),
      set: (text) => key(['editor-set'], text.replace(/\r?\n/gu, '\r\n')),
      closeAll: () => key(['editor-close']),
      async restart() {
        key(['editor-close']);
        await sleep(1500);
        await host.editor.open();
      },
    },

    /** Plays a WAV file through the default output device and returns when it has finished. */
    speaker: {
      play(file) {
        // UNVERIFIED: not yet exercised on a real machine.
        const result = spawnSync(
          'powershell',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            `(New-Object System.Media.SoundPlayer '${file.replace(/'/gu, "''")}').PlaySync()`,
          ],
          { encoding: 'utf8' },
        );
        if (result.error) throw result.error;
        if (result.status !== 0) throw new Error(`speaker playback failed: ${result.stderr}`);
      },
    },

    /** Moves the foreground to another application. */
    away: async () => {
      key(['away']);
      await sleep(600);
    },

    pasteboard: {
      getText: () => key(['clip-get']),
      setText: (text) => key(['clip-set'], text),
      /** Same line shape as the macOS tool: index, type, byte length, content hash. */
      fingerprint: () =>
        key(['clip-fingerprint'])
          .split('\n')
          .filter(Boolean)
          .map((line, index) => {
            const [format, bytes, hash] = line.split('\t');
            return `${index} ${format.replace(/ /gu, '_')} ${bytes} ${hash}`;
          })
          .join('\n'),
      /** Saves the raw bytes of the clipboard's stream formats, as evidence. */
      save: (directory) => key(['clip-save', directory]),
      setFile: (file) => key(['clip-file', file]),
      setImage: (file) => key(['clip-image', file]),
      sampleImage: (file) => key(['sample-image', file]),
      setRichText(html) {
        const file = path.join(workDir, 'pasteboard.html');
        writeFileSync(file, html);
        key(['clip-html', file]);
      },
    },

    log: createLog(devlog),
  };
  return host;
}
