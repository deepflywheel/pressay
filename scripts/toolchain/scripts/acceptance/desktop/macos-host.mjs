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
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createBridge, createLog, createUi, sleep, writeSilence } from './host-shared.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export { sleep };

const KEY = { escape: 53, z: 6, a: 0, v: 9, up: 126, down: 125, left: 123, right: 124, return: 36 };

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

  const { pages, bridge } = createBridge(debugPort);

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
    /** True while any process of the candidate (app, helpers, native helper) captures audio input. */
    microphoneHeld() {
      const own = new Set([...pids('Pressay Dev.app'), ...host.helperPids()]);
      return key('mic-users')
        .split('\n')
        .filter(Boolean)
        .some((pid) => own.has(Number(pid)));
    },

    async launch(overrides = {}) {
      const launchOptions = { ...host.launchDefaults, ...overrides };
      host.launched = launchOptions;
      host.dirty = Object.keys(overrides).length > 0;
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
        result.stdout.includes(`--remote-debugging-port=${debugPort}`) &&
        (host.launchDefaults.args ?? []).every((arg) => result.stdout.includes(arg))
      );
    },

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
      paste: () => key('key', KEY.v, 'lcmd'),
      /** One key by virtual key code, with modifiers (`lcmd`, `lshift`, …) held around it. */
      press: (code, ...modifiers) => key('key', code, ...modifiers),
      /** Raw key steps in order: `{ down }` or `{ up }` (a host-tool key name) or `{ wait }` in milliseconds. */
      sequence: (steps) =>
        key(
          'seq',
          ...steps.map((step) =>
            step.wait !== undefined
              ? `w:${step.wait}`
              : step.down
                ? `d:${step.down}`
                : `u:${step.up}`,
          ),
        ),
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
        if (!existsSync(file)) writeSilence(file, seconds);
        copyFileSync(file, microphone);
        return seconds;
      },
    },

    // --- target application and pasteboard -----------------------------------------------------

    frontmost: () =>
      osascript(
        'tell application "System Events" to get name of first process whose frontmost is true',
      ).trim(),

    editorName: 'TextEdit',
    editor: {
      async open(text = '') {
        osascript('tell application "TextEdit"', 'activate', 'make new document', 'end tell');
        await host.editor.activate();
        if (text) host.editor.set(text);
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
        await host.editor.open();
      },
      /**
       * Moves focus to a read-only area of TextEdit itself: its About panel, a window of the same
       * application with nothing editable. The menu item is addressed by position (first item of
       * the application menu) so the interface language does not matter. Needs Accessibility
       * trust for the process that runs the script. Returns what holds the focus, as evidence.
       */
      async readOnlyArea() {
        // UNVERIFIED: not yet exercised on a real machine (menu position, focus attributes).
        osascript(
          'tell application "System Events" to tell process "TextEdit"',
          'set frontmost to true',
          'click menu item 1 of menu 1 of menu bar item 2 of menu bar 1',
          'end tell',
        );
        await sleep(800);
        const [windowName = '', role = ''] = osascript(
          'tell application "System Events" to tell process "TextEdit"',
          'set windowName to "unknown"',
          'set focusRole to "none"',
          'try',
          'set windowName to (name of (value of attribute "AXFocusedWindow")) as text',
          'end try',
          'try',
          'set focusRole to (role of (value of attribute "AXFocusedUIElement")) as text',
          'end try',
          'return windowName & tab & focusRole',
          'end tell',
        )
          .trim()
          .split('\t');
        const front = host.frontmost();
        if (front !== 'TextEdit' || role === 'AXTextArea' || role === 'AXTextField') {
          throw new Error(
            `focus did not move to a read-only area of TextEdit (frontmost ${front}, window ${windowName}, role ${role})`,
          );
        }
        return { application: front, window: windowName, role };
      },
      /** The About panel has no scripting handle; quitting TextEdit removes it without residue. */
      leaveReadOnlyArea() {
        spawnSync('osascript', ['-e', 'tell application "TextEdit" to quit saving no']);
      },
    },

    /**
     * A second target application for the cross-application case: Script Editor. It ships with
     * macOS, its document is a plain editable text view, the text reads back through scripting
     * without Accessibility trust, and an unsaved document closed with `saving no` leaves nothing
     * behind (Notes and Stickies both persist what is typed).
     */
    second: {
      name: 'Script Editor',
      /** Starts it with one empty document, without bringing it to the front. */
      async open() {
        // Script Editor restores the untitled documents of earlier runs on launch; they are closed
        // first so the one new document is the only one, and the one that is read back.
        osascript(
          'tell application "Script Editor"',
          'close every document saving no',
          'make new document',
          'end tell',
        );
        await sleep(1200);
        const count = Number(osascript('tell application "Script Editor" to count documents'));
        if (count !== 1) throw new Error(`Script Editor has ${count} documents, expected 1`);
      },
      async activate() {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          osascript('tell application "Script Editor" to activate');
          await sleep(700);
          if (host.frontmost() === 'Script Editor') return;
        }
        throw new Error(
          `Script Editor did not come to the front; frontmost is ${host.frontmost()}`,
        );
      },
      get: () =>
        osascript('tell application "Script Editor" to get contents of document 1').replace(
          /\n$/u,
          '',
        ),
      close() {
        spawnSync('osascript', [
          '-e',
          'tell application "Script Editor" to close every document saving no',
          '-e',
          'tell application "Script Editor" to quit saving no',
        ]);
      },
    },

    /** The real pointer: a system click at a point in screen points. */
    pointer: {
      click: (x, y) => key('click', Math.round(x), Math.round(y)),
    },

    /** Plays a sound file through the default output device and returns when it has finished. */
    speaker: {
      play: (file) => run('afplay', [file]),
    },

    /** Moves the foreground to another application. */
    away: async () => {
      osascript('tell application "Finder" to activate');
      await sleep(600);
    },

    pasteboard: {
      getText: () => run('pbpaste', []),
      setText: (text) => run('pbcopy', [], { input: text }),
      fingerprint: () => key('pasteboard').trim(),
      setFile: (file) => key('pasteboard-file', file),
      setImage: (file) => key('pasteboard-image', file),
      /** Writes a small image file to use as a pasteboard sample. */
      sampleImage: (file) => run('screencapture', ['-x', '-R', '0,0,64,64', file]),
      setRichText(html) {
        const file = path.join(workDir, 'pasteboard.html');
        writeFileSync(file, `<meta charset="utf-8">${html}`);
        key('pasteboard-rich', file);
      },
    },

    /** Keyboard input sources by their system identifier (`com.apple.inputmethod.SCIM.ITABC`). */
    inputSource: {
      get: () => key('input-source').trim(),
      /** Selects an input source that is already enabled in System Settings. */
      select: (id) => key('input-source', id).trim(),
    },

    /** Applications on this machine, by bundle name in /Applications. */
    apps: {
      installed: (name) =>
        existsSync(`/Applications/${name}.app`) ||
        existsSync(path.join(process.env.HOME ?? '', `Applications/${name}.app`)),
      running: (processName) =>
        spawnSync('pgrep', ['-x', processName], { encoding: 'utf8' }).stdout.trim() !== '',
      /** `processName` is the name System Events reports when it differs (`sublime_text`). */
      async activate(name, processName = name) {
        // Another window may take the front while an application starts (development tools of
        // other sessions); the request is repeated rather than given up after the first one.
        for (let attempt = 0; attempt < 15; attempt += 1) {
          if (attempt % 5 === 0) run('open', ['-a', name]);
          await sleep(700);
          if (host.frontmost() === processName) return;
        }
        throw new Error(`${name} did not come to the front; frontmost is ${host.frontmost()}`);
      },
      /** Clicks the middle of the front window of `processName`, to put the focus in its content. */
      clickWindowCenter(processName) {
        const [x, y, width, height] = osascript(
          `tell application "System Events" to tell process "${processName}"`,
          'set {x, y} to position of window 1',
          'set {w, h} to size of window 1',
          'return (x as text) & "," & (y as text) & "," & (w as text) & "," & (h as text)',
          'end tell',
        )
          .trim()
          .split(',')
          .map(Number);
        key('click', Math.round(x + width / 2), Math.round(y + height / 2 + 40));
      },
      /** Quits an application without saving; used for windows the cases opened themselves. */
      quit: (name) =>
        spawnSync('osascript', ['-e', `tell application "${name}" to quit saving no`]),
    },

    /**
     * The focused element of the frontmost application through System Events: its role, and its
     * text when the element exposes one (`null` when it does not). Needs Accessibility trust for
     * the process that runs the script.
     */
    // Verified on macOS 27 with TextEdit; Chrome exposes no focused element and reads as role none.
    focused() {
      const [process = '', role = '', ...rest] = osascript(
        'tell application "System Events"',
        'set frontProcess to first process whose frontmost is true',
        'set processName to name of frontProcess',
        'set focusRole to "none"',
        'set focusValue to "<<no value>>"',
        'try',
        'set focusedElement to value of attribute "AXFocusedUIElement" of frontProcess',
        'set focusRole to (role of focusedElement) as text',
        'set focusValue to (value of attribute "AXValue" of focusedElement) as text',
        'end try',
        'return processName & tab & focusRole & tab & focusValue',
        'end tell',
      )
        .replace(/\n$/u, '')
        .split('\t');
      const text = rest.join('\t');
      // An element that has a value attribute but holds nothing reads back as "missing value".
      const value = text === '<<no value>>' ? null : text === 'missing value' ? '' : text;
      return { process, role, value };
    },

    // --- diagnostic log ------------------------------------------------------------------------

    log: createLog(devlog),
  };
  return host;
}
