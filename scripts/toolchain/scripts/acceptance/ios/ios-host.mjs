/**
 * iPhone host driver for the scripted acceptance runner (the contract is ../mobile/host-contract.md).
 *
 * Taps and reads go through the on-device XCUITest driver (see driver.mjs). Speech is a WAV file
 * copied into the Debug app's container, which the build substitutes for microphone samples: real
 * audio session, real recognition, real backend, no loudspeaker.
 *
 * Driver queries must stay narrow: a broad predicate makes XCUITest re-snapshot every element and
 * the runner times out. Lists of elements come from the `scan` op (one snapshot walked in memory);
 * a driver built before that op answers "unknown op" and the host falls back to the older ops.
 *
 * Environment (the runner passes none of these):
 *   options.lanHost (--lan-host)      address of this Mac the phone reaches (default: en0's IPv4)
 *   options.backendPort (--backend-port)   development backend port (default 10040)
 *   options.passcode (--no-passcode)   `none` when the phone has no passcode: enables lock/unlock
 *   options.settingsScript (--settings-script)   `1` enables the unverified Settings script for permissions
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { sleep } from '../mobile/cases.mjs';

export const NOTES = 'com.apple.mobilenotes';
export const SAFARI = 'com.apple.mobilesafari';
const SETTINGS = 'com.apple.Preferences';
const SPRINGBOARD = 'com.apple.springboard';

const START = '点击说话';
const STOP = '再次点击以完成';
const CANCEL = '取消录音';
const COMMAND = '帮我写';

// XCUIElement.ElementType raw values.
const BUTTON = 9;
const KEY = 20;
const SWITCH = 40;
const SEARCH_FIELD = 45;
const STATIC_TEXT = 48;
const TEXT_FIELD = 49;
const SECURE_FIELD = 50;
const TEXT_VIEW = 52;
const WINDOW = 4;

/** XCUIApplication.State.runningForeground. */
const FOREGROUND = 4;
/** Elements at or below this share of the screen height count as the keyboard's. */
const KEYBOARD_TOP = 0.5;
/** The system's keyboard switcher (globe) under any keyboard, and a blank spot of a short Notes draft. */
const GLOBE = { x: 0.09, y: 0.957 };
/** Element type of an entry of the system keyboard list (long press on the switcher). */
const MENU_ITEM = 75;
/** Name of the Pressay keyboard in that list. */
const PRESSAY_KEYBOARD = 'Pressay';
/** Accessibility label of a sheet's grabber. */
const SHEET_GRABBER = '表单控制柄';
/** Screens at least this wide in points are an iPad's. */
const IPAD_WIDTH = 700;
const APPLICATION = 2;
/** The keyboard's brand text, the element that ties keyboard frames to screen frames on an iPad. */
const KEYBOARD_ANCHOR = { type: 43, label: 'Pressay' };
const NOTES_BLANK = { x: 0.5, y: 0.45 };
/**
 * A synthesized press shorter than about 2.2 s followed by a slide is taken as a tap (observed on
 * the device on 2026-12-11), so a press that slides lasts at least this long.
 */
const HOLD_BEFORE_SLIDE = 2.4;
const SLIDE_VELOCITY = 500;

/** Key names of `keyboard.keys` and the labels the typing surface shows for them (src/keyboard/strings.localized.ts). */
const KEY_LABELS = {
  space: ['空格'],
  return: ['换行', '前往', '加入', '下一项', '继续', '搜索', '发送', '完成'],
  delete: ['删除'],
  shift: ['大写'],
  numbers: ['123'],
  symbols: ['#+='],
  letters: ['ABC', '拼音'],
};
const LAYER_KEYS = new Set(['shift', 'numbers', 'symbols', 'letters']);
/** Switcher tabs of the typing keyboards the test account uses (src/domain/keyboard-catalog.ts glyphs). */
const TYPING_TABS = ['拼', 'EN'];
const VOICE_TAB = '语音';
/** The empty address field reports its placeholder as its value. */
const SAFARI_ADDRESS_PLACEHOLDER = '搜索或输入网站';
// The same keyboard labels under the Traditional Chinese interface (PressayKeyboard/zh-Hant.lproj,
// ui/curated-localizations.json), so the voice surface is recognised while L1 runs in Traditional.
const START_HANT = '點擊開始說話';
const STOP_HANT = '再次點擊以完成';
const VOICE_TAB_HANT = '語音';
/** Labels that tell the voice surface's state: idle or recording. */
const KEYBOARD_STATES = new Set([START, STOP, CANCEL, START_HANT, STOP_HANT]);

/** Buttons of the dictionary screen that are not words. */
const DICTIONARY_CHROME = new Set([
  ...['搜索', '添加到词典', '全部', '自动添加', '手动添加', '编辑', '删除', '取消'],
  ...['首页', '历史记录', '词典', '账户', 'Pressay'],
]);

const FIELD_LABEL = 'Acceptance field';
const FIELD_TYPES = { password: 'password', phone: 'tel', plain: 'text' };

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

const quoted = (value) => `"${value.replace(/["\\]/gu, '\\$&')}"`;
const unknownOp = (reply) => reply.ok === false && /unknown op/u.test(reply.error ?? '');
const element = (item) => ({
  type: item.t,
  label: item.l ?? '',
  value: item.v ?? '',
  placeholder: item.p ?? '',
  frame: item.f,
});

/** "1,234" → 1234, "1.2K" → 1200; null when the text is not a number. */
function parseCount(text) {
  const match = /^([\d.,]+)\s*([KMBT])?/u.exec((text ?? '').trim());
  if (!match) return null;
  const scale = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 }[match[2]] ?? 1;
  return Math.round(Number(match[1].replace(/,/gu, '')) * scale);
}

function lanAddress() {
  const wifi = (os.networkInterfaces().en0 ?? []).find(
    (item) => item.family === 'IPv4' && !item.internal,
  );
  return wifi?.address ?? null;
}

/**
 * The phone's Debug build reaches the development backend at `<this Mac's LAN address>:10040`
 * (the address is baked into the app as ip.txt), while the backend listens on 127.0.0.1. This
 * forward is that path; cutting it takes away only Pressay's backend, not Metro or the network.
 */
function createLanForward({ address, port }) {
  let server = null;
  let cut = false;
  const sockets = new Set();
  const reset = () => {
    for (const socket of [...sockets]) socket.destroy();
    sockets.clear();
  };
  const listen = () =>
    new Promise((resolve, reject) => {
      const created = net.createServer((client) => {
        if (cut) {
          client.destroy();
          return;
        }
        const upstream = net.connect(port, '127.0.0.1');
        sockets.add(client).add(upstream);
        client.pipe(upstream);
        upstream.pipe(client);
        const end = () => {
          client.destroy();
          upstream.destroy();
          sockets.delete(client);
          sockets.delete(upstream);
        };
        for (const socket of [client, upstream]) {
          socket.on('error', end);
          socket.on('close', end);
        }
      });
      created.once('error', reject);
      created.listen(port, address, () => {
        created.unref();
        server = created;
        resolve();
      });
    });
  return {
    /** Mode changes with their times, as evidence. */
    history: [],
    async set(mode) {
      if (!server) {
        try {
          await listen();
        } catch (error) {
          if (error.code !== 'EADDRINUSE') throw error;
          // Someone else forwards the port: the app is online, and only that process can cut it.
          if (mode === 'online') return;
          throw new Error(
            `${address}:${port} is forwarded by another process; stop it so the acceptance host owns the forward and can cut it`,
          );
        }
      }
      cut = mode === 'offline';
      // While cut the port stays bound and every connection is reset: the backend looks unreachable.
      if (cut) reset();
      this.history.push({ time: new Date().toISOString(), mode });
    },
  };
}

/** A page with one field of the wanted kind, served to the phone's Safari over the LAN. */
function createFieldsServer(address) {
  let origin = null;
  return async () => {
    if (origin) return origin;
    const server = http.createServer((request, response) => {
      const type = FIELD_TYPES[request.url.slice(1)] ?? 'text';
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(
        `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>fields</title>` +
          `<body style="margin:0;padding:24px"><input aria-label="${FIELD_LABEL}" type="${type}" autocomplete="off" ` +
          `autocapitalize="off" autocorrect="off" style="width:100%;font-size:20px;padding:12px;box-sizing:border-box">`,
      );
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, address, resolve);
    });
    server.unref();
    origin = `http://${address}:${server.address().port}`;
    return origin;
  };
}

export function createIosHost(options) {
  const { device, bundle, port, workDir, voice } = options;
  const corpus = path.join(workDir, 'corpus');
  mkdirSync(corpus, { recursive: true });

  const lan = options.lanHost ?? lanAddress();
  const backendPort = Number(options.backendPort ?? 10040);
  const noPasscode = options.passcode === false;
  const settingsScript = options.settingsScript === true;
  const forward = lan ? createLanForward({ address: lan, port: backendPort }) : null;
  const fieldsOrigin = lan ? createFieldsServer(lan) : null;

  /** The application in front: its element tree holds the Pressay keyboard. */
  let front = NOTES;
  /** Screen size in points, the unit of element frames. */
  // Per application: on an iPad, Pressay runs in an iPhone-sized window while Notes and Safari
  // fill the screen, and tapxy coordinates are normalised to the application's own window.
  const screens = new Map();
  /** The last driver commands with their start times. */
  const recent = [];
  /** True while the Notes caret is known to sit at the end of the draft. */
  let caretAtEnd = false;
  /** Screen positions of picker blocks seen during earlier holds, by key and block label. */
  const blocks = new Map();

  const raw = (command) =>
    new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1');
      let buffer = '';
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('driver timed out'));
      }, 60_000);
      socket.on('connect', () => socket.write(`${JSON.stringify(command)}\n`));
      socket.on('data', (chunk) => {
        buffer += chunk;
        if (!buffer.includes('\n')) return;
        clearTimeout(timer);
        socket.end();
        resolve(JSON.parse(buffer.trim()));
      });
      socket.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });

  // --- driver helpers ------------------------------------------------------------------------

  /** Labels of the buttons in an application's tree, the keyboard's among them. */
  // One snapshot walked on the device: the `labels` op resolves the buttons one query at a time,
  // which on an iPad screen with a keyboard up outlasts the driver timeout.
  const buttons = async (app, max = 120) => {
    const reply = await host.op({ op: 'scan', app, types: [BUTTON], max });
    if (reply.ok) return (reply.els ?? []).map((item) => item.l).filter(Boolean);
    return (await host.op({ op: 'labels', app, max })).labels ?? [];
  };

  /** True when a button whose label holds `label` is on screen in `app`. */
  const buttonHas = async (app, label) => {
    // On an iPad the keyboard's own tree is the reliable place to look for its labels; the copy
    // inside the host's tree lags behind it, so for the keyboard's state labels it is the answer.
    if (app !== bundle) {
      const own = await keyboardLabels();
      if (own.some((item) => item.includes(label))) return true;
      if (own.length && KEYBOARD_STATES.has(label)) return false;
      // No Pressay keyboard on an iPad screen: the host's tree may still hold a stale copy of it.
      if (!own.length && KEYBOARD_STATES.has(label) && (await onIpad(app))) return false;
    }
    if ((await buttons(app)).some((item) => item.includes(label))) return true;
    return (await host.op({ op: 'exists', app, label, timeout: 2 })).exists === true;
  };
  /** True when the voice surface is up idle, in either interface script. */
  const voiceIdle = async (app) =>
    (await buttonHas(app, START)) || (await buttonHas(app, START_HANT));
  /** Labels of the Pressay keyboard read from the keyboard extension; empty when it is not up. */
  const keyboardLabels = async () => {
    // A snapshot of a keyboard extension that is not on screen blocks the driver for a minute.
    if (!(await keyboardUp())) return [];
    // A keyboard that is redrawing (recording just started or ended) has no snapshot for a moment.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const own = await host.op({ op: 'scan', app: `${bundle}.keyboard`, max: 200 });
      if (own.ok) return (own.els ?? []).map((item) => item.l).filter(Boolean);
      if (!/snapshot/u.test(own.error ?? '')) return [];
      await sleep(500);
    }
    return [];
  };

  /** Elements with a label or a value, in screen order; null when the driver has no `scan` op. */
  const scan = async (app, { types = [], minY = 0, max = 200 } = {}) => {
    const reply = await host.op({ op: 'scan', app, types, minY, max });
    if (!reply.ok) return null;
    if (reply.window?.length === 2) screens.set(app, reply.window);
    return (reply.els ?? []).map(element);
  };

  /** Elements matching a predicate; keep the predicate narrow and `max` small. */
  const find = async (app, predicate, max = 4) =>
    ((await host.op({ op: 'find', app, predicate, max })).els ?? []).map(element);

  const screenSize = async (app) => {
    if (screens.has(app)) return screens.get(app);
    const [window] = await find(app, `elementType == ${WINDOW}`, 1);
    if (!window) throw new Error(`no window of ${app} to measure the screen with`);
    screens.set(app, [window.frame[2], window.frame[3]]);
    return screens.get(app);
  };

  /** Centre of an element as coordinates normalised to the screen. */
  const centre = async (app, item) => {
    const [width, height] = await screenSize(app);
    return {
      x: (item.frame[0] + item.frame[2] / 2) / width,
      y: (item.frame[1] + item.frame[3] / 2) / height,
    };
  };
  const tapAt = async (app, point) => host.op({ op: 'tapxy', app, x: point.x, y: point.y });

  /** The element whose label is `label`, else the one with the shortest label holding it. */
  const pick = (items, label) =>
    items.find((item) => item.label === label) ??
    items
      .filter((item) => item.label.includes(label))
      .sort((a, b) => a.label.length - b.label.length)[0];

  /** Labelled elements of the keyboard area; null when the driver has no `scan` op. */
  // On an iPhone the keyboard's elements are part of the front application's tree. On an iPad
  // they are not: they are read from the keyboard extension itself, whose frames start at the top
  // of the keyboard, and are moved to screen coordinates by the keyboard's measured top.
  const keyboardBundle = `${bundle}.keyboard`;
  /** True while the Pressay keyboard is on screen: its extension then runs in the foreground. */
  const keyboardUp = async () =>
    (await host.op({ op: 'state', app: keyboardBundle })).state === FOREGROUND;
  const onIpad = async (app) => (await screenSize(app))[0] >= IPAD_WIDTH;
  /** Script actions taken around the product during a case, kept as the case's evidence. */
  const actions = [];
  /** Set once the Pressay keyboard is missing from the system's keyboard list. */
  let keyboardGone = null;
  // Set while a password or phone field page is focused: iOS gives those fields the system
  // keyboard and lists no third-party keyboard, so the lack of Pressay there proves nothing.
  let restrictedField = null;
  /**
   * Script action, not a tested behaviour: on an iPad, typing through the driver (hardware key
   * events) can leave the system keyboard in place of Pressay's. Long-pressing the system
   * keyboard's switcher opens the keyboard list, which stays open, and Pressay is chosen there.
   */
  const restoreKeyboard = async (app) => {
    const [globe] = await find(app, 'label == "下一个键盘" OR label == "Next keyboard"', 1);
    if (!globe) return false;
    const at = await centre(app, globe);
    await host.op({ op: 'hold', app, x: at.x, y: at.y, seconds: 1.5, read: false });
    await sleep(500);
    const listed = (await find(app, `elementType == ${MENU_ITEM}`, 12)).map((item) => item.label);
    // No menu at all: the list did not open (a secure field has no switcher), which says nothing
    // about whether Pressay is still an enabled keyboard.
    if (!listed.length) {
      actions.push(
        `${new Date().toISOString()} 脚本操作：屏上是系统键盘，长按地球键未打开键盘列表，未切换`,
      );
      return false;
    }
    if (
      !listed.includes(PRESSAY_KEYBOARD) &&
      (restrictedField || (await find(app, `elementType == ${SECURE_FIELD}`, 1)).length)
    ) {
      await host.op({ op: 'key', app, key: '\u{1b}' }).catch(() => {});
      actions.push(
        `${new Date().toISOString()} 脚本操作：受限输入框（${restrictedField ?? 'password'}），键盘列表不含第三方键盘（${listed.join('、')}），未切换`,
      );
      return false;
    }
    if (!listed.includes(PRESSAY_KEYBOARD)) {
      keyboardGone = { at: new Date().toISOString(), listed, recent: recent.slice() };
      throw new Error(
        `the Pressay keyboard is no longer in the system keyboard list (${listed.join(', ')})`,
      );
    }
    await host.op({ op: 'tap', app, label: PRESSAY_KEYBOARD, timeout: 2 });
    await sleep(2000);
    const up = await keyboardUp();
    actions.push(
      `${new Date().toISOString()} 脚本操作：屏上是系统键盘，长按地球键从键盘列表选回 Pressay（${up ? '成功' : '未成功'}）`,
    );
    return up;
  };
  /** Before a keyboard step on an iPad: brings the Pressay keyboard back if the system's is up. */
  const ensureKeyboard = async () => {
    if (front === bundle || !(await onIpad(front)) || (await keyboardUp())) return;
    // A secure field takes the system keyboard by design and lists no third-party keyboard.
    const [focused] = await find(front, 'hasKeyboardFocus == 1', 1);
    if (restrictedField || focused?.type === SECURE_FIELD) return;
    await restoreKeyboard(front);
  };
  let keyboardTop = null;
  const keyboardElements = async () => {
    // The keyboard's own tree first: on an iPad the copy inside the host's tree lags behind it.
    const own =
      front === bundle || !(await keyboardUp())
        ? { ok: false }
        : await host.op({ op: 'scan', app: keyboardBundle, max: 200 });
    const items = (own.ok ? (own.els ?? []) : []).filter((item) => item.t !== APPLICATION);
    const inFront = () => scan(front, { minY: KEYBOARD_TOP, max: 160 });
    if (!items.length) return inFront();
    if (keyboardTop === null) {
      const local = items.find(
        (item) => item.t === KEYBOARD_ANCHOR.type && item.l === KEYBOARD_ANCHOR.label,
      );
      const [anchor] = local
        ? await find(
            front,
            `elementType == ${KEYBOARD_ANCHOR.type} AND label == "${KEYBOARD_ANCHOR.label}"`,
            1,
          )
        : [];
      if (!anchor) return inFront();
      keyboardTop = anchor.frame[1] - local.f[1];
    }
    return items.map((item) =>
      element({ ...item, f: [item.f[0], item.f[1] + keyboardTop, item.f[2], item.f[3]] }),
    );
  };

  /**
   * Delete and shift are icon keys whose label the snapshot may not carry: they end the row of
   * the letter m (delete on the right, shift on the left).
   */
  const iconKey = async (label) => {
    const side = KEY_LABELS.delete.includes(label)
      ? 0.93
      : KEY_LABELS.shift.includes(label)
        ? 0.07
        : null;
    if (side === null) return null;
    // UNVERIFIED: the horizontal position of the two keys as a share of the screen width.
    const row = ((await keyboardElements()) ?? []).find((item) => /^[mM]$/u.test(item.label));
    return row ? { x: side, y: (await centre(front, row)).y } : null;
  };

  /** A hardware-keyboard key with modifiers; at most 25 presses per driver command. */
  const pressKey = async (app, key, { modifiers = [], count = 1 } = {}) => {
    for (let left = count; left > 0; left -= 25) {
      const reply = await host.op({ op: 'key', app, key, modifiers, count: Math.min(left, 25) });
      if (!reply.ok) throw new Error(`key ${key}: ${reply.error}`);
    }
    await sleep(300);
  };

  /** Waits for the Pressay voice surface in `app`, cycling the system keyboard switcher when needed. */
  const voiceSurface = async (app, name) => {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      if (await voiceIdle(app)) {
        // A freshly mounted keyboard may drop a tap during its first seconds.
        await sleep(2000);
        return;
      }
      if (!(await keyboardUp())) {
        // iPad: never the switcher by coordinates; choose Pressay from the keyboard list.
        if (await onIpad(app)) {
          if (!(await restoreKeyboard(app))) await sleep(1500);
        } else {
          await tapAt(app, GLOBE);
          await sleep(1800);
        }
        continue;
      }
      // The Pressay keyboard reopens on the mode used last: from a typing layout, choose voice.
      const own = await host.op({ op: 'scan', app: keyboardBundle, max: 200 });
      const mine = own.ok ? (own.els ?? []).filter((item) => item.t !== APPLICATION) : [];
      // A recording that goes on from another application: the voice surface is up, mid-recording.
      if (mine.some((item) => [STOP, STOP_HANT, CANCEL].includes(item.l))) return;
      const tab = mine.find((item) => [VOICE_TAB, VOICE_TAB_HANT].includes(item.l) && !item.sel);
      if (tab) {
        await host.op({ op: 'tap', app: keyboardBundle, label: tab.l, timeout: 3 });
        await sleep(1500);
        continue;
      }
      // The Pressay keyboard is up but still settling.
      await sleep(1500);
    }
    throw new Error(`${name}: the Pressay voice keyboard did not appear`);
  };

  /** Brings an application to the front through the home screen, so the keyboard gets the host identity. */
  const activate = async (app) => {
    restrictedField = null;
    await host.op({ op: 'home' });
    await sleep(1200);
    await host.op({ op: 'activate', app });
    await sleep(2500);
    front = app;
  };

  /** Polls `read` until its result differs from `before`; the new value, or null after `seconds`. */
  const changed = async (read, before, seconds) => {
    const deadline = Date.now() + seconds * 1000;
    while (Date.now() < deadline) {
      const now = await read();
      if (now !== before) return now;
      await sleep(250);
    }
    return null;
  };

  // --- Safari --------------------------------------------------------------------------------

  /** Focuses Safari's address field. */
  const safariAddress = async () => {
    // UNVERIFIED: the address bar's label in Simplified Chinese and its identifiers on this iOS.
    if ((await host.op({ op: 'tap', app: SAFARI, label: '地址', timeout: 3 })).ok) {
      await sleep(1500);
      return;
    }
    const [bar] = await find(
      SAFARI,
      'identifier == "TabBarItemTitle" OR identifier == "URL" OR identifier == "UnifiedTabBarItemView"',
      1,
    );
    if (!bar) throw new Error('Safari: cannot find the address field');
    await tapAt(SAFARI, await centre(SAFARI, bar));
    await sleep(1500);
  };

  /** Text of the first text field of Safari's own interface or of the page. */
  const safariFieldText = async (label) => {
    if (!label) {
      // Safari keeps one address field per tab (holding the page title) besides the one being
      // edited, and on an iPad the snapshot's copy of the edited one lags behind the typing. The
      // field that has the keyboard focus, read live, is the one the keyboard writes into.
      const [focused] = await find(SAFARI, 'hasKeyboardFocus == 1', 1);
      if (focused && [TEXT_FIELD, SEARCH_FIELD, SECURE_FIELD].includes(focused.type)) {
        return focused.value === SAFARI_ADDRESS_PLACEHOLDER ? '' : focused.value;
      }
    }
    const fields = await scan(SAFARI, { types: [TEXT_FIELD, SECURE_FIELD, SEARCH_FIELD], max: 6 });
    if (!fields) return (await host.op({ op: 'text', app: SAFARI })).value ?? '';
    const field = label ? pick(fields, label) : fields[0];
    // An empty field reports its placeholder as the value.
    return !field || field.value === field.placeholder ? '' : field.value;
  };

  /** Focuses Safari's address field and empties it. */
  const clearSafariAddress = async () => {
    // Safari's alert for an address it cannot open stays over the page until dismissed.
    await host.op({ op: 'tap', app: SAFARI, label: '好', timeout: 0.5 });
    await safariAddress();
    // Focusing the field selects the address it holds; one delete empties it.
    const held = await safariFieldText();
    if (held) await host.op({ op: 'type', app: SAFARI, value: '\b' });
    const left = await safariFieldText();
    if (left) {
      await host.op({ op: 'type', app: SAFARI, value: '\b'.repeat(characters(left)) });
    }
  };

  // --- Notes ---------------------------------------------------------------------------------

  const notesText = async () => (await host.op({ op: 'text', app: NOTES })).value ?? '';

  /** The edit menu at the end of a short draft: a tap on the blank area, a second one when needed. */
  const notesMenu = async (item) => {
    // UNVERIFIED: the menu item labels (全选, 粘贴) and that a tap on the caret opens the menu.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await tapAt(NOTES, NOTES_BLANK);
      await sleep(900);
      const tapped = await host.op({ op: 'tap', app: NOTES, label: item, timeout: 1.5 });
      if (tapped.ok) return true;
    }
    return false;
  };

  /** Moves the caret to a character offset from the start of the draft with hardware-keyboard keys. */
  const caretTo = async (offset) => {
    // UNVERIFIED: that an iPhone honours synthesized Command and arrow keys the way it honours a
    // connected hardware keyboard.
    await pressKey(NOTES, 'up', { modifiers: ['command'] });
    if (offset > 0) await pressKey(NOTES, 'right', { count: offset });
    caretAtEnd = false;
  };
  const characters = (text) => Array.from(text).length;
  /** Character offset of the start of paragraph `index` (0-based) and its length. */
  const paragraphSpan = (text, index) => {
    const paragraphs = text.split('\n');
    if (index < 0 || index >= paragraphs.length) {
      throw new Error(`the draft has ${paragraphs.length} paragraphs, none at index ${index}`);
    }
    const from = paragraphs.slice(0, index).reduce((sum, item) => sum + characters(item) + 1, 0);
    return { from, length: characters(paragraphs[index]) };
  };
  /** Caret and selection keys must not alter the draft; a device that types them as text fails here. */
  const unchanged = async (before, action) => {
    await sleep(300);
    if ((await notesText()) !== before) {
      throw new Error(`${action}: the draft text changed, the keys were typed as characters`);
    }
  };

  // --- Settings (opt-in, UNVERIFIED as a whole) ----------------------------------------------

  /**
   * Sets a permission switch of Pressay in the Settings application.
   * UNVERIFIED: every label and step below (search field, result row, row and switch names); iOS
   * also terminates an application whose privacy permission changes. Enabled only with
   * options.settingsScript (--settings-script); without it `permission` is a limit.
   */
  const settingsPermission = async (name, state) => {
    const path = { microphone: ['麦克风'], notifications: ['通知', '允许通知'] }[name];
    if (!path) throw new Error(`unknown permission ${name}`);
    await host.op({ op: 'terminate', app: SETTINGS });
    await host.op({ op: 'activate', app: SETTINGS });
    await sleep(2500);
    const searched = await host.op({
      op: 'settext',
      app: SETTINGS,
      label: '搜索',
      value: 'Pressay',
    });
    if (!searched.ok) throw new Error(`Settings: cannot search (${searched.error})`);
    await sleep(2000);
    const opened = await host.op({ op: 'tap', app: SETTINGS, label: 'Pressay', timeout: 4 });
    if (!opened.ok) throw new Error('Settings: Pressay is not among the search results');
    await sleep(2000);
    for (const row of path.slice(0, -1)) {
      await host.op({ op: 'tap', app: SETTINGS, label: row, timeout: 4 });
      await sleep(1500);
    }
    const label = path.at(-1);
    const [toggle] = await find(
      SETTINGS,
      `elementType == ${SWITCH} AND label == ${quoted(label)}`,
      1,
    );
    if (!toggle) throw new Error(`Settings: no switch named ${label}`);
    if ((toggle.value === '1') !== (state === 'granted')) {
      await tapAt(SETTINGS, await centre(SETTINGS, toggle));
      await sleep(1500);
    }
    front = SETTINGS;
  };

  // --- limits --------------------------------------------------------------------------------

  const limits = {
    swipeAway:
      '在 iPhone 上把主 App 从多任务划掉就是强制结束，与 app.kill 是同一件事，没有另一种「划掉但未结束」的状态',
  };
  if (!settingsScript) {
    limits.permission =
      '真机的麦克风与通知权限只能在手机「设置」里改，无法从外部授予或撤销；经驱动操作「设置」的脚本未在真机验证，默认不启用';
  }
  if (!noPasscode) {
    const reason =
      '测试机设有锁屏密码，熄屏后解锁需要面容或密码，属本人动作；脚本熄屏后无法自行解锁，后续用例会全部中断';
    limits.lock = reason;
    limits.unlock = reason;
  }
  if (!lan) {
    const reason =
      '找不到这台 Mac 的局域网地址（en0 无 IPv4），手机到开发后端的转发和测试页都架不起来';
    limits.network = reason;
    limits.fields = reason;
  }

  const host = {
    options,
    platform: 'ios',
    labels: { START, STOP, CANCEL, COMMAND },
    limits,
    screenshotExtension: 'png',

    /**
     * Sends one command to the device driver. The driver's test runner restarts itself when a
     * query times out, so a failed command waits for it to answer again and is sent once more.
     */
    /**
     * Between cases: cancels a recording a finished or failed case left running in the Pressay
     * keyboard, so that the next case does not find the keyboard mid-recording.
     */
    /** Script actions of the case that just ran (taken, so the next case starts empty). */
    takeActions: () => actions.splice(0),
    /** Where and after which commands the Pressay keyboard left the system list; null while it is there. */
    get keyboardGone() {
      return keyboardGone;
    },
    async settle() {
      if (!(await keyboardUp())) return;
      const own = await host.op({ op: 'scan', app: keyboardBundle, max: 40 });
      if (own.ok && (own.els ?? []).some((item) => item.l === CANCEL)) {
        await host.op({ op: 'tap', app: keyboardBundle, label: CANCEL, timeout: 3 });
      }
    },
    async op(command) {
      const began = Date.now();
      recent.push(`${new Date(began).toISOString()} ${JSON.stringify(command).slice(0, 160)}`);
      if (recent.length > 40) recent.shift();
      try {
        const reply = await raw(command);
        if (process.env.DF_ACC_TRACE) {
          console.error(
            `[op] ${command.op} ${Date.now() - began}ms ${JSON.stringify(command).slice(0, 160)}`,
          );
        }
        return reply;
      } catch (first) {
        if (process.env.DF_ACC_TRACE) {
          console.error(
            `[op] ${command.op} FAILED ${first.message} ${JSON.stringify(command).slice(0, 160)}`,
          );
        }
        const deadline = Date.now() + 120_000;
        while (Date.now() < deadline) {
          await sleep(5000);
          if (await host.ready()) return raw(command);
        }
        throw new Error(
          `iPhone driver unreachable on port ${port} (${first.message}); start it with driver.mjs serve and unlock the phone`,
        );
      }
    },

    async ready() {
      try {
        return (await raw({ op: 'ping' })).ok === true;
      } catch {
        return false;
      }
    },

    async screenshot() {
      const reply = await host.op({ op: 'shot' });
      return reply.png ? Buffer.from(reply.png, 'base64') : null;
    },

    // --- speech ------------------------------------------------------------------------------

    speech: {
      render(text) {
        const name = createHash('sha256').update(`${voice}|${text}`).digest('hex').slice(0, 16);
        const file = path.join(corpus, `${name}.wav`);
        if (!existsSync(file)) {
          run('say', ['-v', voice, '-o', file, '--data-format=LEI16@16000', text]);
        }
        const seconds = Number(
          /estimated duration: ([\d.]+)/u.exec(run('afinfo', [file]))?.[1] ?? 0,
        );
        return { file, seconds };
      },
      silence(seconds) {
        const file = path.join(corpus, `silence-${seconds}.wav`);
        if (!existsSync(file)) {
          const bytes = Math.round(seconds * 16_000) * 2;
          const header = Buffer.alloc(44);
          header.write('RIFF', 0);
          header.writeUInt32LE(36 + bytes, 4);
          header.write('WAVEfmt ', 8);
          header.writeUInt32LE(16, 16);
          header.writeUInt16LE(1, 20);
          header.writeUInt16LE(1, 22);
          header.writeUInt32LE(16_000, 24);
          header.writeUInt32LE(32_000, 28);
          header.writeUInt16LE(2, 32);
          header.writeUInt16LE(16, 34);
          header.write('data', 36);
          header.writeUInt32LE(bytes, 40);
          writeFileSync(file, Buffer.concat([header, Buffer.alloc(bytes)]));
        }
        return { file, seconds };
      },
      /** Makes `file` what the app captures from the next recording on. */
      load(file) {
        run('xcrun', [
          'devicectl',
          'device',
          'copy',
          'to',
          '--device',
          device,
          '--domain-type',
          'appDataContainer',
          '--domain-identifier',
          bundle,
          '--source',
          file,
          '--destination',
          'Documents/acceptance-microphone.wav',
        ]);
      },
    },

    // --- the Pressay keyboard in the application in front ------------------------------------

    keyboard: {
      /** Button labels of the application in front plus the labels and texts of the keyboard area. */
      async labels() {
        const seen = new Set(await buttons(front));
        let extra = await keyboardElements();
        if (!extra) {
          // Older driver: static texts one by one, kept few because each costs several snapshots.
          const [, height] = await screenSize(front);
          extra = (await find(front, `elementType == ${STATIC_TEXT}`, 12)).filter(
            (item) => item.frame[1] >= height * KEYBOARD_TOP,
          );
        }
        for (const item of extra) if (item.label) seen.add(item.label);
        return [...seen];
      },
      /** True when a button, tab or text whose label holds `label` is on screen. */
      async has(label) {
        await ensureKeyboard();
        if (front !== bundle && KEYBOARD_STATES.has(label)) return buttonHas(front, label);
        if ((await buttons(front)).some((item) => item.includes(label))) return true;
        if ((await keyboardElements())?.some((item) => item.label.includes(label))) return true;
        return (await host.op({ op: 'exists', app: front, label, timeout: 2 })).exists === true;
      },
      /** Taps the button whose label holds `label` (a mode prefix may precede the name). */
      async tap(label) {
        await ensureKeyboard();
        // On an iPad the keyboard's own tree is current and the driver resolves the label there;
        // through the host's tree the keyboard's elements lag behind or are missing.
        if (front !== bundle) {
          const own = await keyboardLabels();
          const hit =
            own.find((item) => item === label) ?? own.find((item) => item.includes(label));
          if (hit) return host.op({ op: 'tap', app: keyboardBundle, label: hit, timeout: 4 });
        }
        const full = (await buttons(front)).find((item) => item.includes(label));
        if (full) return host.op({ op: 'tap', app: front, label: full, timeout: 4 });
        // Not a button: a switcher tab, a key cap or a text of the keyboard.
        const item = pick((await keyboardElements()) ?? [], label);
        if (item) {
          await tapAt(front, await centre(front, item));
          return { ok: true };
        }
        return host.op({ op: 'tap', app: front, label, timeout: 4 });
      },
      /**
       * Presses and holds the button whose label holds `label`. With `slideTo`, slides to the block
       * of that label and lifts there; with `release: 'outside'`, slides to the picker's cancel zone
       * and lifts. `during` lists the labels on the keyboard while the finger was down.
       *
       * The driver can only run a gesture whose end point is known beforehand, and a block's place
       * is only known once the picker is up. The first slide to a block is therefore preceded by a
       * probing hold that ends in the cancel zone and records where the blocks are.
       */
      async hold(label, { seconds = 1, slideTo, release = 'on' } = {}) {
        if (slideTo !== undefined && release === 'outside') {
          const error =
            'sliding to a block and then lifting outside it needs a three-point gesture';
          return { ok: false, error, during: [] };
        }
        // Clearing a draft with hardware keys can leave the system keyboard up on an iPad.
        await ensureKeyboard();
        const [key] = (
          await find(front, `elementType == ${BUTTON} AND label CONTAINS ${quoted(label)}`, 2)
        ).filter((item) => item.frame[2] > 0);
        const target = key ?? pick((await keyboardElements()) ?? [], label);
        const from = target ? await centre(front, target) : await iconKey(label);
        if (!from) return { ok: false, error: `not found: ${label}`, during: [] };
        const [width, height] = await screenSize(front);
        // iPad: the picker is drawn by the keyboard extension and only its own tree holds it. Its
        // window spans the screen, so the normalised points are the same; its frames start at the
        // keyboard's top and are moved to screen coordinates.
        const viaKeyboard = front !== bundle && (await onIpad(front)) && (await keyboardUp());
        if (viaKeyboard && keyboardTop === null) await keyboardElements();
        const toScreen = (item) =>
          viaKeyboard && keyboardTop !== null
            ? { ...item, f: [item.f[0], item.f[1] + keyboardTop, item.f[2], item.f[3]] }
            : item;
        const gesture = async (to, pressSeconds) => {
          const distance = to ? Math.hypot((to.x - from.x) * width, (to.y - from.y) * height) : 0;
          // Read after the slide has ended, with the finger still down for a good while.
          const after = to ? pressSeconds + distance / SLIDE_VELOCITY + 0.3 : pressSeconds * 0.8;
          const reply = await host.op({
            op: 'hold',
            app: viaKeyboard ? keyboardBundle : front,
            ...from,
            seconds: pressSeconds,
            ...(to ? { x2: to.x, y2: to.y, velocity: SLIDE_VELOCITY, holdEnd: 2 } : {}),
            after,
            minY: viaKeyboard ? 0 : KEYBOARD_TOP,
            max: 80,
          });
          if (unknownOp(reply)) {
            throw new Error('the installed driver has no hold op; rebuild it (driver.mjs build)');
          }
          const items = (reply.els ?? [])
            .filter((item) => item.t !== APPLICATION)
            .map((item) => element(toScreen(item)));
          return { ok: reply.ok === true, items, during: items.map((item) => item.label) };
        };
        try {
          if (slideTo === undefined && release !== 'outside') {
            const held = await gesture(null, seconds);
            return { ok: held.ok, during: held.during };
          }
          const press = Math.max(seconds, HOLD_BEFORE_SLIDE);
          // The middle of the bottom row is the cancel zone of both pickers (src/keyboard/geometry.ts:
          // translatePillAt has no block there, rewriteBlockAt has its gap and cancel circle there).
          const [command] = await find(
            front,
            `elementType == ${BUTTON} AND label CONTAINS ${quoted(COMMAND)}`,
            1,
          );
          const bottomRow = command
            ? (await centre(front, command)).y
            : Math.min(from.y + 0.08, 0.92);
          const cancel = { x: 0.5, y: bottomRow };
          if (slideTo === undefined) {
            const held = await gesture(cancel, press);
            return { ok: held.ok, during: held.during };
          }
          const cacheKey = `${front}|${label}|${slideTo}`;
          let block = blocks.get(cacheKey);
          let probed = [];
          if (!block) {
            // UNVERIFIED: that the driver can read the picker from a background thread mid-gesture.
            const probe = await gesture(cancel, press);
            const found = pick(
              probe.items.filter((item) => item.type === STATIC_TEXT),
              slideTo,
            );
            if (!found) {
              const error = `block not found while holding: ${slideTo}`;
              return { ok: false, error, during: probe.during };
            }
            block = await centre(front, found);
            blocks.set(cacheKey, block);
            probed = probe.during;
            await sleep(1500);
          }
          const held = await gesture(block, press);
          return { ok: held.ok, during: [...new Set([...probed, ...held.during])] };
        } catch (error) {
          return { ok: false, error: error.message, during: [] };
        }
      },
      /**
       * Taps key caps of the typing surface in order. A name is a character, or one of space,
       * return, delete, shift, numbers, symbols, letters.
       */
      async keys(sequence) {
        let caps = null;
        for (const name of sequence) {
          const wanted = KEY_LABELS[name] ?? [name, name.toUpperCase()];
          let cap;
          for (let attempt = 0; attempt < 2 && !cap; attempt += 1) {
            caps ??= await keyboardElements();
            if (!caps) break;
            cap = caps.find((item) => wanted.includes(item.label));
            if (!cap) caps = null;
          }
          const point = cap ? await centre(front, cap) : await iconKey(wanted[0]);
          if (point) {
            await tapAt(front, point);
          } else {
            // Older driver, or a cap the snapshot does not list: by label, one query per candidate.
            let tapped = { ok: false };
            for (const candidate of wanted) {
              tapped = await host.op({ op: 'tap', app: front, label: candidate, timeout: 0.5 });
              if (tapped.ok) break;
            }
            if (!tapped.ok) return { ok: false, error: `key not found: ${name}` };
          }
          // These keys relabel the caps.
          if (LAYER_KEYS.has(name)) caps = null;
          await sleep(180);
        }
        return { ok: true };
      },
      /** Switches the Pressay keyboard to its 'voice' or 'typing' surface through the switcher tabs. */
      async surface(name) {
        if (name === 'voice' && (await voiceIdle(front))) return { ok: true };
        const tabs = name === 'voice' ? [VOICE_TAB, VOICE_TAB_HANT] : TYPING_TABS;
        const seen = await keyboardElements();
        for (const tab of tabs) {
          const item = seen?.find((candidate) => candidate.label === tab);
          const tapped = item
            ? await tapAt(front, await centre(front, item))
            : await host.op({ op: 'tap', app: front, label: tab, timeout: 1 });
          if (!tapped.ok) continue;
          await sleep(1200);
          return { ok: true };
        }
        return { ok: false, error: `no switcher tab for the ${name} surface (${tabs.join(', ')})` };
      },
    },

    // --- Notes as the target -----------------------------------------------------------------

    target: {
      text: notesText,
      /** Opens a new note through the home screen, so the keyboard gets the host identity. */
      async open() {
        await host.op({ op: 'home' });
        await sleep(1200);
        await host.op({ op: 'activate', app: NOTES });
        await sleep(2500);
        front = NOTES;
        // Notes reopens on whatever was showing last; leave an open note before creating one.
        let created = { ok: false };
        for (let attempt = 0; attempt < 3 && !created.ok; attempt += 1) {
          const shown = await buttons(NOTES);
          if (shown.includes('新备忘录')) {
            created = await host.op({ op: 'tap', app: NOTES, label: '新备忘录', timeout: 4 });
          } else {
            const exit = shown.includes('完成') ? '完成' : '返回';
            await host.op({ op: 'tap', app: NOTES, label: exit, timeout: 3 });
            await sleep(1500);
          }
        }
        if (!created.ok) throw new Error('Notes: cannot find the new note button');
        await sleep(2000);
        // A new note starts every case: a recording still running here was left by an earlier case.
        await host.settle();
        await host.target.voiceSurface();
        caretAtEnd = true;
      },
      /** Waits for the Pressay voice surface, cycling the system keyboard switcher when needed. */
      voiceSurface: () => voiceSurface(NOTES, 'Notes'),
      async type(value) {
        await host.op({ op: 'type', app: NOTES, value });
        await sleep(600);
      },
      /** 'return' and 'delete' as typed characters; 'home' and 'end' move within the line. */
      async key(name) {
        if (name === 'return') return host.target.type('\n');
        if (name === 'delete') return host.target.type('\b');
        if (name !== 'home' && name !== 'end') throw new Error(`unknown key ${name}`);
        const before = await notesText();
        // UNVERIFIED: Command with an arrow key as line start and line end on an iPhone.
        await pressKey(NOTES, name === 'home' ? 'left' : 'right', { modifiers: ['command'] });
        caretAtEnd = false;
        return unchanged(before, `key ${name}`);
      },
      /** Selects 'all', { paragraph: n } (0-based) or { from, length } in characters. */
      async select(what) {
        const before = await notesText();
        if (what === 'all') {
          const reply = await host.op({ op: 'key', app: NOTES, key: 'a', modifiers: ['command'] });
          if (unknownOp(reply) && !(await notesMenu('全选'))) {
            throw new Error('Notes: cannot select all (no key op and no edit menu item)');
          }
        } else {
          const span = what.paragraph === undefined ? what : paragraphSpan(before, what.paragraph);
          await caretTo(span.from);
          if (span.length > 0) {
            await pressKey(NOTES, 'right', { modifiers: ['shift'], count: span.length });
          }
        }
        caretAtEnd = false;
        return unchanged(before, 'select');
      },
      /** Places the caret at 'end' or at { paragraph: n, offset } (0-based paragraph, characters). */
      async caret(position) {
        const before = await notesText();
        if (position === 'end') {
          const reply = await host.op({
            op: 'key',
            app: NOTES,
            key: 'down',
            modifiers: ['command'],
          });
          // Older driver: a tap on the blank area under a short draft puts the caret at its end.
          if (unknownOp(reply)) await tapAt(NOTES, NOTES_BLANK);
          caretAtEnd = true;
        } else {
          const span = paragraphSpan(before, position.paragraph ?? 0);
          await caretTo(span.from + Math.min(position.offset ?? 0, span.length));
        }
        return unchanged(before, 'caret');
      },
      /** Pastes the device clipboard at the caret. */
      async paste() {
        const before = await notesText();
        const reply = await host.op({ op: 'key', app: NOTES, key: 'v', modifiers: ['command'] });
        if (reply.ok && (await changed(notesText, before, 2.5)) !== null) return { ok: true };
        // The edit menu opens where the finger taps, so it is only an option with the caret at the end.
        if (
          caretAtEnd &&
          (await notesMenu('粘贴')) &&
          (await changed(notesText, before, 2.5)) !== null
        ) {
          return { ok: true };
        }
        return {
          ok: false,
          error: 'nothing was pasted (empty clipboard, or no paste route worked)',
        };
      },
      /** Brings the open draft back to the front with the Pressay voice surface up. */
      async focus() {
        await activate(NOTES);
        if (!(await voiceIdle(NOTES))) {
          // No keyboard, or another one: focus the body first, then cycle keyboards if needed.
          if ((await find(NOTES, `elementType == ${KEY}`, 1)).length === 0) {
            await tapAt(NOTES, NOTES_BLANK);
            caretAtEnd = true;
            await sleep(1500);
          }
          await voiceSurface(NOTES, 'Notes');
        }
      },
    },

    // --- Safari's address field as the second application ------------------------------------

    other: {
      text: () => safariFieldText(),
      /** Safari with its address field focused and empty, and the voice surface showing. */
      async open() {
        await activate(SAFARI);
        await clearSafariAddress();
        await voiceSurface(SAFARI, 'Safari');
      },
      async focus() {
        await activate(SAFARI);
        if (await voiceIdle(SAFARI)) return;
        await safariAddress();
        await voiceSurface(SAFARI, 'Safari');
      },
    },

    // --- special fields: a page served by this host, opened in Safari ------------------------

    fields: {
      /** Opens a page with one 'password', 'phone' or 'plain' field in Safari and focuses the field. */
      async open(kind) {
        if (!FIELD_TYPES[kind]) throw new Error(`unknown field kind ${kind}`);
        if (!fieldsOrigin) throw new Error(limits.fields);
        const origin = await fieldsOrigin();
        await activate(SAFARI);
        // A leftover in the address field would be prefixed to the address and make it invalid.
        await clearSafariAddress();
        await host.op({ op: 'type', app: SAFARI, value: `${origin}/${kind}\n` });
        await sleep(3000);
        // UNVERIFIED: that Safari exposes the input under its aria-label.
        const tapped = await host.op({ op: 'tap', app: SAFARI, label: FIELD_LABEL, timeout: 8 });
        if (!tapped.ok) throw new Error(`Safari: the ${kind} field page did not load (${origin})`);
        await sleep(1500);
        // Password and phone fields get the system keyboard; only the plain one keeps Pressay's.
        if (kind === 'plain') await voiceSurface(SAFARI, 'Safari');
        else restrictedField = kind;
      },
      /** The field's text (a password field reports bullets). */
      text: () => safariFieldText(FIELD_LABEL),
    },

    // --- Pressay app -----------------------------------------------------------------------------

    app: {
      /** Brings Pressay to the front (a cold start when it is not running). */
      async open() {
        for (let attempt = 0; attempt < 10; attempt += 1) {
          const reply = await host.op({ op: 'activate', app: bundle });
          if (reply.state === FOREGROUND) {
            front = bundle;
            await sleep(2500);
            return;
          }
          await sleep(1500);
        }
        throw new Error('Pressay did not come to the front');
      },
      /** Force-stops Pressay; on an iPhone this is what swiping it out of the app switcher does. */
      async kill() {
        await host.op({ op: 'terminate', app: bundle });
        await sleep(1000);
      },
      // On an iPad Pressay reports the foreground state even from behind another app or the home
      // screen, so it counts as in front only while the application it was left for is not.
      async foreground() {
        if ((await host.op({ op: 'state', app: bundle })).state !== FOREGROUND) return false;
        if (front === bundle) return true;
        return (await host.op({ op: 'state', app: front })).state !== FOREGROUND;
      },
      /** Labels and visible texts on screen. */
      async labels() {
        const seen = await scan(bundle, { max: 250 });
        if (seen) return [...new Set(seen.map((item) => item.label).filter(Boolean))];
        const texts = await find(bundle, `elementType == ${STATIC_TEXT}`, 25);
        return [...new Set([...(await buttons(bundle)), ...texts.map((item) => item.label)])];
      },
      async has(text) {
        if ((await host.app.labels()).some((item) => item.includes(text))) return true;
        return (
          (await host.op({ op: 'exists', app: bundle, label: text, timeout: 2 })).exists === true
        );
      },
      /** Taps the element whose label is `text`, else the one with the shortest label holding it. */
      async tap(text) {
        const labels = (await host.app.labels()).map((label) => ({ label }));
        const full = pick(labels, text)?.label ?? text;
        return host.op({ op: 'tap', app: bundle, label: full, timeout: 4 });
      },
      /** Replaces the content of the field with that label or placeholder. */
      async fill(field, value) {
        const fields = await scan(bundle, {
          types: [TEXT_FIELD, SECURE_FIELD, TEXT_VIEW, SEARCH_FIELD],
          max: 20,
        });
        const match = (fields ?? []).find(
          (item) => item.label.includes(field) || item.placeholder.includes(field),
        );
        const label = match ? match.label || match.placeholder : field;
        front = bundle;
        return host.op({ op: 'settext', app: bundle, label, value });
      },
      /** One step back: the page header's back button, else a sheet's close button. */
      async back() {
        for (const label of ['返回', '关闭']) {
          const tapped = await host.op({ op: 'tap', app: bundle, label, timeout: 2 });
          if (tapped.ok) {
            await sleep(1000);
            return tapped;
          }
        }
        // A sheet with no close button (the grabber only): swipe it down.
        if ((await host.app.labels()).includes(SHEET_GRABBER)) {
          await host.op({ op: 'drag', app: bundle, x: 0.5, y: 0.25, x2: 0.5, y2: 0.95 });
          await sleep(1200);
          return { ok: true };
        }
        return { ok: false, error: 'no back or close button on screen' };
      },
      /** Opens a bottom tab by its visible name: 首页, 历史记录, 词典, 账户. */
      async tab(name) {
        let tapped = await host.op({ op: 'tap', app: bundle, label: name, timeout: 4 });
        // A detail page left open by an earlier step hides the tab bar: go back to it first.
        for (let step = 0; !tapped.ok && step < 3; step += 1) {
          if (!(await host.app.back()).ok) break;
          tapped = await host.op({ op: 'tap', app: bundle, label: name, timeout: 4 });
        }
        if (!tapped.ok) throw new Error(`Pressay: no bottom tab named ${name}`);
        await sleep(2000);
      },
      /** Texts of the newest history entries, newest first (time prefix removed). */
      async history(limit = 3) {
        await host.op({ op: 'activate', app: bundle });
        front = bundle;
        await sleep(2500);
        for (let attempt = 0; attempt < 3; attempt += 1) {
          await host.app.tab('历史记录').catch(() => {});
          await sleep(500);
          // A plain predicate: a regular expression here makes the query slow enough to time out.
          const reply = await host.op({
            op: 'find',
            app: bundle,
            predicate: 'elementType == 9 AND label CONTAINS ", "',
            max: limit + 4,
          });
          const rows = (reply.els ?? [])
            .map((row) => row.l)
            .filter((label) => /^\d{1,2}:\d{2}, /u.test(label))
            .map((label) => label.replace(/^\d{1,2}:\d{2}, /u, ''))
            .slice(0, limit);
          if (rows.length > 0) return rows;
        }
        return [];
      },
      /** The words listed on the dictionary screen (a word spelled like one of the screen's own buttons is left out). */
      async dictionary() {
        await host.app.open();
        await host.app.tab('词典');
        const read = async () => {
          const rows =
            (await scan(bundle, { types: [BUTTON], max: 400 }))?.map((item) => item.label) ??
            (await buttons(bundle, 300));
          return [...new Set(rows.filter((label) => label && !DICTIONARY_CHROME.has(label)))];
        };
        // Right after the tab switch the scan can still hold the previous page's rows (history
        // rows read as dictionary words), so read until two reads in a row agree.
        let words = await read();
        for (let attempt = 0; attempt < 4; attempt += 1) {
          await sleep(1000);
          const again = await read();
          if (JSON.stringify(again) === JSON.stringify(words)) break;
          words = again;
        }
        return words;
      },
      /**
       * Numbers of the home screen: `words` (累计字数), and `used` / `limit` of the period quota;
       * null for a number the screen does not show (a Pro account has no quota card).
       */
      async usage() {
        await host.app.open();
        await host.app.tab('首页');
        const texts = (
          (await scan(bundle, { types: [STATIC_TEXT], max: 120 })) ??
          (await find(bundle, `elementType == ${STATIC_TEXT}`, 30))
        ).map((item) => item.label);
        // A metric's value is the text right before its name.
        const named = texts.indexOf('累计字数');
        const quota = /([\d,]+)\s*\/\s*([\d,]+)/u.exec(texts.join('\n'));
        return {
          words: named > 0 ? parseCount(texts[named - 1]) : null,
          used: quota ? parseCount(quota[1]) : null,
          limit: quota ? parseCount(quota[2]) : null,
        };
      },
    },

    // --- device ----------------------------------------------------------------------------------

    device: {
      async home() {
        await host.op({ op: 'home' });
        await sleep(1200);
      },
      /** The system text of the device clipboard; reading it brings the driver to the front for a moment. */
      async clipboard() {
        // UNVERIFIED: the pasteboard op (runner in front, the system's paste prompt answered).
        const reply = await host.op({ op: 'pasteboard', app: front, allow: '允许粘贴' });
        if (!reply.ok) throw new Error(`cannot read the device clipboard: ${reply.error}`);
        await sleep(1500);
        return reply.value ?? '';
      },
      /** 'pressay' or 'system': cycles the system keyboard switcher of the application in front. */
      async inputMethod(name) {
        for (let attempt = 0; attempt < 6; attempt += 1) {
          // The system keyboard is the only one made of key elements.
          const system = (await find(front, `elementType == ${KEY}`, 1)).length > 0;
          const pressay =
            !system &&
            ((await buttons(front)).some(
              (item) => item.includes(START) || item.includes(COMMAND),
            ) ||
              (await host.op({ op: 'exists', app: front, label: VOICE_TAB, timeout: 1 })).exists ===
                true);
          if (name === 'system' ? system : pressay) return;
          await tapAt(front, GLOBE);
          await sleep(1800);
        }
        throw new Error(`the ${name} keyboard did not appear`);
      },
      /** Installs an .app or .ipa; `replace: false` removes the installed app and its data first. */
      install(file, { replace = true } = {}) {
        if (!replace) {
          spawnSync('xcrun', [
            'devicectl',
            'device',
            'uninstall',
            'app',
            '--device',
            device,
            bundle,
          ]);
        }
        run('xcrun', ['devicectl', 'device', 'install', 'app', '--device', device, file]);
      },
      /** { name, build } of the installed Pressay, e.g. { name: '1.5.0', build: '65' }. */
      version() {
        const file = path.join(workDir, 'apps.json');
        // UNVERIFIED: the --bundle-id filter and the JSON keys (version, bundleVersion).
        run('xcrun', [
          'devicectl',
          'device',
          'info',
          'apps',
          '--device',
          device,
          '--bundle-id',
          bundle,
          '--json-output',
          file,
        ]);
        const apps = JSON.parse(readFileSync(file, 'utf8')).result?.apps ?? [];
        const app = apps.find((item) => item.bundleIdentifier === bundle);
        if (!app) throw new Error(`${bundle} is not installed on ${device}`);
        return { name: app.version ?? null, build: app.bundleVersion ?? null };
      },
    },
  };

  if (forward) {
    /**
     * 'online' | 'offline': only the app's path to the development backend. The host must own the
     * LAN forward to cut it; when another process holds the port, 'offline' throws.
     */
    host.device.network = (mode) => forward.set(mode);
    host.device.networkHistory = forward.history;
  }
  if (settingsScript) host.device.permission = settingsPermission;
  if (noPasscode) {
    // UNVERIFIED: unlocking by waking the screen and swiping up, on a phone without a passcode.
    host.device.lock = async () => {
      await host.op({ op: 'lockbtn' });
      await sleep(1500);
    };
    host.device.unlock = async () => {
      await host.op({ op: 'lockbtn' });
      await sleep(1000);
      await host.op({
        ...{ op: 'drag', app: SPRINGBOARD, x: 0.5, y: 0.98, x2: 0.5, y2: 0.35 },
        ...{ hold: 0.05, velocity: 1500 },
      });
      await sleep(1500);
    };
  }
  if (!fieldsOrigin) delete host.fields;
  return host;
}
