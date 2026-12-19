/**
 * HarmonyOS host driver for the scripted mobile acceptance cases (see ../mobile/host-contract.md).
 *
 * Everything goes through hdc: the interface is read with `uitest dumpLayout` (it includes the
 * input method window), taps go through `uitest uiInput`, and speech is a WAV file sent into the
 * debuggable app's sandbox, which the build substitutes for microphone samples.
 *
 * The keyboard's buttons carry no accessibility label on HarmonyOS, so they are found by the
 * status text and by geometry: the main voice button is the largest button, cancel is the topmost
 * button while recording, and the command key is the bottom-left button. Elements that show a
 * text (key caps, picker blocks, hints) are found by that text.
 *
 * Commands and selectors that were not confirmed on the test phone or in the application source
 * are marked `UNVERIFIED`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sleep } from '../mobile/cases.mjs';
import { createCorpus } from '../mobile/speech.mjs';

const DEVICE_FILE = '/data/local/tmp/pressay-acceptance';
const NOTES = 'com.huawei.hmos.notepad';
// UNVERIFIED: the system browser's bundle and ability names (the field notes only say "browser").
const BROWSER = { bundle: 'com.huawei.hmos.browser', ability: 'MainAbility' };
const LABELS = { START: '点击说话', STOP: '再次点击以完成', CANCEL: '取消录音', COMMAND: '帮我写' };
/** Visible names on the keyboard and in the app, from the Simplified Chinese resources. */
const KEYBOARD = {
  space: '空格',
  delete: '删除',
  undo: '撤销',
  redo: '重做',
  rewriteAll: '所有文本',
  rewriteParagraph: '这一段',
  returnKeys: ['换行', '前往', '加入', '下一项', '继续', '搜索', '发送', '完成'],
};
const TABS = ['首页', '历史记录', '词典', '账户'];
/** The same tabs while the interface is in Traditional Chinese. */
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
/** OpenHarmony key codes for `uitest uiInput keyEvent`. */
/** The translation targets page (its title) and the remove-button label prefix of Android. */
const TARGETS_TITLE = '翻译目标语言';
const REMOVE_PREFIX = '移除';
const DICTIONARY_ADD = '添加到词典';
const SHEET_CLOSE = '关闭';
const KEYCODE = {
  left: 2014,
  right: 2015,
  a: 2017,
  v: 2038,
  shift: 2047,
  return: 2054,
  delete: 2055,
  ctrl: 2072,
  home: 2081,
  end: 2082,
};
const INPUT_TYPES = /TextInput|TextArea|Search|RichEditor/u;

const named = (label, name) => label.includes(name);

/** Flattens a dumpLayout tree; every node carries the bundle and ability of its window. */
function parseNodes(json) {
  const nodes = [];
  const walk = (node, owner, ability, dialog = false) => {
    const attributes = node.attributes ?? {};
    // A sheet or an alert is drawn in a Dialog subtree over the page, whose nodes stay listed.
    const layered = dialog || attributes.type === 'Dialog';
    const bounds = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/u.exec(attributes.bounds ?? '');
    if (bounds) {
      const [left, top, right, bottom] = bounds.slice(1).map(Number);
      nodes.push({
        text: attributes.text ?? '',
        type: attributes.type ?? '',
        id: attributes.id ?? '',
        hint: attributes.hint ?? '',
        description: attributes.description ?? '',
        clickable: attributes.clickable === 'true',
        selected: attributes.selected === 'true',
        dialog: layered,
        owner,
        ability,
        left,
        top,
        right,
        bottom,
        area: (right - left) * (bottom - top),
        x: Math.round((left + right) / 2),
        y: Math.round((top + bottom) / 2),
      });
    }
    for (const child of node.children ?? []) walk(child, owner, ability, layered);
  };
  for (const window of json.children ?? []) {
    walk(window, window.attributes?.bundleName ?? '', window.attributes?.abilityName ?? '');
  }
  return nodes;
}

/** Visible texts of nodes, each once, in tree order. */
const names = (nodes) => [
  ...new Set(nodes.flatMap((node) => [node.text, node.description]).filter(Boolean)),
];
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

export function createHarmonyHost(options) {
  const { hdc, device, bundle, workDir, voice } = options;
  const browser = options.other ?? BROWSER;
  /** Device ports the debug build reaches the development backend through (`hdc rport`). */
  const backendPorts = (options.backendPorts ?? [10040]).map(String);
  const mappingsFile = path.join(workDir, 'reverse-mappings.json');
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
      // Remove the previous file so a failed dump is never read as the current screen.
      await shell(`rm -f ${DEVICE_FILE}.json; uitest dumpLayout -p ${DEVICE_FILE}.json`);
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
  const keyEvent = (...codes) => shell(`uitest uiInput keyEvent ${codes.join(' ')}`);
  /** The same key (combination) `count` times in one shell call. */
  const repeatKey = (count, ...codes) =>
    count > 0
      ? shell(
          `i=0; while [ $i -lt ${count} ]; do uitest uiInput keyEvent ${codes.join(' ')}; i=$((i+1)); done`,
        )
      : null;
  /** Nodes of the Pressay keyboard window (the app's own window belongs to EntryAbility). */
  const keyboardOf = (nodes) =>
    nodes.filter((node) => node.owner === bundle && node.ability !== 'EntryAbility');
  const keyboard = async () => keyboardOf(await dump());
  const appNodes = async () =>
    (await dump()).filter((node) => node.owner === bundle && node.ability === 'EntryAbility');
  /** Drags the app's screen vertically from `from` to `to` (fractions of its height). */
  const scrollBy = async (from, to) => {
    const box = frame(await appNodes());
    const x = Math.round((box.left + box.right) / 2);
    const at = (share) => Math.round(box.top + (box.bottom - box.top) * share);
    await shell(`uitest uiInput swipe ${x} ${at(from)} ${x} ${at(to)} 800`);
  };
  /** Scrolls the current list back to its top. */
  const scrollToTop = async () => {
    const shape = async () =>
      (await appNodes()).map((node) => `${node.text}@${node.top}`).join('|');
    for (let turn = 0; turn < 6; turn += 1) {
      const before = await shape();
      await scrollBy(0.3, 0.85);
      await sleep(700);
      if ((await shape()) === before) break;
    }
  };
  const status = (nodes) => nodes.filter((node) => node.type === 'Text').map((node) => node.text);
  // The keyboard follows the interface language (ImeController capsule copy): match every variant.
  // From 08:00 the ending warning and countdown replace the stop hint while still recording.
  const STOP_TEXTS = [LABELS.STOP, '再次點擊以完成', 'Tap again to finish', '自动结束', '自動結束'];
  const START_TEXTS = [LABELS.START, '點擊開始說話', 'Tap to speak'];
  const recording = (nodes) =>
    status(nodes).some((text) => STOP_TEXTS.some((variant) => text.includes(variant)));
  const idle = (nodes) =>
    status(nodes).some((text) => START_TEXTS.some((variant) => text.includes(variant)));
  const body = (nodes) =>
    nodes.find((node) => node.owner === NOTES && node.id.startsWith('content_area'));
  /** The keyboard's states as the labels the shared cases ask for, then its visible texts. */
  const keyboardNames = (nodes) => {
    // The state name in the language the keyboard shows; the ending warning still means stop.
    const shown = (variants) =>
      variants.filter((variant) => status(nodes).some((text) => text.includes(variant)));
    const stops = shown(STOP_TEXTS).map((text) =>
      STOP_TEXTS.indexOf(text) >= 3 ? LABELS.STOP : text,
    );
    const states = recording(nodes)
      ? [...stops, LABELS.CANCEL]
      : idle(nodes)
        ? [...shown(START_TEXTS), LABELS.COMMAND]
        : [];
    return [...new Set([...states, ...names(nodes)])];
  };
  /** A keyboard element by the name a person would use: unlabelled buttons by geometry, the rest by text. */
  const locate = (nodes, asked) => {
    // A state name in another interface language means the same control.
    const label = START_TEXTS.includes(asked)
      ? LABELS.START
      : STOP_TEXTS.slice(0, 3).includes(asked)
        ? LABELS.STOP
        : asked;
    const buttons = nodes.filter((node) => node.type === 'Button');
    const active = recording(nodes);
    const waiting = idle(nodes);
    const leftColumn = buttons.filter((item) => item.x < 300).toSorted((a, b) => b.top - a.top);
    if (label === LABELS.CANCEL && active) return buttons.toSorted((a, b) => a.top - b.top)[0];
    if (label === LABELS.COMMAND && waiting) return leftColumn[0];
    if ((label === LABELS.STOP && active) || (label === LABELS.START && waiting)) {
      return buttons.toSorted((a, b) => b.area - a.area)[0];
    }
    // UNVERIFIED: undo sits one key above the command key and redo one above undo (VoiceFace layout).
    if (label === KEYBOARD.undo && waiting) return leftColumn[1];
    if (label === KEYBOARD.redo && waiting) return leftColumn[2];
    const found =
      nodes.find((node) => node.text === label) ?? nodes.find((node) => named(node.text, label));
    if (found || label !== KEYBOARD.delete) return found;
    // The delete key carries no label on this build: on the pinyin surface it is the last key of
    // the bottom letter row (right of "m"); on the voice surface it sits right above "@".
    const keys = nodes.filter((node) => node.clickable && node.type !== 'Text');
    // The English surface may show capitals.
    const m = nodes.find((node) => node.type === 'Text' && /^m$/iu.test(node.text));
    if (m) {
      return keys
        .filter((node) => Math.abs(node.y - m.y) < 40 && node.left >= m.right)
        .toSorted((a, b) => b.x - a.x)[0];
    }
    const at = nodes.find((node) => node.type === 'Text' && node.text === '@');
    const atKey =
      at &&
      buttons.find(
        (node) =>
          node.left <= at.x && node.right >= at.x && node.top <= at.y && node.bottom >= at.y,
      );
    return (
      atKey &&
      buttons
        .filter((node) => Math.abs(node.x - atKey.x) < 30 && node.bottom <= atKey.top)
        .toSorted((a, b) => b.y - a.y)[0]
    );
  };
  const keyboardUp = async (label) => {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await sleep(1500);
      const shown = label ? await host.keyboard.has(label) : (await keyboard()).length > 0;
      if (shown) return true;
    }
    return false;
  };

  /**
   * Runs one `uitest uiInput` gesture and reads the keyboard while the finger is down. uitest
   * gestures are single commands, so the layout is dumped from a second hdc call meanwhile.
   */
  const gesture = async (command) => {
    // UNVERIFIED: that a layout dump works while another uitest gesture is in progress.
    const child = spawn(hdc, ['-t', device, 'shell', `uitest uiInput ${command}`]);
    const done = new Promise((resolve) => {
      child.on('close', resolve);
      child.on('error', resolve);
    });
    let finished = false;
    void done.then(() => {
      finished = true;
    });
    const seen = [];
    await sleep(700);
    for (let sample = 0; sample < 4 && !finished; sample += 1) {
      try {
        const text = run([
          'shell',
          `uitest dumpLayout -p ${DEVICE_FILE}-hold.json >/dev/null; cat ${DEVICE_FILE}-hold.json`,
        ]);
        seen.push(...keyboardOf(parseNodes(JSON.parse(text))));
      } catch {
        // A dump that fails mid-gesture only loses this sample.
      }
      await sleep(200);
    }
    await done;
    return seen;
  };

  /** Moves the caret of the focused field to a character index of `text`. */
  const moveCaret = async (text, index) => {
    const total = characters(text).length;
    const position = Math.max(0, Math.min(index, total));
    const fromStart = position <= total - position;
    // UNVERIFIED: Ctrl+Home / Ctrl+End and arrow keys from `uitest uiInput keyEvent` in Notes.
    await keyEvent(KEYCODE.ctrl, fromStart ? KEYCODE.home : KEYCODE.end);
    await repeatKey(
      fromStart ? position : total - position,
      fromStart ? KEYCODE.right : KEYCODE.left,
    );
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

  const readMappings = () =>
    // `fport ls` lists the forward and reverse tasks of every connected device.
    // UNVERIFIED: its line format (target, two tcp ends, a [Reverse] marker).
    spawnSync(hdc, ['fport', 'ls'], { encoding: 'utf8' })
      .stdout.split('\n')
      .filter((line) => line.includes(device) && /reverse/iu.test(line))
      .map((line) => /(tcp:\d+)\s+(tcp:\d+)/u.exec(line))
      .filter(Boolean)
      .map((match) => ({ device: match[1], host: match[2] }));

  /**
   * Rows of the translation targets page: each language name with the unlabelled remove button
   * on its row (the leftmost of the row's buttons on the right; the rightmost is the drag
   * handle).
   */
  const removeButtons = (nodes) => {
    if (!nodes.some((node) => node.text === TARGETS_TITLE && node.y < 330)) return [];
    const buttons = nodes.filter(
      (node) => node.type === 'Button' && !node.text && node.left > 540 && node.y > 330,
    );
    return nodes
      .filter((node) => node.type === 'Text' && node.text && node.y > 330 && node.x < 540)
      .map((node) => ({
        name: node.text,
        button: buttons
          .filter((button) => Math.abs(button.y - node.y) < 60)
          .toSorted((a, b) => a.x - b.x)[0],
      }))
      .filter((row) => row.button);
  };

  /**
   * The dictionary page's add button: the unlabelled floating button at the bottom right, above
   * the tab bar (the Android build labels it "添加到词典"; the header's right button is search).
   */
  const dictionaryAddButton = (nodes) => {
    if (
      !nodes.some((node) => node.text === '词典' && node.y < 330 && node.x > 300 && node.x < 780)
    ) {
      return undefined;
    }
    // The tab bar, not the page title (the dictionary page's title is also "词典").
    const bar = Math.min(
      ...nodes.filter((node) => TABS.includes(node.text) && node.y > 1500).map((node) => node.top),
    );
    return nodes
      .filter(
        (node) =>
          node.type === 'Button' &&
          !node.text &&
          // A round button: as tall as it is wide (the rows' delete buttons are wider).
          Math.abs(node.right - node.left - (node.bottom - node.top)) < 20 &&
          node.left > 700 &&
          node.top > 1200 &&
          node.bottom < bar,
      )
      .toSorted((a, b) => a.bottom - b.bottom)
      .at(-1);
  };

  /** A bottom sheet's close button: unlabelled, at the right end of the sheet's title row. */
  const sheetCloseButton = (nodes) => {
    // A sheet's close button: the unlabelled button at the top right of the Dialog layer.
    const layer = nodes.filter((node) => node.dialog);
    if (layer.length > 0) {
      return layer
        .filter((node) => node.type === 'Button' && !node.text && node.left > 780)
        .toSorted((a, b) => a.top - b.top)[0];
    }
    const title = nodes.find(
      (node) => node.type === 'Text' && node.text && node.y > 600 && node.left < 200,
    );
    if (!title) return undefined;
    return nodes.find(
      (node) =>
        node.type === 'Button' && !node.text && node.left > 780 && Math.abs(node.y - title.y) < 60,
    );
  };

  /**
   * Leaves a detail page. The system Back key leaves Pressay altogether from a detail page on the
   * test phone (settings, translation targets) instead of returning to the previous page, so the
   * page's own back button is used when there is one: the unlabelled button in the top left
   * corner of the header.
   */
  const pageBack = async () => {
    const nodes = await appNodes();
    const button = nodes.find(
      (node) => node.type === 'Button' && node.right <= 300 && node.top > 60 && node.bottom <= 330,
    );
    if (button) await tap(button);
    else await shell('uitest uiInput keyEvent Back');
  };

  /** Brings Pressay to the front and opens a bottom tab; detail pages are left with Back. */
  const openTab = async (name) => {
    await host.app.open();
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const nodes = await appNodes();
      // The tab's own (clickable) cell, not its caption: a tap on the caption near the bottom
      // edge of the cell is sometimes not delivered to the tab.
      const matches = nodes.filter((item) => item.text === name).toSorted((a, b) => b.y - a.y);
      const node = matches.find((item) => item.clickable) ?? matches[0];
      // L1 switches the interface to Traditional Chinese; its tab bar counts as well.
      const bar = new Set(
        nodes
          .filter((item) => TABS.includes(item.text) || TABS_TRADITIONAL.includes(item.text))
          .map((item) => item.text),
      );
      if (node && bar.size >= TABS.length) {
        await tap(node);
        await sleep(1500);
        return;
      }
      await pageBack();
      await sleep(1200);
      if (!(await host.app.foreground())) await host.app.open();
    }
    throw new Error(`Pressay: the ${name} tab did not appear`);
  };

  /** The system browser's search field: the second external application. */
  const browserInput = (nodes) =>
    nodes.find((node) => node.owner === browser.bundle && INPUT_TYPES.test(node.type));
  const bringBrowser = async (restart) => {
    if (restart) await shell(`aa force-stop ${browser.bundle}`);
    await shell(`aa start -b ${browser.bundle} -a ${browser.ability}`);
    let nodes = [];
    let input;
    // The start page may still be loading: wait for its field or its search placeholder.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      await sleep(1500);
      nodes = await dump();
      input = browserInput(nodes);
      if (
        input ||
        nodes.some((node) => node.owner === browser.bundle && /搜索|输入网址/u.test(node.text))
      )
        break;
    }
    if (!input) {
      // The start page shows its search box as a placeholder text that opens the search page.
      const box = nodes.find(
        (node) => node.owner === browser.bundle && /搜索|输入网址/u.test(node.text) && node.y < 600,
      );
      if (box) {
        await tap(box);
        await sleep(1500);
        nodes = await dump();
        input = browserInput(nodes);
      }
    }
    if (!input) throw new Error('Browser: no search field on its start page');
    await tap(input);
    await sleep(1500);
    // Tapping the start page's search box may open a separate search page with its own field.
    input = browserInput(await dump()) ?? input;
    return input;
  };

  const host = {
    options,
    platform: 'harmony',
    labels: LABELS,
    /** Version groups of the installed Pressay builds (packages/contracts client-policy). */
    clientKinds: ['pressay-harmony'],
    screenshotExtension: 'jpeg',
    /**
     * A command run records through the input method's own microphone for its whole length, and
     * the input method's sandbox cannot see the acceptance file in the app's private storage.
     * Dictation hands over to the main app's capture (which plays the file) after about 0.2 s.
     */
    limits: {
      command:
        '鸿蒙的指令录音全程由输入法自己的麦克风采集，文件语料到不了，按清单正文用真实麦克风执行',
      fields: '华为测试机上没有已确认的带密码框、电话框的应用',
      swipeAway: 'hdc 没有只移除最近任务而不强停应用的命令，划掉卡片须在最近任务界面手动完成',
      permission: '零售版鸿蒙没有授予或撤销应用权限、开关通知的命令行入口，须在系统设置里手动操作',
      inputMethod: '没有经核实的切换当前输入法的 hdc 命令，须在键盘的切换入口或系统设置里手动切换',
      ...(options.allowLock
        ? {}
        : {
            lock: '未确认华为测试机有无锁屏密码，远程熄屏后可能无人能解锁；确认无密码后用 options.allowLock 开启',
          }),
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
      /** The states the keyboard is in, as the labels the shared cases ask for, and its visible texts. */
      labels: async () => keyboardNames(await keyboard()),
      /** The glyph of the selected typing keyboard on the switch bar, or null on the voice face. */
      async selected() {
        const nodes = await keyboard();
        if (idle(nodes) || recording(nodes)) return null;
        const bar = nodes.find((node) => node.selected && node.type === 'Custom' && node.text);
        return bar?.text ?? null;
      },
      /**
       * Swipes horizontally across the keyboard: `left` moves the finger to the left. On the voice
       * face only a swipe that starts on the round talk button counts, so it starts there; on a
       * typing face it starts on the space bar.
       */
      async swipe(direction) {
        const nodes = await keyboard();
        // Touches that start on the talk button or the command key never switch keyboards; the
        // hint above the talk button lets touches through to the face, so start there.
        const anchor = idle(nodes)
          ? nodes.find(
              (node) =>
                node.type === 'Text' && START_TEXTS.some((variant) => named(node.text, variant)),
            )
          : nodes.find((node) => node.type === 'Text' && node.text === KEYBOARD.space);
        if (!anchor) return { ok: false, error: 'no talk hint or space bar to swipe from' };
        const distance = 240 * (direction === 'left' ? -1 : 1);
        await shell(
          `uitest uiInput swipe ${anchor.x} ${anchor.y} ${anchor.x + distance} ${anchor.y} 2000`,
        );
        await sleep(800);
        return { ok: true };
      },
      has: async (label) => {
        const nodes = await keyboard();
        // Undo and redo are unlabelled icons: present when their place in the column is taken.
        if (label === KEYBOARD.undo || label === KEYBOARD.redo)
          return Boolean(locate(nodes, label));
        return keyboardNames(nodes).some((item) => named(item, label));
      },
      async tap(label) {
        const node = locate(await keyboard(), label);
        if (!node) return { ok: false, error: `not found: ${label}` };
        await tap(node);
        return { ok: true };
      },
      /**
       * Press and hold with `uitest uiInput`: `longClick` for a hold released on the button, `drag`
       * (a long press, then a move) for a slide. The tool fixes the press time, so `seconds` is not
       * honoured. The rewrite blocks are the left and right halves of the keyboard; a translation
       * target is located by a first hold that is released on the cancel zone.
       */
      async hold(label, { slideTo, release = 'on' } = {}) {
        const nodes = await keyboard();
        const node = locate(nodes, label);
        if (!node) return { ok: false, error: `not found: ${label}`, during: [] };
        if (slideTo && release === 'outside') {
          return {
            ok: false,
            error: 'a uitest drag has one end point: it cannot slide to a block and then leave it',
            during: [],
          };
        }
        const box = frame(nodes);
        const width = box.right - box.left;
        const height = box.bottom - box.top;
        // Bottom middle: the cancel zone of both pickers, and off every hold button.
        const cancel = {
          x: Math.round(box.left + width / 2),
          y: Math.round(box.bottom - height * 0.08),
        };
        const upper = Math.round(box.top + height * 0.3);
        const during = new Set();
        const hold = async (command) => {
          const seen = await gesture(command);
          for (const name of keyboardNames(seen)) during.add(name);
          return seen;
        };
        let end = null;
        if (slideTo === KEYBOARD.rewriteAll)
          end = { x: Math.round(box.left + width * 0.22), y: upper };
        else if (slideTo === KEYBOARD.rewriteParagraph) {
          end = { x: Math.round(box.left + width * 0.78), y: upper };
        } else if (slideTo) {
          const seen = await hold(`drag ${node.x} ${node.y} ${cancel.x} ${cancel.y} 600`);
          end = seen.find((item) => item.type === 'Text' && named(item.text, slideTo));
          await sleep(1500);
          if (recording(await keyboard())) {
            // No picker opened, so the release counted as a tap and started a recording.
            const stop = locate(await keyboard(), LABELS.CANCEL);
            if (stop) await tap(stop);
            return { ok: false, error: `holding ${label} opened no picker`, during: [...during] };
          }
          if (!end) {
            return { ok: false, error: `not found while holding: ${slideTo}`, during: [...during] };
          }
        } else if (release === 'outside') {
          end = cancel;
        }
        await hold(
          end ? `drag ${node.x} ${node.y} ${end.x} ${end.y} 600` : `longClick ${node.x} ${node.y}`,
        );
        return { ok: true, during: [...during] };
      },
      /**
       * Taps key caps of the typing surface in order. Caps are found by the character they show;
       * 'space' and 'return' by their text, 'delete' and 'shift' (icons) beside the bottom letter row.
       */
      async keys(sequence) {
        let nodes = await keyboard();
        const find = (name) => {
          const caps = nodes.filter((node) => node.type === 'Text');
          if (name === 'space') return caps.find((node) => node.text === KEYBOARD.space);
          if (name === 'return')
            return caps.find((node) => KEYBOARD.returnKeys.includes(node.text));
          if (name === 'delete' || name === 'shift') {
            const z = caps.find((node) => node.text.toLowerCase() === 'z');
            const x = caps.find((node) => node.text.toLowerCase() === 'x');
            const m = caps.find((node) => node.text.toLowerCase() === 'm');
            if (!z || !x || !m) return undefined;
            // The field notes tapped backspace 1.2 key pitches right of the M key's centre.
            const offset = Math.round((x.x - z.x) * 1.2);
            return name === 'delete' ? { x: m.x + offset, y: m.y } : { x: z.x - offset, y: z.y };
          }
          return (
            caps.find((node) => node.text === name) ??
            // The English surface may show capitals (shift on at the start of a field).
            caps.find((node) => name.length === 1 && node.text.toLowerCase() === name)
          );
        };
        for (const name of sequence) {
          let node = find(name);
          if (!node) {
            // The layer may have changed (shift, 123, a candidate bar); read the keys again.
            await sleep(400);
            nodes = await keyboard();
            node = find(name);
          }
          if (!node) return { ok: false, error: `key not found: ${name}` };
          await tap(node);
          await sleep(250);
          if (name.length > 1 && !['space', 'delete'].includes(name)) nodes = await keyboard();
        }
        return { ok: true };
      },
      /**
       * Switches to the voice surface or to the first typing keyboard of the switcher bar. Typing
       * keyboards show a short name there; the voice entry is an icon, found as the bar item of
       * the same size that holds no text.
       */
      async surface(name) {
        const showing = (nodes) =>
          name === 'voice' ? idle(nodes) : nodes.some((node) => node.text === KEYBOARD.space);
        let nodes = await keyboard();
        if (showing(nodes)) return { ok: true };
        const box = frame(nodes);
        // UNVERIFIED: the switcher bar's place (top fifth of the keyboard) and its items' node types.
        const glyphs = nodes.filter(
          (node) =>
            node.type === 'Text' &&
            node.text &&
            characters(node.text).length <= 3 &&
            node.y < box.top + (box.bottom - box.top) * 0.2,
        );
        if (glyphs.length === 0) {
          return { ok: false, error: 'the keyboard switcher bar is not showing' };
        }
        let tab = glyphs[0];
        if (name === 'voice') {
          const inside = (outer, inner) =>
            inner.x >= outer.left &&
            inner.x <= outer.right &&
            inner.y >= outer.top &&
            inner.y <= outer.bottom;
          const item = nodes
            .filter((node) => node.type !== 'Text' && inside(node, glyphs[0]))
            .toSorted((a, b) => a.area - b.area)[0];
          tab =
            item &&
            nodes.find(
              (node) =>
                node.type === item.type &&
                Math.abs(node.top - item.top) <= 4 &&
                Math.abs(node.area - item.area) <= item.area * 0.05 &&
                !glyphs.some((glyph) => inside(node, glyph)),
            );
          if (!tab)
            return { ok: false, error: 'the voice entry of the switcher bar was not found' };
        }
        await tap(tab);
        await sleep(1000);
        nodes = await keyboard();
        return showing(nodes) ? { ok: true } : { ok: false, error: `${name} surface did not show` };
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
          // A case that failed half way can leave the keyboard on a typing surface.
          if (attempt === 2) await host.keyboard.surface('voice').catch(() => {});
        }
        throw new Error('the Pressay voice keyboard did not appear');
      },
      /** Types ASCII text at the caret. */
      async type(value) {
        await shell(`uitest uiInput text '${value.replace(/'/gu, '')}'`);
        await sleep(800);
      },
      /** 'return' | 'delete' | 'end' | 'home'; end and home act on the current line. */
      async key(name) {
        if (!['return', 'delete', 'end', 'home'].includes(name)) {
          throw new Error(`unknown key ${name}`);
        }
        // UNVERIFIED: numeric key codes with `uitest uiInput keyEvent` (only Back was used by hand).
        await keyEvent(KEYCODE[name]);
        await sleep(300);
      },
      /** 'all' | { paragraph: n } | { from, length }, in characters of the draft. */
      async select(what) {
        // UNVERIFIED: Ctrl+A and Shift+arrow selection from injected key events in Notes.
        if (what === 'all') {
          await keyEvent(KEYCODE.ctrl, KEYCODE.a);
          await sleep(400);
          return;
        }
        const text = await host.target.text();
        const total = characters(text).length;
        const { from, length } =
          what.paragraph === undefined ? what : paragraphRange(text, what.paragraph);
        if (from === 0 && length >= total) {
          await keyEvent(KEYCODE.ctrl, KEYCODE.a);
        } else {
          await moveCaret(text, from);
          // One Shift+Right per character, each its own uitest call, so long ranges are slow.
          await repeatKey(Math.min(length, total - from), KEYCODE.shift, KEYCODE.right);
        }
        await sleep(400);
      },
      /** 'end' | { paragraph: n, offset }. */
      async caret(position) {
        const text = await host.target.text();
        if (position === 'end') {
          await moveCaret(text, characters(text).length);
        } else {
          const range = paragraphRange(text, position.paragraph);
          await moveCaret(text, range.from + Math.min(position.offset ?? 0, range.length));
        }
        await sleep(300);
      },
      /** Pastes the device clipboard at the caret. */
      async paste() {
        // UNVERIFIED: Ctrl+V from injected key events in Notes.
        await keyEvent(KEYCODE.ctrl, KEYCODE.v);
        await sleep(600);
      },
      /** Brings the note back to the front, as it was left, with its keyboard up. */
      async focus() {
        await shell(`aa start -b ${NOTES} -a MainAbility`);
        await sleep(2000);
        const input = body(await dump());
        if (!input) throw new Error('Notes: the note editor is not showing');
        await tap(input);
        if (!(await keyboardUp())) throw new Error('the Pressay keyboard did not appear');
      },
    },

    other: {
      text: async () => browserInput(await dump())?.text ?? '',
      /** Restarts the browser with its search field empty and focused and the voice keyboard up. */
      async open() {
        const input = await bringBrowser(true);
        if (input.text) {
          await keyEvent(KEYCODE.ctrl, KEYCODE.a);
          await keyEvent(KEYCODE.delete);
        }
        if (!(await keyboardUp(LABELS.START))) {
          throw new Error('the Pressay voice keyboard did not appear');
        }
      },
      /** Brings the browser back to the front, as it was left, with the keyboard up. */
      async focus() {
        await bringBrowser(false);
        if (!(await keyboardUp())) throw new Error('the Pressay keyboard did not appear');
      },
    },

    app: {
      /** Brings Pressay to the front; a cold start when it is not running. */
      async open() {
        await shell(`aa start -b ${bundle} -a EntryAbility`);
        for (let attempt = 0; attempt < 8; attempt += 1) {
          await sleep(1200);
          if (await host.app.foreground()) return;
        }
        throw new Error('Pressay did not come to the front');
      },
      /** Force-stops the app, its input method included. */
      async kill() {
        await shell(`aa force-stop ${bundle}`);
        await sleep(800);
      },
      /** Pressay's own window is on screen (the layout dump lists the windows that are showing). */
      // UNVERIFIED: that a background application's window is absent from the layout dump.
      foreground: async () => (await appNodes()).length > 0,
      /** Labels and visible texts of the Pressay window in front. */
      labels: async () => {
        const nodes = await appNodes();
        // The translation targets page's remove buttons carry no label here; name them the way
        // the Android build labels them ("移除<language>") so the cases can read the list.
        const removable = removeButtons(nodes).map(({ name }) => `${REMOVE_PREFIX}${name}`);
        const add = dictionaryAddButton(nodes) ? [DICTIONARY_ADD] : [];
        const close = sheetCloseButton(nodes) ? [SHEET_CLOSE] : [];
        return [...names(nodes), ...removable, ...add, ...close];
      },
      has: async (text) => (await host.app.labels()).some((item) => named(item, text)),
      async tap(text) {
        const nodes = await appNodes();
        if (text.startsWith(REMOVE_PREFIX)) {
          const row = removeButtons(nodes).find(
            ({ name }) => name === text.slice(REMOVE_PREFIX.length),
          );
          if (row) {
            await tap(row.button);
            await sleep(600);
            return { ok: true };
          }
        }
        const add =
          (text === DICTIONARY_ADD && dictionaryAddButton(nodes)) ||
          (text === SHEET_CLOSE &&
            !nodes.some((node) => node.text === SHEET_CLOSE) &&
            sheetCloseButton(nodes));
        if (add) {
          await tap(add);
          await sleep(600);
          return { ok: true };
        }
        // A confirmation dialog repeats a name of the page under it, is listed after it and
        // carries a Cancel button: then its own (last) match is the one to tap.
        // With a sheet or an alert open, its own match is the one to tap: the same name on the
        // page under it is covered (a tap there dismisses the sheet).
        const all = nodes.filter((item) => item.text === text);
        const layered = all.filter((item) => item.dialog);
        const exact = layered.length > 0 ? layered : all;
        const dialog =
          exact.length > 1 &&
          nodes.slice(nodes.indexOf(exact[0]) + 1).some((item) => item.text === '取消');
        const node =
          (dialog ? exact.at(-1) : exact[0]) ??
          nodes.find((item) => named(item.text, text) || named(item.description, text));
        if (!node) return { ok: false, error: `not found: ${text}` };
        // A sheet that is still sliding in moves its rows between the dump and the tap: wait
        // until the node stays put.
        let settled = node;
        for (let attempt = 0; settled.text && attempt < 4; attempt += 1) {
          await sleep(400);
          // The same name can be listed twice (a dialog over its page): follow the nearest one.
          const again = (await appNodes())
            .filter(
              (item) =>
                item.text === settled.text &&
                item.type === settled.type &&
                item.dialog === settled.dialog,
            )
            .sort(
              (a, b) =>
                Math.abs(a.x - settled.x) +
                Math.abs(a.y - settled.y) -
                (Math.abs(b.x - settled.x) + Math.abs(b.y - settled.y)),
            )[0];
          if (!again || (again.x === settled.x && again.y === settled.y)) break;
          settled = again;
        }
        await tap(settled);
        await sleep(600);
        return { ok: true };
      },
      /**
       * Swipes the list row whose label contains `row` to the left and taps the action it reveals
       * (history: Copy / More; keyboards in edit mode: Remove).
       */
      async rowAction(row, action) {
        const rows = (await appNodes()).filter(
          (node) => node.clickable && node.text.includes(row) && node.type !== 'Text',
        );
        const target = rows.toSorted((a, b) => b.area - a.area)[0];
        if (!target) return { ok: false, error: `no row: ${row}` };
        // Start left of the row's drag handle (rightmost) so the swipe is not taken for a drag.
        const from = Math.round(target.left + (target.right - target.left) * 0.6);
        await shell(
          `uitest uiInput swipe ${from} ${target.y} ${target.left + 40} ${target.y} 1500`,
        );
        await sleep(900);
        const button = (await appNodes()).find(
          (node) =>
            node.clickable &&
            node.text === action &&
            node.y >= target.top &&
            node.y <= target.bottom,
        );
        if (!button) return { ok: false, error: `no ${action} on the row ${row}` };
        await tap(button);
        await sleep(800);
        return { ok: true };
      },
      /** The keyboards page's remove action of a row, revealed by a left swipe. */
      async tapInRow(row, action) {
        // In edit mode every row starts with an unlabelled round button (the remove icon);
        // outside edit mode the action is revealed by a left swipe.
        const nodes = await appNodes();
        const target = nodes
          .filter((node) => node.clickable && node.text.startsWith(row) && node.type !== 'Text')
          .toSorted((a, b) => b.area - a.area)[0];
        const icon =
          target &&
          nodes.find(
            (node) =>
              node.type === 'Button' &&
              !node.text &&
              node.left < target.left + 120 &&
              node.y > target.top &&
              node.y < target.bottom,
          );
        if (!icon) return host.app.rowAction(row, action);
        await tap(icon);
        await sleep(800);
        return { ok: true };
      },
      /**
       * Drags the row whose label starts with `name` by its handle (the rightmost image of the row)
       * onto the row whose label starts with `onto`.
       */
      async drag(name, onto) {
        const nodes = await appNodes();
        const row = (label) =>
          nodes
            .filter((node) => node.clickable && node.text.startsWith(label) && node.type !== 'Text')
            .toSorted((a, b) => b.area - a.area)[0];
        const from = row(name);
        const to = row(onto);
        if (!from || !to) return { ok: false, error: `no row: ${from ? onto : name}` };
        const handle = nodes
          .filter((node) => node.type === 'Image' && node.y > from.top && node.y < from.bottom)
          .toSorted((a, b) => b.x - a.x)[0];
        const x = handle?.x ?? from.right - 80;
        const y = to.y + (to.y < from.y ? -20 : 20);
        await shell(`uitest uiInput drag ${x} ${from.y} ${x} ${y} 600`);
        await sleep(1000);
        return { ok: true };
      },
      /** Types into the field with that label or placeholder, replacing what it holds. */
      async fill(name, value) {
        const nodes = await appNodes();
        const inputs = nodes.filter((node) => INPUT_TYPES.test(node.type));
        let input = inputs.find((node) =>
          [node.hint, node.description, node.text].some((item) => named(item, name)),
        );
        if (!input) {
          // A field named by a caption above it.
          const caption = nodes.find((node) => named(node.text, name));
          input =
            caption &&
            inputs
              .filter((node) => node.bottom >= caption.top)
              .toSorted((a, b) => Math.abs(a.y - caption.y) - Math.abs(b.y - caption.y))[0];
        }
        if (!input && name.includes('验证码')) {
          // The one-time code is a row of six cells under one node that carries only the
          // component's English description; typing starts in the first cell.
          const code = nodes.find((node) => /verification code/iu.test(node.description));
          input =
            code &&
            nodes
              .filter(
                (node) =>
                  node !== code &&
                  node.top === code.top &&
                  node.bottom === code.bottom &&
                  node.right - node.left < (code.right - code.left) / 3,
              )
              .toSorted((a, b) => a.left - b.left)[0];
        }
        if (!input) return { ok: false, error: `field not found: ${name}` };
        await tap(input);
        await sleep(800);
        if (input.text) {
          await keyEvent(KEYCODE.ctrl, KEYCODE.a);
          await keyEvent(KEYCODE.delete);
        }
        const quoted = `'${value.replace(/'/gu, '')}'`;
        // UNVERIFIED: `uiInput inputText` (text at a point) for text that is not ASCII.
        await shell(
          /^[\x20-\x7e]*$/u.test(value)
            ? `uitest uiInput text ${quoted}`
            : `uitest uiInput inputText ${input.x} ${input.y} ${quoted}`,
        );
        await sleep(800);
        return { ok: true };
      },
      async back() {
        if (await host.app.foreground()) await pageBack();
        else await shell('uitest uiInput keyEvent Back');
        await sleep(800);
      },
      /** Opens a bottom tab by its visible name. */
      tab: (name) => openTab(name),
      /** Texts of the newest history entries, newest first (time prefix removed). */
      async history(limit = 3) {
        await shell(`aa start -b ${bundle} -a EntryAbility`);
        await sleep(2500);
        for (let attempt = 0; attempt < 5; attempt += 1) {
          const nodes = (await dump()).filter((node) => node.owner === bundle);
          if (nodes.length === 0) {
            await shell(`aa start -b ${bundle} -a EntryAbility`);
            await sleep(2500);
            continue;
          }
          const tab = nodes.find(
            (node) =>
              node.type === 'Custom' &&
              (node.text === TABS[1] || node.text === TABS_TRADITIONAL[1]),
          );
          if (!tab) {
            // A detail or settings page hides the tab bar: its back chevron (top left, no text)
            // steps towards the tabs; the system Back key would leave the app from a pushed page.
            const chevron = nodes.find(
              (node) => node.type === 'Button' && !node.text && node.top < 300 && node.left < 200,
            );
            await (chevron ? tap(chevron) : shell('uitest uiInput keyEvent Back'));
            await sleep(1200);
            continue;
          }
          await tap(tab);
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
        const page = async () =>
          (await appNodes())
            .filter((node) => node.type === 'Button' && /^\d{1,2}:\d{2}, /u.test(node.text))
            .sort((a, b) => a.top - b.top)
            .map((node) => {
              const [, time, text] = /^(\d{1,2}:\d{2}), ([\s\S]*)$/u.exec(node.text);
              return { time, text };
            });
        await scrollToTop();
        const rows = [];
        for (let turn = 0; turn < 20 && rows.length < limit; turn += 1) {
          const current = await page();
          if (current.length === 0 || (turn > 0 && appendPage(rows, current) === 0)) break;
          if (turn === 0) rows.push(...current);
          await scrollBy(0.7, 0.3);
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
          const nodes = await appNodes();
          const bar = nodes.find((node) => node.text === '首页');
          // A word row is a button labelled with the word, like a history row.
          const rows = nodes.filter(
            (node) =>
              node.type === 'Button' &&
              node.text &&
              !DICTIONARY_CONTROLS.has(node.text) &&
              (!bar || node.bottom < bar.top),
          );
          const fresh = rows.map((node) => node.text).filter((word) => !words.includes(word));
          if (fresh.length === 0) break;
          words.push(...fresh);
          await scrollBy(0.7, 0.3);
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
        const text = (await appNodes())
          .filter((node) => node.type === 'Text' && node.text)
          .map((node) => node.text)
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
          used: quota ? number(quota[1]) : null,
          limit: quota ? number(quota[2]) : null,
        };
      },
    },

    device: {
      /**
       * The address the browser shows after Pressay opened a page (its address bar), or null when
       * the browser is not in front. `aa dump -l` lists no want URIs on this build.
       */
      async openedUrl() {
        await sleep(2000);
        const nodes = await dump();
        const bar = nodes.find(
          (node) =>
            node.owner === browser.bundle &&
            /^(https?:\/\/)?[\w.-]+\.[a-z]{2,}(\/\S*)?$/iu.test(node.text),
        );
        if (!bar) return null;
        // The bar shows the host only and the edit view does not expose the address either; its
        // "copy" action puts the whole address on the clipboard, read back as usual.
        await tap(bar);
        await sleep(1200);
        const copy = (await dump()).find(
          (node) => node.owner === browser.bundle && node.text === '复制',
        );
        if (!copy) {
          await shell('uitest uiInput keyEvent Back');
          return bar.text;
        }
        await tap(copy);
        await sleep(800);
        // Paste into the edit view's own field (not device.clipboard(), which restarts the browser
        // and waits for the voice keyboard, which an update prompt may cover), then clear it.
        const field = browserInput(await dump());
        if (field) await tap(field);
        await keyEvent(KEYCODE.ctrl, KEYCODE.a);
        await keyEvent(KEYCODE.ctrl, KEYCODE.v);
        await sleep(800);
        const address = browserInput(await dump())?.text ?? '';
        await keyEvent(KEYCODE.ctrl, KEYCODE.a);
        await keyEvent(KEYCODE.delete);
        await shell('uitest uiInput keyEvent Back');
        await sleep(500);
        await shell('uitest uiInput keyEvent Back');
        await sleep(500);
        return address.trim() || bar.text;
      },
      async home() {
        // UNVERIFIED: the Home key name (Back is the one used by hand).
        await shell('uitest uiInput keyEvent Home');
        await sleep(800);
      },
      /**
       * 'offline' removes the `hdc rport` mappings of the backend ports, the debug build's only
       * path to the development backend; 'online' restores exactly the mappings that were removed.
       * Other mappings (Metro) and the phone's own network stay.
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
            return { ok: false, error: `no hdc rport mapping for port ${backendPorts.join(', ')}` };
          }
          // Remembered on disk too, so a run that dies offline can still be restored.
          writeFileSync(mappingsFile, JSON.stringify(remembered));
          for (const mapping of cut) run(['fport', 'rm', mapping.device, mapping.host]);
          return { ok: true, mappings: remembered };
        }
        if (mode !== 'online') throw new Error(`unknown network mode ${mode}`);
        const saved = existsSync(mappingsFile)
          ? JSON.parse(readFileSync(mappingsFile, 'utf8'))
          : [];
        const present = readMappings();
        for (const mapping of saved) {
          if (!present.some((item) => item.device === mapping.device)) {
            run(['rport', mapping.device, mapping.host]);
          }
        }
        rmSync(mappingsFile, { force: true });
        return { ok: true, mappings: saved };
      },
      ...(options.allowLock
        ? {
            // UNVERIFIED: `power-shell suspend` / `wakeup` on a retail build.
            async lock() {
              await shell('power-shell suspend');
              await sleep(1000);
            },
          }
        : {}),
      /** Wakes the screen and swipes the lock screen up; a lock screen with a credential stays. */
      async unlock() {
        // UNVERIFIED: `power-shell wakeup` on a retail build, and the swipe's coordinates on other screens.
        await shell('power-shell wakeup');
        await sleep(800);
        await shell('uitest uiInput swipe 540 2000 540 600 2000');
        await sleep(800);
      },
      /**
       * Installs a package. `replace` (the default) installs over the installed Pressay and keeps
       * its data; `replace: false` uninstalls Pressay first, so the install is a first install.
       */
      async install(file, { replace = true } = {}) {
        if (!replace) {
          // UNVERIFIED: `hdc uninstall <bundle>`.
          spawnSync(hdc, ['-t', device, 'uninstall', bundle], { encoding: 'utf8' });
        }
        const result = spawnSync(hdc, ['-t', device, 'install', ...(replace ? ['-r'] : []), file], {
          encoding: 'utf8',
          maxBuffer: 1 << 28,
        });
        const output = `${result.stdout}${result.stderr}`.trim();
        return result.status === 0 && /successfully/iu.test(output) && !/\[Fail\]/u.test(output)
          ? { ok: true }
          : { ok: false, error: output.slice(-400) };
      },
      /** { name, build } of the installed Pressay, or null when it is not installed. */
      async version() {
        // UNVERIFIED: `bm dump -n` printing versionName / versionCode as JSON fields on this phone.
        let info;
        try {
          info = run(['shell', `bm dump -n ${bundle}`]);
        } catch {
          return null;
        }
        const name = /"versionName":\s*"([^"]+)"/u.exec(info)?.[1];
        const build = /"versionCode":\s*(\d+)/u.exec(info)?.[1];
        return name ? { name, build: Number(build) } : null;
      },
      /**
       * The device clipboard text. hdc cannot read the pasteboard, so it is pasted into the
       * browser's search field and read back: the browser comes to the front (call
       * `target.focus()` afterwards) and a single-line field flattens line breaks.
       */
      async clipboard() {
        await host.other.open();
        await keyEvent(KEYCODE.ctrl, KEYCODE.v);
        await sleep(800);
        return host.other.text();
      },
    },
  };
  return host;
}
