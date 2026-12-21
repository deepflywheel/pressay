/**
 * Android host driver for the scripted mobile acceptance cases (see ../mobile/host-contract.md).
 *
 * Everything goes through adb: taps by the accessibility label of the Pressay keyboard's buttons
 * (read with `uiautomator dump --windows`, which includes the input method window), the target
 * text from the target application's edit field, and speech as a WAV file copied into the Debug
 * app's private files, which the build substitutes for microphone samples.
 *
 * Commands and selectors that were not confirmed on the test phone or in the application source
 * are marked `UNVERIFIED`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sleep } from '../mobile/cases.mjs';
import { createCorpus } from '../mobile/speech.mjs';

const DEVICE_FILE = '/data/local/tmp/pressay-acceptance';
const LABELS = { START: '点击说话', STOP: '再次点击以完成', CANCEL: '取消录音', COMMAND: '帮我写' };
/** Visible names on the keyboard and in the app, from the Simplified Chinese resources. */
const KEYBOARD = {
  voiceTab: '语音',
  addKeyboard: '添加键盘',
  space: '空格',
  backspace: '删除',
  shift: '大写',
  releaseToCancel: '松开取消',
  cancel: '取消',
  returnKeys: ['换行', '前往', '加入', '下一项', '继续', '搜索', '发送', '完成'],
};
const TABS = ['首页', '历史记录', '词典', '账户'];
/** The same tabs while the interface is in Traditional Chinese (L1 switches to it). */
const TABS_TRADITIONAL = ['首頁', '歷史記錄', '詞典', '帳戶'];
/** Labelled controls of the dictionary screen that are not words. */
const DICTIONARY_CONTROLS = new Set([
  ...TABS,
  '搜索',
  '添加到词典',
  '编辑',
  '删除',
  '全部',
  '自动添加',
  '手动添加',
  '关闭',
]);
/** `{ paragraph: n }` counts paragraphs from 0, like the character offsets next to it. */
const FIRST_PARAGRAPH = 0;
const KEYCODE = { home: 3, back: 4, left: 21, right: 22, return: 66, delete: 67, wake: 224 };
const KEYCODE_A = 29;
const KEYCODE_SHIFT = 59;
const KEYCODE_CTRL = 113;
const KEYCODE_MOVE_HOME = 122;
const KEYCODE_MOVE_END = 123;
const KEYCODE_PASTE = 279;
const PERMISSIONS = {
  microphone: 'android.permission.RECORD_AUDIO',
  notifications: 'android.permission.POST_NOTIFICATIONS',
};
/** The second external application: Chrome's address bar (the field notes used it by hand). */
const CHROME = 'com.android.chrome/com.google.android.apps.chrome.Main';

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

/**
 * Nodes of a uiautomator dump with the attributes the cases use. A `--windows` dump wraps each
 * hierarchy in a `<window>` element; nodes of the input method window are flagged `ime`.
 */
function parseNodes(xml) {
  const nodes = [];
  let ime = false;
  for (const [tag, kind] of xml.matchAll(/<(window|node) [^>]*>/gu)) {
    const attribute = (name) => decode(new RegExp(` ${name}="([^"]*)"`, 'u').exec(tag)?.[1] ?? '');
    if (kind === 'window') {
      // UNVERIFIED: the window element's attribute names; 2 is AccessibilityWindowInfo.TYPE_INPUT_METHOD.
      ime = attribute('type') === '2' || /input.?method/iu.test(tag);
      continue;
    }
    const bounds = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/u.exec(attribute('bounds'));
    if (!bounds) continue;
    const [left, top, right, bottom] = bounds.slice(1).map(Number);
    nodes.push({
      // An empty field reports its placeholder as text; the hint attribute tells them apart.
      text: attribute('text') === attribute('hint') ? '' : attribute('text'),
      hint: attribute('hint'),
      label: attribute('content-desc'),
      type: attribute('class'),
      owner: attribute('package'),
      id: attribute('resource-id'),
      clickable: attribute('clickable') === 'true',
      password: attribute('password') === 'true',
      selected: attribute('selected') === 'true',
      ime,
      left,
      top,
      right,
      bottom,
      x: Math.round((left + right) / 2),
      y: Math.round((top + bottom) / 2),
    });
  }
  return nodes;
}

/** Labels and visible texts of nodes, each once, in screen order. */
const names = (nodes) => [
  ...new Set(nodes.flatMap((node) => [node.label, node.text]).filter(Boolean)),
];
/** The node a person would call `name`: a label first (buttons), then a visible text. */
const locate = (nodes, name) =>
  nodes.find((node) => named(node.label, name)) ?? nodes.find((node) => named(node.text, name));
/**
 * The keyboard's delete key, which carries no label on this build: on the pinyin surface the last
 * key of the bottom letter row (right of "m"); on the voice surface the key right above "@".
 */
const deleteKey = (nodes) => {
  const keys = nodes.filter((node) => node.clickable);
  // The English surface may show capitals.
  const m = nodes.find((node) => /^m$/iu.test(node.text) || /^m$/iu.test(node.label ?? ''));
  if (m) {
    return keys
      .filter((node) => Math.abs(node.y - m.y) < 40 && node.left >= m.right - 5)
      .toSorted((a, b) => b.x - a.x)[0];
  }
  const at = nodes.find((node) => node.text === '@' || node.label === '@');
  return (
    at &&
    keys
      .filter((node) => Math.abs(node.x - at.x) < 30 && node.bottom <= at.top + 5)
      .toSorted((a, b) => b.y - a.y)[0]
  );
};
const frame = (nodes) => ({
  left: Math.min(...nodes.map((node) => node.left)),
  top: Math.min(...nodes.map((node) => node.top)),
  right: Math.max(...nodes.map((node) => node.right)),
  bottom: Math.max(...nodes.map((node) => node.bottom)),
});
const characters = (text) => Array.from(text);

/**
 * Appends a page of list rows read after a scroll: the page overlaps the end of what was read
 * before, so only the rows after the longest overlap are new. Rows compare by their full label
 * (time and text), and two equal rows on one page both count.
 */
function appendPage(rows, page) {
  const same = (a, b) => a.time === b.time && a.text === b.text;
  // The page may begin above the rows read last (a list renders a window around the screen):
  // find where the end of what was read lies in the page, and keep only what follows it.
  let best = -1;
  for (let start = 0; start < page.length; start += 1) {
    for (let from = Math.max(0, rows.length - page.length); from < rows.length; from += 1) {
      const tail = rows.slice(from);
      if (tail.length > page.length - start) continue;
      if (tail.every((row, index) => same(row, page[start + index]))) {
        best = Math.max(best, start + tail.length);
        break;
      }
    }
  }
  const fresh = best < 0 ? page : page.slice(best);
  rows.push(...fresh);
  return fresh.length;
}
const escapePattern = (value) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

export function createAndroidHost(options) {
  const { adb, device, bundle, target, workDir, voice } = options;
  const targetPackage = target.split('/')[0];
  const otherComponent = options.other ?? CHROME;
  /** Device ports the Debug build reaches the development backend through (`adb reverse`). */
  const backendPorts = (options.backendPorts ?? [10040]).map(String);
  const mappingsFile = path.join(workDir, 'reverse-mappings.json');
  const airplaneFile = path.join(workDir, 'airplane-mode-on');
  mkdirSync(workDir, { recursive: true });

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
    // uiautomator leaves the previous file in place when it fails ("could not get idle state"
    // while a cursor blinks or an animation runs); remove it first so a failure is never read as
    // the current screen.
    const read = (attempt) =>
      shell(
        `${attempt > 0 ? 'sleep 1; ' : ''}rm -f ${DEVICE_FILE}.xml; uiautomator dump ${windows ? '--windows ' : ''}${DEVICE_FILE}.xml >/dev/null 2>&1; cat ${DEVICE_FILE}.xml 2>/dev/null; true`,
      );
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const xml = read(attempt);
      if (xml.includes('<node')) return parseNodes(xml);
    }
    // The sign-in code page never goes idle (its code cells keep animating, animations off or
    // not), so it cannot be read here at all.
    return [];
  };
  const tap = (node) => shell(`input tap ${node.x} ${node.y}`);
  const field = (nodes, owner = targetPackage) =>
    nodes.find((node) => node.owner === owner && node.type.endsWith('EditText'));
  /**
   * Nodes of the Pressay keyboard. When the dump does not mark the input method window, every
   * node of the Pressay package counts (the keyboard is the only Pressay window over another app).
   */
  const keyboardNodes = () => {
    const owned = dump(true).filter((node) => node.owner === bundle);
    const marked = owned.filter((node) => node.ime);
    return marked.length > 0 ? marked : owned;
  };
  const appNodes = () => {
    let nodes = dump(false).filter((node) => node.owner === bundle);
    // A Debug build shows a warnings banner over the tab bar; its right end dismisses it.
    const banner = nodes.find((node) => /Open debugger to view/u.test(node.label ?? ''));
    if (banner) {
      shell(`input tap ${banner.right - 45} ${banner.y}`);
      nodes = dump(false).filter((node) => node.owner === bundle);
    }
    return nodes;
  };
  /** Drags the app's screen vertically from `from` to `to` (fractions of its height). */
  const scrollBy = (from, to) => {
    const box = frame(appNodes());
    const x = Math.round((box.left + box.right) / 2);
    const at = (share) => Math.round(box.top + (box.bottom - box.top) * share);
    shell(`input swipe ${x} ${at(from)} ${x} ${at(to)} 500`);
  };
  /** Scrolls the current list back to its top. */
  const scrollToTop = async () => {
    for (let turn = 0; turn < 6; turn += 1) {
      const before = appNodes()
        .map((node) => `${node.label}@${node.top}`)
        .join('|');
      scrollBy(0.3, 0.85);
      await sleep(700);
      if (
        appNodes()
          .map((node) => `${node.label}@${node.top}`)
          .join('|') === before
      )
        break;
    }
  };
  const key = (...codes) => shell(`input keyevent ${codes.join(' ')}`);
  const combination = (...codes) => shell(`input keycombination ${codes.join(' ')}`);
  const typeAscii = (value) =>
    shell(`input text '${value.replace(/'/gu, '').replace(/ /gu, '%s')}'`);
  const clearField = () => {
    combination(KEYCODE_CTRL, KEYCODE_A);
    key(KEYCODE.delete);
  };
  const keyboardUp = async (label) => {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const shown = label ? await host.keyboard.has(label) : keyboardNodes().length > 0;
      if (shown) return true;
      await sleep(1500);
    }
    return false;
  };

  /** Moves the caret of the focused field to a character index of `text`. */
  const moveCaret = (text, index) => {
    const total = characters(text).length;
    const position = Math.max(0, Math.min(index, total));
    const fromStart = position <= total - position;
    // UNVERIFIED: Ctrl+Home / Ctrl+End as document start / end in the target's edit field.
    combination(KEYCODE_CTRL, fromStart ? KEYCODE_MOVE_HOME : KEYCODE_MOVE_END);
    let steps = fromStart ? position : total - position;
    while (steps > 0) {
      const batch = Math.min(steps, 100);
      key(...Array.from({ length: batch }, () => (fromStart ? KEYCODE.right : KEYCODE.left)));
      steps -= batch;
    }
  };
  /** Character range of paragraph `n` (paragraphs are separated by line breaks). */
  const paragraphRange = (text, n) => {
    const paragraphs = text.split('\n');
    const index = n - FIRST_PARAGRAPH;
    if (index < 0 || index >= paragraphs.length) {
      throw new Error(`paragraph ${n} does not exist (${paragraphs.length} paragraphs)`);
    }
    const from = paragraphs
      .slice(0, index)
      .reduce((sum, paragraph) => sum + characters(paragraph).length + 1, 0);
    return { from, length: characters(paragraphs[index]).length };
  };

  /** An external application with one edit field: restart or resume it, focus the field. */
  const editor = (component) => {
    const owner = component.split('/')[0];
    const bring = async (restart) => {
      // UNVERIFIED: Chrome's launcher activity name and that about:blank leaves only the address bar.
      const extra = component === CHROME ? ' -a android.intent.action.VIEW -d about:blank' : '';
      await settleApp();
      shell(`am start ${restart ? '-S ' : ''}-W -n ${component}${extra} >/dev/null`);
      await sleep(1500);
      const input = field(dump(false), owner);
      if (!input) throw new Error(`no edit field in ${component}`);
      tap(input);
      await sleep(1500);
      return input;
    };
    return {
      text: async () => field(dump(false), owner)?.text ?? '',
      /** Restarts the application with its field empty and focused and the voice keyboard up. */
      async open() {
        await bring(true);
        if (field(dump(false), owner)?.text) {
          clearField();
          await sleep(500);
        }
        if (!(await keyboardUp(LABELS.START))) {
          throw new Error('the Pressay voice keyboard did not appear');
        }
      },
      /** Brings the application back to the front, as it was left, with the keyboard up. */
      async focus() {
        await bring(false);
        if (!(await keyboardUp())) throw new Error('the Pressay keyboard did not appear');
      },
    };
  };

  const readMappings = () =>
    run(['reverse', '--list'])
      .split('\n')
      .map((line) => /(tcp:\d+)\s+(tcp:\d+)/u.exec(line))
      .filter(Boolean)
      .map((match) => ({ device: match[1], host: match[2] }));

  /**
   * Leaving Pressay within about a second of a page transition leaves the keyboard ignoring taps
   * on the microphone until the next input session (seen on the Samsung test phone, Debug build).
   * Let the transition finish before another application takes the foreground.
   */
  const settleApp = async () => {
    if (await host.app.foreground()) await sleep(2500);
  };

  /** Brings Pressay to the front and opens a bottom tab; detail pages are left with Back. */
  const openTab = async (name) => {
    await host.app.open();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const tabs = appNodes().filter((node) => node.label === name || node.text === name);
      const node = tabs.toSorted((a, b) => b.y - a.y)[0];
      const bar = appNodes().filter(
        (item) =>
          TABS.includes(item.label) ||
          TABS.includes(item.text) ||
          TABS_TRADITIONAL.includes(item.label) ||
          TABS_TRADITIONAL.includes(item.text),
      );
      if (node && bar.length >= TABS.length) {
        // A tap right after Pressay comes to the front is sometimes dropped; the other tabs carry
        // their name as the page title, so tap again until it shows.
        for (let retry = 0; retry < 3; retry += 1) {
          if (retry > 0)
            host.retaps.push({ kind: 'navigation', label: name, at: new Date().toISOString() });
          tap(node);
          await sleep(1500);
          const titles = appNodes()
            .filter((item) => item.y < 300)
            .flatMap((item) => [item.label, item.text]);
          const shown = [...TABS, ...TABS_TRADITIONAL].filter((tab) => titles.includes(tab));
          if (shown.length === 0 ? TABS.indexOf(name) <= 0 : shown.includes(name)) return;
        }
        return;
      }
      key(KEYCODE.back);
      await sleep(1200);
      if (!(await host.app.foreground())) await host.app.open();
    }
    throw new Error(`Pressay: the ${name} tab did not appear`);
  };

  const host = {
    options,
    /** Repeated taps and keyboard recoveries of the current case, emptied by the runner. */
    retaps: [],
    platform: 'android',
    /** Version groups of the installed Pressay builds (packages/contracts client-policy). */
    clientKinds: ['pressay-android-direct'],
    labels: LABELS,
    screenshotExtension: 'png',
    limits: {
      lock: '三星测试机设有锁屏 PIN，远程无法输入，熄屏锁定后没有人能解锁，脚本不发熄屏键',
      ...(options.fields
        ? {}
        : {
            fields:
              '测试机上没有已确认的带密码框、电话框的应用；用 options.fields 指定各类输入框所在的 Activity 后可用',
          }),
    },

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
      /** The glyph of the selected typing keyboard on the switch bar, or null on the voice face. */
      async selected() {
        // UNVERIFIED: the switch bar's segments report `selected` in a uiautomator dump.
        const nodes = keyboardNodes();
        if (names(nodes).some((name) => name.includes(LABELS.START))) return null;
        const bar = nodes.find(
          (node) => node.selected && ['拼', 'EN', 'NL'].includes(node.label || node.text),
        );
        return bar ? bar.label || bar.text : null;
      },
      /**
       * Swipes horizontally across the keyboard: `left` moves the finger to the left. On the voice
       * face the swipe starts on the round talk button, on a typing face on the space bar.
       */
      async swipe(direction) {
        // UNVERIFIED: the space bar's label on the Android typing face.
        const nodes = keyboardNodes();
        // Touches that start on the talk button never switch keyboards; the hint above it lets
        // touches through to the face, so start there.
        const anchor =
          nodes.find((node) => named(node.text, LABELS.START) && !node.clickable) ??
          nodes.find((node) => node.text === LABELS.START) ??
          nodes.find((node) => /^(空格|space)$/iu.test(node.label || node.text));
        if (!anchor) return { ok: false, error: 'no talk hint or space bar to swipe from' };
        const distance = 240 * (direction === 'left' ? -1 : 1);
        shell(`input swipe ${anchor.x} ${anchor.y} ${anchor.x + distance} ${anchor.y} 250`);
        await sleep(800);
        return { ok: true };
      },
      /** Labels and visible texts on the Pressay keyboard, top bar hints included. */
      labels: async () => names(keyboardNodes()),
      has: async (label) => (await host.keyboard.labels()).some((item) => named(item, label)),
      async tap(label) {
        const nodes = keyboardNodes();
        const node = locate(nodes, label) ?? (label === '删除' ? deleteKey(nodes) : undefined);
        if (!node) return { ok: false, error: `not found: ${label}` };
        tap(node);
        return { ok: true };
      },
      /**
       * Presses and holds a button with injected motion events, so the finger stays down while the
       * interface is read. `slideTo` is found on screen after the hold opened its picker.
       */
      async hold(label, { seconds = 1, slideTo, release = 'on' } = {}) {
        const before = keyboardNodes();
        const node = locate(before, label);
        if (!node) return { ok: false, error: `not found: ${label}`, during: [] };
        const box = frame(before);
        const during = new Set();
        const finger = { x: node.x, y: node.y };
        /** Moves the finger in steps: one jump would read as a flick, not a slide. */
        const slide = (x, y) => {
          const steps = 5;
          const moves = Array.from({ length: steps }, (_, index) => {
            const part = (index + 1) / steps;
            const stepX = Math.round(finger.x + (x - finger.x) * part);
            const stepY = Math.round(finger.y + (y - finger.y) * part);
            return `input motionevent MOVE ${stepX} ${stepY}`;
          });
          shell(moves.join('; '));
          finger.x = x;
          finger.y = y;
        };
        const look = () => {
          const nodes = keyboardNodes();
          for (const name of names(nodes)) during.add(name);
          return nodes;
        };
        let error;
        // UNVERIFIED: `input motionevent` keeping one touch down across separate invocations on this phone.
        shell(`input motionevent DOWN ${finger.x} ${finger.y}`);
        try {
          await sleep(seconds * 1000);
          let nodes = look();
          if (slideTo) {
            let block = nodes.find((item) => item !== node && named(item.text, slideTo));
            // The picker can take a moment longer to show than the hold itself.
            for (let wait = 0; !block && wait < 4; wait += 1) {
              await sleep(500);
              nodes = look();
              block = nodes.find((item) => item !== node && named(item.text, slideTo));
            }
            if (block) {
              slide(block.x, block.y);
              await sleep(400);
              nodes = look();
            } else {
              error = `not found while holding: ${slideTo}`;
            }
          }
          if (release === 'outside' || error) {
            // The cancel zone of a picker when one is open, otherwise the bottom middle of the
            // keyboard: off the pressed button, and the touch still belongs to that button.
            const cancel =
              nodes.find((item) => item.text === KEYBOARD.releaseToCancel) ??
              nodes.find((item) => item.text === KEYBOARD.cancel);
            const x = cancel?.x ?? Math.round((box.left + box.right) / 2);
            const y = cancel?.y ?? Math.round(box.bottom - (box.bottom - box.top) * 0.08);
            slide(x, y);
            await sleep(400);
            look();
          }
        } finally {
          shell(`input motionevent UP ${finger.x} ${finger.y}`);
        }
        return error
          ? { ok: false, error, during: [...during] }
          : { ok: true, during: [...during] };
      },
      /**
       * Taps key caps of the typing surface in order. Caps are found by the character they show;
       * 'space', 'return', 'delete' and 'shift' name the keys without a character.
       */
      async keys(sequence) {
        let nodes = keyboardNodes();
        const find = (name) => {
          if (name === 'space') return nodes.find((node) => node.text === KEYBOARD.space);
          if (name === 'return') {
            return nodes.find((node) => KEYBOARD.returnKeys.includes(node.text));
          }
          if (name === 'delete') return nodes.find((node) => node.label === KEYBOARD.backspace);
          if (name === 'shift') return nodes.find((node) => node.label === KEYBOARD.shift);
          // A letter cap shows its case (capitals on an empty English field); the key is the same.
          return (
            nodes.find((node) => node.text === name) ??
            (/^\p{L}$/u.test(name)
              ? nodes.find((node) => node.text.toLowerCase() === name.toLowerCase())
              : undefined)
          );
        };
        for (const name of sequence) {
          let node = find(name);
          if (!node) {
            // The layer may have changed (shift, 123, a candidate bar); read the keys again.
            await sleep(400);
            nodes = keyboardNodes();
            node = find(name);
          }
          if (!node) return { ok: false, error: `key not found: ${name}` };
          tap(node);
          await sleep(250);
          if (name.length > 1 && !['space', 'delete'].includes(name)) nodes = keyboardNodes();
        }
        return { ok: true };
      },
      /** Switches to the voice surface or to the first typing keyboard of the switcher bar. */
      async surface(name) {
        const showing = (nodes) =>
          name === 'voice'
            ? nodes.some((node) => named(node.label, LABELS.START))
            : nodes.some((node) => node.text === KEYBOARD.space);
        let nodes = keyboardNodes();
        if (showing(nodes)) return { ok: true };
        const voiceTab = nodes.find((node) => node.label === KEYBOARD.voiceTab);
        if (!voiceTab) return { ok: false, error: 'the keyboard switcher bar is not showing' };
        const tab =
          name === 'voice'
            ? voiceTab
            : nodes.find(
                (node) =>
                  node !== voiceTab &&
                  node.clickable &&
                  node.label &&
                  node.label !== KEYBOARD.addKeyboard &&
                  Math.abs(node.y - voiceTab.y) < 24,
              );
        if (!tab) return { ok: false, error: 'no typing keyboard in the switcher bar' };
        tap(tab);
        await sleep(1000);
        nodes = keyboardNodes();
        return showing(nodes) ? { ok: true } : { ok: false, error: `${name} surface did not show` };
      },
    },

    target: {
      text: async () => field(dump(false))?.text ?? '',
      /** Restarts the target application with an empty, focused field and the voice keyboard up. */
      async open(recovering = false) {
        await settleApp();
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
          // A recording left behind by a case that failed half way: end it without a result.
          if (await host.keyboard.has(LABELS.CANCEL)) await host.keyboard.tap(LABELS.CANCEL);
          else if ((await host.keyboard.surface('voice')).ok) return;
          await sleep(1500);
        }
        if (!recovering) {
          // The keyboard can stay dead after the app lost the foreground mid-transition; a few
          // seconds with the app in front bring it back. Recorded: the run reports it per case.
          host.retaps.push({
            kind: 'keyboard',
            label: 'voice keyboard',
            at: new Date().toISOString(),
          });
          await host.app.open();
          await sleep(4000);
          return host.target.open(true);
        }
        throw new Error('the Pressay voice keyboard did not appear');
      },
      /** Types ASCII text into the focused field. */
      async type(value) {
        typeAscii(value);
        await sleep(600);
      },
      /** 'return' | 'delete' | 'end' | 'home'; end and home act on the current line. */
      async key(name) {
        const code = { ...KEYCODE, end: KEYCODE_MOVE_END, home: KEYCODE_MOVE_HOME }[name];
        if (!['return', 'delete', 'end', 'home'].includes(name)) {
          throw new Error(`unknown key ${name}`);
        }
        key(code);
        await sleep(300);
      },
      /** 'all' | { paragraph: n } | { from, length }, in characters of the draft. */
      async select(what) {
        if (what === 'all') {
          combination(KEYCODE_CTRL, KEYCODE_A);
          await sleep(400);
          return;
        }
        const text = await host.target.text();
        const total = characters(text).length;
        const { from, length } =
          what.paragraph === undefined ? what : paragraphRange(text, what.paragraph);
        if (from === 0 && length >= total) {
          combination(KEYCODE_CTRL, KEYCODE_A);
        } else if (from + length >= total) {
          moveCaret(text, from);
          // UNVERIFIED: a three-key combination (Ctrl+Shift+End selects to the end of the text).
          combination(KEYCODE_CTRL, KEYCODE_SHIFT, KEYCODE_MOVE_END);
        } else {
          moveCaret(text, from);
          // One Shift+Right per character; each is its own `input` process, so long ranges are slow.
          shell(
            `i=0; while [ $i -lt ${length} ]; do input keycombination ${KEYCODE_SHIFT} ${KEYCODE.right}; i=$((i+1)); done`,
          );
        }
        await sleep(400);
      },
      /** 'end' | { paragraph: n, offset }. */
      async caret(position) {
        const text = await host.target.text();
        if (position === 'end') {
          moveCaret(text, characters(text).length);
        } else {
          const range = paragraphRange(text, position.paragraph);
          moveCaret(text, range.from + Math.min(position.offset ?? 0, range.length));
        }
        await sleep(300);
      },
      /** Pastes the device clipboard at the caret. */
      async paste() {
        key(KEYCODE_PASTE);
        await sleep(600);
      },
      /** Brings the draft back to the front, as it was left, with its keyboard up. */
      async focus() {
        shell(`am start -W -n ${target} >/dev/null`);
        await sleep(1200);
        const input = field(dump(false));
        if (!input) throw new Error(`no edit field in ${target}`);
        tap(input);
        if (!(await keyboardUp())) throw new Error('the Pressay keyboard did not appear');
      },
    },

    other: editor(otherComponent),

    ...(options.fields
      ? {
          fields: {
            /** Opens the Activity configured for `kind` and focuses its (password) field. */
            async open(kind) {
              const component = options.fields[kind];
              if (!component) throw new Error(`no ${kind} field application configured`);
              const owner = component.split('/')[0];
              shell(`am start -S -W -n ${component} >/dev/null`);
              await sleep(1500);
              const inputs = dump(false).filter(
                (node) => node.owner === owner && node.type.endsWith('EditText'),
              );
              const input = kind === 'password' ? inputs.find((node) => node.password) : inputs[0];
              if (!input) throw new Error(`no ${kind} field in ${component}`);
              tap(input);
              if (!(await keyboardUp())) throw new Error('the Pressay keyboard did not appear');
            },
          },
        }
      : {}),

    // --- Pressay app -----------------------------------------------------------------------------

    app: {
      /** Brings Pressay to the front; a cold start when it is not running. */
      async open() {
        shell(`monkey -p ${bundle} -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1`);
        for (let attempt = 0; attempt < 10; attempt += 1) {
          await sleep(1000);
          if (await host.app.foreground()) return;
        }
        throw new Error('Pressay did not come to the front');
      },
      /** Force-stops the app; this also stops its keyboard service until the system restarts it. */
      async kill() {
        // Force-stopping the package that hosts the current keyboard makes the system fall back to
        // another keyboard (seen on the Samsung test phone); put Pressay's back as the default.
        const current = shell('settings get secure default_input_method').trim();
        shell(`am force-stop ${bundle}`);
        await sleep(800);
        if (current.startsWith(`${bundle}/`)) shell(`ime set ${current}`);
      },
      /**
       * Removes Pressay's task the way swiping its card away in recents does, without the recents
       * interface: the activity manager's task removal, which does not force-stop the package.
       */
      async swipeAway() {
        // UNVERIFIED: `am stack list` line format and `am stack remove <taskId>` on Android 17.
        const stacks = shell('am stack list');
        const id = new RegExp(`taskId=(\\d+): ${escapePattern(bundle)}/`, 'u').exec(stacks)?.[1];
        if (!id) return { ok: false, error: 'Pressay has no task in recents' };
        shell(`am stack remove ${id}`);
        await sleep(800);
        return { ok: true };
      },
      async foreground() {
        const activities = shell('dumpsys activity activities');
        const resumed = /(?:topResumedActivity|mResumedActivity|ResumedActivity)[=:][^\n]*/u.exec(
          activities,
        )?.[0];
        return Boolean(resumed?.includes(`${bundle}/`));
      },
      /** Labels and visible texts of the Pressay window in front. */
      labels: async () => names(appNodes()),
      has: async (text) => (await host.app.labels()).some((item) => named(item, text)),
      async tap(text) {
        // Several matches are taken in screen order (the newest history entry comes first), except
        // under a confirmation dialog: it repeats a name of the page under it, is listed after it
        // and carries a Cancel button, so its own match is the last one. A row below the fold is
        // reached by scrolling the page.
        const find = () => {
          const nodes = appNodes();
          const exact = (item) => item.label === text || item.text === text;
          const first = nodes.findIndex(exact);
          const dialog =
            first >= 0 &&
            nodes.slice(first + 1).some((item) => item.label === '取消' || item.text === '取消');
          return (dialog ? nodes.findLast(exact) : nodes[first]) ?? locate(nodes, text);
        };
        let node = find();
        for (let page = 0; !node && page < 3; page += 1) {
          shell('input swipe 540 1500 540 800 300');
          await sleep(700);
          node = find();
        }
        if (!node) return { ok: false, error: `not found: ${text}` };
        tap(node);
        await sleep(600);
        return { ok: true };
      },
      /** Types ASCII into the field with that label or placeholder, replacing what it holds. */
      async fill(name, value) {
        if (!/^[\x20-\x7e]*$/u.test(value)) {
          return { ok: false, error: 'adb can only type ASCII text' };
        }
        const nodes = appNodes();
        const inputs = nodes.filter((node) => node.type.endsWith('EditText'));
        let input = inputs.find((node) =>
          [node.hint, node.label, node.text].some((item) => named(item, name)),
        );
        if (!input) {
          // A field named by a caption above it.
          const caption = locate(nodes, name);
          input =
            caption &&
            inputs
              .filter((node) => node.bottom >= caption.top)
              .toSorted((a, b) => Math.abs(a.y - caption.y) - Math.abs(b.y - caption.y))[0];
        }
        if (!input) return { ok: false, error: `field not found: ${name}` };
        tap(input);
        await sleep(800);
        if (input.text) clearField();
        typeAscii(value);
        await sleep(600);
        return { ok: true };
      },
      /**
       * Types ASCII digits or letters into whatever field has focus, for a screen that cannot be
       * read (an addition to the contract). The value is never echoed into an error message.
       */
      async typeFocused(value) {
        if (!/^[A-Za-z0-9]+$/u.test(value)) return { ok: false, error: 'only letters and digits' };
        const result = spawnSync(adb, ['-s', device, 'shell', `input text ${value}`], {
          encoding: 'utf8',
        });
        await sleep(600);
        return result.status === 0 ? { ok: true } : { ok: false, error: 'input text failed' };
      },
      /**
       * Swipes the list row whose label contains `row` to the left and taps the action it reveals
       * (history: Copy / More).
       */
      async rowAction(row, action) {
        const target = appNodes()
          .filter((node) => node.clickable && (node.label || node.text).includes(row))
          .toSorted(
            (a, b) =>
              (b.right - b.left) * (b.bottom - b.top) - (a.right - a.left) * (a.bottom - a.top),
          )[0];
        if (!target) return { ok: false, error: `no row: ${row}` };
        shell(`input swipe ${target.right - 60} ${target.y} ${target.left + 120} ${target.y} 400`);
        await sleep(900);
        const button = appNodes().find(
          (node) =>
            (node.label === action || node.text === action) &&
            node.y >= target.top &&
            node.y <= target.bottom,
        );
        if (!button) return { ok: false, error: `no ${action} on the row ${row}` };
        tap(button);
        await sleep(800);
        return { ok: true };
      },
      /** In edit mode the keyboards page shows a remove button at the left of every row. */
      async tapInRow(row, action) {
        const nodes = appNodes();
        const target = nodes.find((node) => node.text === row || node.label === row);
        if (!target) return { ok: false, error: `no row: ${row}` };
        const button = nodes
          .filter((node) => node.label === action || node.text === action)
          .toSorted((a, b) => Math.abs(a.y - target.y) - Math.abs(b.y - target.y))[0];
        if (!button || Math.abs(button.y - target.y) > 120) {
          return { ok: false, error: `no ${action} beside ${row}` };
        }
        tap(button);
        await sleep(800);
        return { ok: true };
      },
      /** Drags the row named `name` by its handle (right edge) onto the row named `onto`. */
      async drag(name, onto) {
        // UNVERIFIED: `input draganddrop` picks up the row by its drag handle.
        const nodes = appNodes();
        const from = nodes.find((node) => node.text === name);
        const to = nodes.find((node) => node.text === onto);
        if (!from || !to) return { ok: false, error: `no row: ${from ? onto : name}` };
        const x = 1080 - 90;
        const y = to.y + (to.y < from.y ? -20 : 20);
        shell(`input draganddrop ${x} ${from.y} ${x} ${y} 1500`);
        await sleep(1000);
        return { ok: true };
      },
      async back() {
        key(KEYCODE.back);
        await sleep(800);
      },
      /** Opens a bottom tab by its visible name. */
      tab: (name) => openTab(name),
      /** Texts of the newest history entries, newest first (time prefix removed). */
      async history(limit = 3) {
        shell(`monkey -p ${bundle} -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1`);
        await sleep(2500);
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const tab = dump(false).find(
            (node) => node.owner === bundle && node.label === '历史记录',
          );
          if (!tab) {
            // A detail or settings page hides the tab bar: step back towards the tabs.
            shell('input keyevent KEYCODE_BACK');
            await sleep(1200);
            continue;
          }
          tap(tab);
          await sleep(2500);
          const rows = await host.app.historyRows(limit);
          if (rows.length > 0) return rows.map((row) => row.text);
        }
        return [];
      },
      /**
       * Rows of the history list as shown now (its filter kept), from the top, scrolling until
       * `limit` rows or the end: `{ time, text }` each, in order, equal rows kept apart.
       */
      async historyRows(limit = 50) {
        const page = () =>
          appNodes()
            .filter((node) => /^\d{1,2}:\d{2}, /u.test(node.label))
            .sort((a, b) => a.top - b.top)
            .map((node) => {
              const [, time, text] = /^(\d{1,2}:\d{2}), ([\s\S]*)$/u.exec(node.label);
              return { time, text };
            });
        await scrollToTop();
        const rows = [];
        for (let turn = 0; turn < 20 && rows.length < limit; turn += 1) {
          const current = page();
          if (current.length === 0 || (turn > 0 && appendPage(rows, current) === 0)) break;
          if (turn === 0) rows.push(...current);
          scrollBy(0.7, 0.3);
          await sleep(1000);
        }
        // Leave the list at its top, where the filter and retention controls are.
        await scrollToTop();
        return rows.slice(0, limit);
      },
      /** The words listed on the dictionary screen (all sources), scrolling to the end of the list. */
      async dictionary() {
        await openTab('词典');
        await scrollToTop();
        const words = [];
        for (let page = 0; page < 12; page += 1) {
          const nodes = appNodes();
          const bar = nodes.find((node) => node.label === '首页' || node.text === '首页');
          const rows = nodes.filter(
            (node) =>
              node.clickable &&
              node.label &&
              !DICTIONARY_CONTROLS.has(node.label) &&
              (!bar || node.bottom < bar.top),
          );
          const fresh = rows.map((node) => node.label).filter((word) => !words.includes(word));
          if (fresh.length === 0) break;
          words.push(...fresh);
          scrollBy(0.7, 0.3);
          await sleep(1200);
        }
        await scrollToTop();
        return words;
      },
      /**
       * Numbers of the home screen: `words` is the lifetime word count (the screen abbreviates it
       * from one thousand up, e.g. 1.8K), `used` and `limit` the period quota; a value the screen
       * does not show (Pro has no quota card, statistics are a dash offline) is null. The account
       * screen shows no usage numbers.
       */
      async usage() {
        await openTab('首页');
        await sleep(1500);
        const text = appNodes()
          .map((node) => node.text || node.label)
          .filter(Boolean)
          .join('\n');
        const number = (value) => Number(value.replace(/,/gu, ''));
        const scale = { '': 1, K: 1e3, M: 1e6, B: 1e9, T: 1e12 };
        // The word total is the only figure in 字 alone; its caption may come later in the
        // reading order (the screen lays the figures out before their captions).
        const words =
          /([\d.]+)([KMBT]?) 字\s*\n累计字数/u.exec(text) ?? /^([\d.]+)([KMBT]?) 字$/mu.exec(text);
        const quota = /([\d,]+) \/\s*([\d,]+)/u.exec(text);
        return {
          words: words ? Math.round(Number(words[1]) * scale[words[2]]) : null,
          /** True when the total is shown abbreviated (6.3K) and small increases cannot be read. */
          approximate: Boolean(words?.[2]),
          used: quota ? number(quota[1]) : null,
          limit: quota ? number(quota[2]) : null,
        };
      },
    },

    // --- device ------------------------------------------------------------------------------

    device: {
      /** The URI the foreground activity was started with (the browser or store page opened). */
      async openedUrl() {
        // UNVERIFIED: `dat=` of the resumed activity in `dumpsys activity activities`.
        const dump = shell('dumpsys activity activities');
        const resumed = /mResumedActivity[^\n]*|topResumedActivity[^\n]*/u.exec(dump)?.[0] ?? '';
        const record = dump.slice(Math.max(0, dump.indexOf(resumed)));
        return /dat=(https?:\/\/[^\s}]+)/u.exec(record)?.[1] ?? null;
      },
      async home() {
        key(KEYCODE.home);
        await sleep(800);
      },
      /**
       * 'offline' removes the `adb reverse` mappings of the backend ports, the Debug build's only
       * path to the development backend, and turns on airplane mode, so the speech providers the
       * phone reaches directly are gone too, as when a person loses the network; adb keeps its USB
       * connection. 'online' restores exactly the mappings that were removed, turns airplane mode
       * off when this host turned it on, and waits until the phone reaches the internet again.
       * Other mappings (Metro, the development website) stay.
       */
      async network(mode) {
        if (mode === 'offline') {
          const cut = readMappings().filter((mapping) =>
            backendPorts.includes(mapping.device.slice(4)),
          );
          const saved = existsSync(mappingsFile)
            ? JSON.parse(readFileSync(mappingsFile, 'utf8'))
            : [];
          const remembered = [
            ...saved,
            ...cut.filter((mapping) => !saved.some((item) => item.device === mapping.device)),
          ];
          if (remembered.length === 0) {
            return {
              ok: false,
              error: `no adb reverse mapping for port ${backendPorts.join(', ')}`,
            };
          }
          // Remembered on disk too, so a run that dies offline can still be restored.
          writeFileSync(mappingsFile, JSON.stringify(remembered));
          for (const mapping of cut) run(['reverse', '--remove', mapping.device]);
          if (shell('settings get global airplane_mode_on').trim() !== '1') {
            shell('cmd connectivity airplane-mode enable');
            writeFileSync(airplaneFile, 'on');
          }
          return { ok: true, mappings: remembered };
        }
        if (mode !== 'online') throw new Error(`unknown network mode ${mode}`);
        const saved = existsSync(mappingsFile)
          ? JSON.parse(readFileSync(mappingsFile, 'utf8'))
          : [];
        for (const mapping of saved) run(['reverse', mapping.device, mapping.host]);
        rmSync(mappingsFile, { force: true });
        if (existsSync(airplaneFile)) {
          shell('cmd connectivity airplane-mode disable');
          rmSync(airplaneFile, { force: true });
          // Wi-Fi takes a few seconds to come back after airplane mode.
          for (let wait = 0; wait < 30; wait += 1) {
            if (/ 0% packet loss/u.test(shell('ping -c 1 -W 2 8.8.8.8 2>&1; true'))) break;
            await sleep(1000);
          }
        }
        return { ok: true, mappings: saved };
      },
      /**
       * 'microphone' | 'notifications', 'granted' | 'revoked', with the package manager. Revoking
       * a runtime permission makes Android kill the app's process.
       */
      async permission(name, state) {
        const permission = PERMISSIONS[name];
        if (!permission || !['granted', 'revoked'].includes(state)) {
          throw new Error(`unknown permission change ${name} ${state}`);
        }
        shell(`pm ${state === 'granted' ? 'grant' : 'revoke'} ${bundle} ${permission}`);
        await sleep(500);
      },
      /** Wakes the screen and dismisses a keyguard that has no credential. */
      async unlock() {
        key(KEYCODE.wake);
        shell('wm dismiss-keyguard');
        await sleep(800);
      },
      /** 'pressay' | 'system': the current input method, by `ime`. */
      async inputMethod(name) {
        const all = shell('ime list -s -a').split(/\s+/u).filter(Boolean);
        const enabled = shell('ime list -s').split(/\s+/u).filter(Boolean);
        const pressay = all.find(
          (id) => id.startsWith(`${bundle}/`) && id.includes('PressayKeyboardService'),
        );
        let id = pressay;
        if (name === 'system') {
          const others = enabled.filter((item) => item !== pressay && !/adbkeyboard/iu.test(item));
          // UNVERIFIED: the Samsung keyboard's package name; any other enabled keyboard is the fallback.
          id =
            options.systemIme ??
            others.find((item) => /honeyboard|inputmethod\.latin/iu.test(item)) ??
            others[0];
        } else if (name !== 'pressay') {
          throw new Error(`unknown input method ${name}`);
        }
        if (!id) throw new Error(`no ${name} input method on the device`);
        shell(`ime enable ${id} >/dev/null; ime set ${id}`);
        await sleep(800);
        return { ok: true, id };
      },
      /**
       * Installs a package. `replace` (the default) installs over the installed Pressay and keeps
       * its data; `replace: false` uninstalls Pressay first, so the install is a first install.
       */
      async install(file, { replace = true } = {}) {
        if (!replace) {
          spawnSync(adb, ['-s', device, 'uninstall', bundle], { encoding: 'utf8' });
        }
        const result = spawnSync(adb, ['-s', device, 'install', ...(replace ? ['-r'] : []), file], {
          encoding: 'utf8',
          maxBuffer: 1 << 28,
        });
        const output = `${result.stdout}${result.stderr}`.trim();
        return result.status === 0 && /Success/u.test(output)
          ? { ok: true }
          : { ok: false, error: output.slice(-400) };
      },
      /** { name, build } of the installed Pressay, or null when it is not installed. */
      async version() {
        const info = shell(`dumpsys package ${bundle}`);
        const name = /versionName=(\S+)/u.exec(info)?.[1];
        const build = /versionCode=(\d+)/u.exec(info)?.[1];
        return name ? { name, build: Number(build) } : null;
      },
      /**
       * The device clipboard text. adb cannot read the clipboard, so it is pasted into the second
       * application's field and read back: that application comes to the front (call
       * `target.focus()` afterwards) and a single-line field flattens line breaks.
       */
      async clipboard() {
        await host.other.open();
        key(KEYCODE_PASTE);
        await sleep(800);
        return host.other.text();
      },
      /** Texts of Pressay's active notifications (an addition to the contract, for the recording notice). */
      async notifications() {
        // UNVERIFIED: the record layout of `dumpsys notification --noredact` on this phone.
        const records = shell('dumpsys notification --noredact').split(/NotificationRecord\(/u);
        return records
          .filter((record) => record.includes(`pkg=${bundle} `))
          .flatMap((record) =>
            [
              ...record.matchAll(/android\.(?:title|text)=(?:String|SpannableString) \((.*)\)/gu),
            ].map((match) => match[1]),
          );
      },
    },
  };
  return host;
}
