/**
 * Mobile keyboard acceptance cases about voice tasks: dictation, translation, commands, the typing
 * surface, undo, learning, usage, language, and interruptions. They are written against the host
 * contract in `host-contract.md` and shared by the iPhone, Android and HarmonyOS runners.
 *
 * A capability a platform lacks is read from `host.limits`; the criteria that depend on it are
 * marked as not judged with the host's reason. Content quality is never judged: target-language
 * checks look at the script of the text only (Han, Kana, Latin share).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { brief } from '../report.mjs';
import { sleep } from './util.mjs';

/**
 * Visible strings of the app the cases need, Simplified Chinese unless noted. Labels of the voice
 * surface's start, stop, cancel and command buttons come from `host.labels` instead.
 */
const TEXT = {
  // apps/mobile/src/app/App.tsx (bottom tabs)
  TAB_HOME: '首页',
  TAB_ACCOUNT: '账户',
  // apps/mobile/src/app/screens/AccountScreen.tsx, SettingsScreen.tsx
  SETTINGS: '设置',
  INTERFACE_LANGUAGE: '界面语言',
  // apps/mobile/src/ui/language-names.localized.ts (INTERFACE_LANGUAGE_NAMES) and
  // curated-localizations.json (mobile.language.follow_system)
  SIMPLIFIED: '简体中文',
  TRADITIONAL: '繁體中文',
  FOLLOW_SYSTEM: '跟随系统',
  // apps/mobile/src/ui/curated-localizations.json (mobile.translation.*)
  TRANSLATION_TARGETS: '翻译目标语言',
  ADD_LANGUAGE: '添加语言',
  REMOVE_PREFIX: '移除',
  // apps/mobile/src/ui/TranslationLanguagesEditor.tsx
  SEARCH_LANGUAGE: '搜索语言',
  // apps/mobile/src/ui/curated-localizations.json (mobile.history.*)
  DETAILS: '详情',
  COPY_RESULT: '复制结果',
  // apps/mobile/src/app/screens/KeyboardReturnScreen.tsx
  RETURN_MANUALLY: '滑回原 App 继续',
  // apps/mobile/src/keyboard/strings.localized.ts (ZH_CN)
  UNDO: '撤销',
  REDO: '重做',
  KEY_DELETE: '删除',
  KEY_RETURN: '换行',
  KEY_SPACE: '空格',
  SECURE_LOCAL_ONLY: '安全输入 · 仅本地打字',
  SWIPE_TO_REWRITE: '上滑选择改写范围',
  REWRITE_ALL: '所有文本',
  REWRITE_PARAGRAPH: '这一段',
  RELEASE_TO_REWRITE_ALL: '松开以改写所有文本',
  RELEASE_TO_REWRITE_PARAGRAPH: '松开以改写这一段',
  RELEASE_TO_CANCEL: '松开取消',
  // apps/mobile/src/domain/keyboard-catalog.ts (glyphs on the keyboard switcher)
  SWITCH_PINYIN: '拼',
  SWITCH_ENGLISH: 'EN',
  // Native keyboard status lines, the same wording on the three platforms:
  // apps/mobile/android/app/src/main/res/values-zh-rCN/strings.xml,
  // apps/mobile/ios/PressayKeyboard/zh-Hans.lproj/Localizable.strings,
  // apps/mobile/harmony/entry/src/main/ets/ime/ImeController.ts
  REFINING: '正在整理',
  ENDING_SOON: '将在一分钟内自动结束',
  ADD_TRANSLATION_HINT: '先在 Pressay 里添加翻译语言',
  TRANSLATING_TO: '译为',
  REWRITE_RANGE_EMPTY: '这里没有可改写的文字',
  DELIVERY_COPIED: '未写入，已复制',
  MICROPHONE_PERMISSION: '麦克风权限',
  OPEN_APP: '打开 Pressay',
};
/** "Ending in N seconds" status line (status_auto_ending / voice_ending_seconds). */
const ENDING_IN = /将在\s*(\d+)\s*秒后自动结束/u;
/**
 * Network notices: Android and iOS "网络不可用，请检查连接" (error_network_unavailable,
 * curated-localizations.json), HarmonyOS "无法连接 Pressay（…）" (ImeVoiceSession.ts).
 */
const NETWORK_NOTICE = /网络不可用|无法连接|连接中断/u;
/** Any failure wording of the keyboard's status lines and notices (same three sources). */
const FAILURE_NOTICE = /失败|不可用|中断|未收到结果|请重试|出了点问题|无法/u;

/**
 * The voice surface in Traditional Chinese: values-zh-rTW/strings.xml,
 * zh-Hant.lproj/Localizable.strings (capsule_idle, capsule_locked); app strings from
 * apps/mobile/src/ui/generated-localizations.json (zhHant).
 */
const TRADITIONAL = {
  START: '點擊開始說話',
  STOP: '再次點擊以完成',
  TAB_HOME: '首頁',
  TAB_ACCOUNT: '帳戶',
  SETTINGS: '設定',
  INTERFACE_LANGUAGE: '介面語言',
  FOLLOW_SYSTEM: '跟隨系統',
};

/**
 * Translation targets: the name on the settings page (packages/contracts language catalog,
 * zh-CN), an ASCII query for the search field, and the block label on the keyboard
 * (apps/mobile/src/keyboard/translation-language-names.localized.ts, native names).
 */
const ENGLISH = {
  setting: '英语（美国）',
  query: 'English (United States)',
  block: 'English (United States)',
};
const JAPANESE = { setting: '日语', query: 'Japanese', block: '日本語' };

const REAL_MICROPHONE = '文件语料下采音由文件替换，麦克风指示与释放由真实麦克风冒烟判定';
const CHAT_HOST =
  '目标应用没有发送动作；聊天宿主（微信）需要已登录的测试号，发送边界由聊天样本判定';

const JIA = '今天下午在二号会议室开项目周会';
const YI = '请大家提前准备好本周的进度和风险';
const BING = '周末我们一起去公园散步';

const HAN = /\p{Script=Han}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const latinShare = (text) => {
  const letters = [...text].filter((char) => /\p{L}/u.test(char));
  return letters.length === 0
    ? 0
    : letters.filter((char) => /[A-Za-z]/u.test(char)).length / letters.length;
};
const isChinese = (text) => HAN.test(text) && !KANA.test(text) && latinShare(text) < 0.5;
const isEnglish = (text) => text.trim().length > 0 && !HAN.test(text) && latinShare(text) > 0.9;
const isJapanese = (text) => KANA.test(text);
const occurrences = (text, part) => (part ? text.split(part).length - 1 : 0);
const compact = (text) => text.replace(/[\p{P}\p{S}\s]/gu, '');
/** True when the two texts share a run of `length` characters, punctuation and spaces ignored. */
const sharesRun = (left, right, length = 4) => {
  const a = compact(left);
  const b = compact(right);
  for (let index = 0; index + length <= a.length; index += 1) {
    if (b.includes(a.slice(index, index + length))) return true;
  }
  return false;
};

/** What changed between two readings of a draft: the common prefix and suffix are left out. */
function difference(before, after) {
  let prefix = 0;
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < before.length - prefix &&
    suffix < after.length - prefix &&
    before[before.length - 1 - suffix] === after[after.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return {
    at: prefix,
    removed: before.slice(prefix, before.length - suffix),
    added: after.slice(prefix, after.length - suffix),
  };
}

/** Number of entries at the head of `after` that were not in `before` (both newest first). */
function newEntries(before, after) {
  for (let count = 0; count <= after.length; count += 1) {
    const rest = after.slice(count);
    if (rest.every((text, index) => text === before[index])) return count;
  }
  return after.length;
}

/** The reason a capability is missing on this platform, or null. Accepts qualified names. */
function lack(host, ...names) {
  for (const name of names) {
    const reason = host.limits?.[name] ?? host.limits?.[name.split('.').pop()];
    if (reason) return reason;
  }
  return null;
}

/** Marks `names` as not judged when one of the capabilities is missing; true when it did. */
function unavailable(t, names, ...capabilities) {
  const reason = lack(t.host, ...capabilities);
  if (!reason) return false;
  for (const name of names) t.skip(name, reason);
  return true;
}

function must(result, what) {
  if (!result?.ok) throw new Error(`${what}: ${result?.error ?? 'not found'}`);
  return result;
}

const anyLabel = (labels, part) => labels.some((label) => label.includes(part));

/** Polls `probe` until it returns a truthy value or the time runs out; returns the last value. */
async function until(probe, seconds, interval = 400) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await probe();
    if (value || Date.now() >= deadline) return value;
    await sleep(interval);
  }
}

/** True when `read()` keeps returning `text` for the whole period. */
async function stays(read, text, seconds) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if ((await read()) !== text) return false;
    await sleep(500);
  }
  return true;
}

/**
 * One voice task with the variations the context's `voice` does not cover: a custom start
 * gesture, labels in another interface language, another application's draft, an action while
 * the speech plays, and a custom stop.
 *
 *   start      () => { ok, error?, during? }   default: tap the start (or command) button
 *   labels     overrides for host.labels
 *   read       () => text of the draft that should receive the result
 *   before     the draft's text before the task when `read` cannot be used yet
 *   midway     { after: seconds, run }          runs while the speech plays
 *   spoken     () => …                          runs after the speech, before stopping
 *   stop       () => …                          replaces the tap on the stop button
 *   end        'stop' | 'cancel' | 'none'
 */
async function speak(t, options = {}) {
  const { host } = t;
  const labels = { ...host.labels, ...options.labels };
  const read = options.read ?? (() => host.target.text());
  const { tail = 1.2, end = 'stop', wait = 30 } = options;
  const audio =
    options.file ??
    (options.silence ? host.speech.silence(options.silence) : host.speech.render(options.say));
  host.speech.load(audio.file);
  const before = options.before ?? (await read());
  const pressedAt = Date.now();
  const started = await (options.start
    ? options.start()
    : host.keyboard.tap(options.mode === 'command' ? labels.COMMAND : labels.START));
  if (!started?.ok) throw new Error(`cannot start the voice task: ${started?.error}`);
  const startedAt = Date.now();
  let midway;
  if (options.midway) {
    await sleep(options.midway.after * 1000);
    midway = await options.midway.run();
  }
  const remaining = (audio.seconds + tail) * 1000 - (Date.now() - startedAt);
  if (remaining > 0) await sleep(remaining);
  const recording = await host.keyboard.has(labels.STOP);
  const spoken = options.spoken ? await options.spoken() : undefined;
  const during = await read();
  let changedMs = null;
  let unchangedMs = 0;
  let after = during;
  let stoppedAt = null;
  if (recording && end !== 'none') {
    if (options.stop) await options.stop();
    else await host.keyboard.tap(end === 'cancel' ? labels.CANCEL : labels.STOP);
    stoppedAt = Date.now();
    while (Date.now() - stoppedAt < wait * 1000) {
      const readAt = Date.now() - stoppedAt;
      after = await read();
      if (after !== during) {
        changedMs = Date.now() - stoppedAt;
        break;
      }
      unchangedMs = readAt;
      await sleep(200);
    }
  }
  return {
    before,
    during,
    after,
    recording,
    changedMs,
    unchangedMs,
    started,
    midway,
    spoken,
    pressedAt,
    startedAt,
    stoppedAt,
    change: difference(before, after),
  };
}

/** Start gesture: hold a button, slide to a block, release on it (or outside every block). */
const holdTo =
  (host, button, slideTo, release = 'on') =>
  () =>
    host.keyboard.hold(button, { seconds: 1, slideTo, release });

/** Dictates the lines into a new draft, one paragraph each; returns the draft as read back. */
async function dictateDraft(t, lines, trailingReturns = 0) {
  const { host } = t;
  await host.target.open();
  for (const [index, line] of lines.entries()) {
    if (index > 0) await host.target.key('return');
    const run = await t.voice({ say: line });
    if (run.changedMs === null) throw new Error(`the draft line was not written: ${line}`);
  }
  for (let count = 0; count < trailingReturns; count += 1) await host.target.key('return');
  await sleep(500);
  return host.target.text();
}

/** History read from the Pressay app; the caller returns to its draft with `focus()`. */
const history = (host, limit = 3) => host.app.history(limit);

/** Walks back to the Pressay app's tab pages. */
async function tabPages(host, homeTab = TEXT.TAB_HOME) {
  await host.app.open();
  for (let step = 0; step < 4; step += 1) {
    if (await host.app.has(homeTab)) return;
    await host.app.back();
    await sleep(500);
  }
}

async function openTargetsPage(host) {
  await tabPages(host);
  await host.app.tab(TEXT.TAB_ACCOUNT);
  must(await host.app.tap(TEXT.SETTINGS), 'settings row');
  must(await host.app.tap(TEXT.TRANSLATION_TARGETS), 'translation targets row');
  await sleep(800);
}

/** Names on the translation targets page, in order (each row has a "remove <name>" button). */
async function readTargets(host) {
  const names = (await host.app.labels())
    .filter((label) => label.startsWith(TEXT.REMOVE_PREFIX))
    .map((label) => label.slice(TEXT.REMOVE_PREFIX.length));
  return [...new Set(names)];
}

/**
 * Makes the account's translation targets exactly `wanted`, in order, through the settings page.
 * Returns the previous targets in the same shape so the caller can restore them.
 */
async function setTargets(host, wanted) {
  await openTargetsPage(host);
  const previous = await readTargets(host);
  if (previous.join('|') !== wanted.map((language) => language.setting).join('|')) {
    for (const name of previous) {
      must(await host.app.tap(`${TEXT.REMOVE_PREFIX}${name}`), `remove ${name}`);
      await sleep(400);
    }
    for (const language of wanted) {
      must(await host.app.tap(TEXT.ADD_LANGUAGE), 'add language');
      // UNVERIFIED: `host.app.fill` accepts a non-ASCII query; only restoring a target other than
      // English and Japanese depends on it.
      await host.app.fill(TEXT.SEARCH_LANGUAGE, language.query);
      await sleep(600);
      must(await host.app.tap(language.setting), `pick ${language.setting}`);
      await sleep(600);
    }
    const now = await readTargets(host);
    if (now.join('|') !== wanted.map((language) => language.setting).join('|')) {
      throw new Error(`translation targets are ${now.join('、') || '空'}`);
    }
  }
  await host.app.back();
  await host.app.back();
  return previous.map(
    (name) =>
      [ENGLISH, JAPANESE].find((language) => language.setting === name) ?? {
        setting: name,
        query: name,
      },
  );
}

/** Runs `body` with the given translation targets and puts the previous ones back. */
async function withTargets(t, wanted, body) {
  const { host } = t;
  const previous = await setTargets(host, wanted);
  try {
    return await body();
  } finally {
    await setTargets(host, previous).catch((error) =>
      t.note('翻译目标未还原', `${error.message}；原值：${previous.map((l) => l.setting)}`),
    );
  }
}

const SETTINGS_CAPABILITIES = ['app.tab', 'app.tap', 'app.fill', 'app.labels', 'app.back'];

/** Opens the newest command entry's details and copies its result; returns the visible labels. */
async function copyNewestCommandResult(host) {
  // UNVERIFIED: `host.app.tap` with several matches taps the first one on screen, which is the
  // newest entry's details button.
  must(await host.app.tap(TEXT.DETAILS), 'command details');
  await sleep(800);
  const labels = await host.app.labels();
  must(await host.app.tap(TEXT.COPY_RESULT), 'copy result');
  await sleep(500);
  await host.app.back();
  return labels;
}

// --- 9-minute corpus --------------------------------------------------------------------------

const SAMPLE_RATE = 16_000;
const MARKERS = {
  opening: { say: '开头标记，蓝色大象在河边喝水。', word: '大象' },
  middle: { say: '中段标记，绿色火车穿过山洞。', word: '火车' },
  closing: { say: '收尾标记，红色灯塔照亮海面。', word: '灯塔' },
};

/** PCM samples of a 16 kHz mono 16-bit WAV file, whatever other chunks it carries. */
function pcmOf(file) {
  const bytes = readFileSync(file);
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WAVE') {
    throw new Error(`not a WAV file: ${file}`);
  }
  let format = null;
  for (let offset = 12; offset + 8 <= bytes.length; ) {
    const id = bytes.toString('latin1', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      format = {
        encoding: bytes.readUInt16LE(body),
        channels: bytes.readUInt16LE(body + 2),
        rate: bytes.readUInt32LE(body + 4),
        bits: bytes.readUInt16LE(body + 14),
      };
    }
    if (id === 'data') {
      if (
        !format ||
        format.encoding !== 1 ||
        format.channels !== 1 ||
        format.rate !== SAMPLE_RATE ||
        format.bits !== 16
      ) {
        throw new Error(`not 16 kHz mono 16-bit PCM: ${file}`);
      }
      return bytes.subarray(body, Math.min(bytes.length, body + size));
    }
    offset = body + size + (size % 2);
  }
  throw new Error(`no data chunk: ${file}`);
}

function wavOf(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** Joins rendered pieces and pauses into one microphone file next to the rendered ones. */
function joinSpeech(host, pieces) {
  const rendered = pieces.map((piece) =>
    typeof piece === 'number' ? host.speech.silence(piece) : host.speech.render(piece),
  );
  const pcm = Buffer.concat(rendered.map((piece) => pcmOf(piece.file)));
  const name = createHash('sha256').update(pcm).digest('hex').slice(0, 16);
  const file = path.join(path.dirname(rendered[0].file), `joined-${name}.wav`);
  if (!existsSync(file)) writeFileSync(file, wavOf(pcm));
  return { file, seconds: pcm.length / (SAMPLE_RATE * 2) };
}

/**
 * Numbered sentences read without a break for a little over 9 minutes, with one marker sentence
 * at the opening, one in the middle and one that ends well before the automatic stop.
 */
function longCorpus(host) {
  const pause = 0.4;
  const pieces = [MARKERS.opening.say, pause];
  let seconds = host.speech.render(MARKERS.opening.say).seconds + pause;
  const placed = { opening: 0, middle: null, closing: null };
  for (let number = 1; seconds < 9 * 60 + 12; number += 1) {
    let sentence = `第${number}句，这是长口述语料的第${number}条记录。`;
    if (placed.middle === null && seconds >= 4.5 * 60) {
      sentence = MARKERS.middle.say;
      placed.middle = seconds;
    } else if (placed.closing === null && seconds >= 8 * 60 + 10) {
      sentence = MARKERS.closing.say;
      placed.closing = seconds;
    }
    pieces.push(sentence, pause);
    seconds += host.speech.render(sentence).seconds + pause;
  }
  return { ...joinSpeech(host, pieces), placed };
}

/**
 * Judges when something first showed on the keyboard against the moment the contract names.
 * The event lies between the last sample without it and the first sample with it.
 */
function judgeMoment(t, name, samples, seen, expectedMs, toleranceMs) {
  const first = samples.findIndex(seen);
  if (first < 0) {
    t.fail(name, '整段录音中未出现');
    return;
  }
  const lastWithout = first > 0 ? samples[first - 1].at : 0;
  const firstWith = samples[first].at;
  const window = `出现在开录后 ${(lastWithout / 1000).toFixed(1)}～${(firstWith / 1000).toFixed(1)} 秒之间`;
  if (lastWithout >= expectedMs - toleranceMs && firstWith <= expectedMs + toleranceMs) {
    t.pass(name, window);
  } else if (firstWith < expectedMs - toleranceMs || lastWithout > expectedMs + toleranceMs) {
    t.fail(name, window);
  } else {
    t.skip(name, `${window}，读取间隔跨过判定界线`);
  }
}

/**
 * One full-length task: starts with `start`, never stops by hand, samples the keyboard's labels
 * with timestamps, and judges the warning, the countdown, the automatic stop and the single write.
 * Returns the written text, or null when nothing was written.
 */
async function fullLengthTask(t, { start, labels: overrides }) {
  const { host } = t;
  const labels = { ...host.labels, ...overrides };
  const corpus = longCorpus(host);
  t.note('语料', { seconds: Math.round(corpus.seconds), markers: corpus.placed });
  host.speech.load(corpus.file);
  const before = await host.target.text();
  const pressedAt = Date.now();
  must(await start(), 'start gesture');
  // The hard stop runs from the confirming touch, which happened while the start call was running.
  const origin = Date.now();
  const tolerance = 2500 + (origin - pressedAt);
  const samples = [];
  const sample = async () => {
    const from = Date.now();
    const seen = await host.keyboard.labels();
    const countdown = seen.map((label) => ENDING_IN.exec(label)).find(Boolean);
    const warning = anyLabel(seen, TEXT.ENDING_SOON);
    samples.push({
      at: Math.round((from + Date.now()) / 2 - origin),
      // From 08:00 the warning and then the countdown take the place of the stop hint on the
      // talk button's status line; the recording goes on under them.
      recording: anyLabel(seen, labels.STOP) || warning || Boolean(countdown),
      warning,
      countdown: countdown ? Number(countdown[1]) : null,
      refining: anyLabel(seen, TEXT.REFINING),
      idle: anyLabel(seen, labels.START),
      failures: seen.filter((label) => FAILURE_NOTICE.test(label)),
    });
    return samples.at(-1);
  };
  const first = await until(async () => ((await sample()).recording ? true : null), 15);
  t.check('录音已开始', Boolean(first));
  if (!first) {
    t.evidence('timeline.json', samples);
    return null;
  }
  // Sparse samples through the first minutes, then as fast as the host reads from 07:50 on.
  for (;;) {
    const latest = await sample();
    if (!latest.recording && latest.at > 30_000) break;
    if (latest.at > 9 * 60_000 + 45_000) break;
    if (latest.at < 7 * 60_000 + 40_000) await sleep(10_000);
  }
  for (let extra = 0; extra < 4; extra += 1) await sample();
  t.evidence('timeline.json', samples);
  await t.shot('after-automatic-stop');

  const recordingSamples = samples.filter((entry) => entry.recording);
  const lastRecording = recordingSamples.at(-1)?.at ?? 0;
  judgeMoment(t, '08:00 出现剩余时间预警', samples, (entry) => entry.warning, 480_000, tolerance);
  t.check(
    '08:50 前不逐秒倒数（移动端两档提示）',
    !samples.some((entry) => entry.countdown !== null && entry.at < 530_000 - tolerance),
  );
  judgeMoment(
    t,
    '08:50 移动端开始逐秒倒数',
    samples,
    (entry) => entry.countdown !== null,
    530_000,
    tolerance,
  );
  const counted = samples.filter((entry) => entry.countdown !== null);
  const values = counted.map((entry) => entry.countdown);
  const detail = counted.map((entry) => `${(entry.at / 1000).toFixed(1)}s→${entry.countdown}`);
  if (new Set(values).size < 3) {
    t.skip('倒计时逐秒递减', `只读到 ${values.length} 个倒计时读数：${detail.join('，')}`);
  } else {
    t.check(
      '倒计时逐秒递减',
      values.every((value, index) => index === 0 || value <= values[index - 1]) &&
        counted.every(
          (entry) => Math.abs(entry.countdown - (540 - entry.at / 1000)) <= 1 + tolerance / 1000,
        ),
      detail.join('，'),
    );
  }
  const stopped = (entry) => !entry.recording && entry.at > lastRecording;
  judgeMoment(t, '09:00 自动停止录音', samples, stopped, 540_000, tolerance);
  const afterStop = samples.filter(stopped);
  const failures = [...new Set(afterStop.flatMap((entry) => entry.failures))];
  t.check('无错误提示', failures.length === 0, failures.join('；'));

  // Refining a 9-minute recording can take a while; the write itself is judged, not its speed.
  const written = await until(
    async () => ((await host.target.text()) !== before ? true : null),
    240,
    1000,
  );
  const after = await host.target.text();
  t.check(
    '自动停止后进入整理',
    afterStop.some((entry) => entry.refining) || Boolean(written),
    afterStop.some((entry) => entry.refining) ? '读到「正在整理」' : '未读到整理提示，以写入为证',
  );
  const change = difference(before, after);
  t.check(
    '整理完成后结果在目标草稿中写入一次',
    Boolean(written) && change.added.length > 0 && (await stays(host.target.text, after, 15)),
    brief(change.added),
  );
  t.check('键盘回到待命', await host.keyboard.has(labels.START));
  return written ? change.added : null;
}

export const CASES = [
  {
    id: 'D1',
    title: 'Standby and in-place recording',
    platforms: ['ios'],
    async run(t) {
      const { host } = t;
      await host.app.open();
      await sleep(1500);
      await host.target.open();
      await sleep(3000);
      await t.shot('standby');
      t.skip('空闲时不占用麦克风', REAL_MICROPHONE);
      t.skip(
        '空闲时宿主界面无额外可见窗口、画中画或实时活动',
        '契约没有读取系统悬浮层、画中画与实时活动的方法；待命截图 standby 留证，由人看一眼',
      );
      t.note('复用', 'D8 的无声任务判据取同轮 D8 的 iOS 结果');
      const canSeeFront = !lack(host, 'app.foreground');
      const run = await speak(t, {
        say: JIA,
        spoken: () => (canSeeFront ? host.app.foreground() : null),
      });
      await t.shot('delivered');
      t.check('从外部应用启动口述后原地录音', run.recording);
      t.check('写入', run.changedMs !== null && run.change.added.length > 0, brief(run.after));
      if (canSeeFront) {
        t.check(
          '不跳回主 App',
          run.spoken === false && !(await host.app.foreground()),
          '录音中与写入后读取前台应用',
        );
      } else {
        t.skip('不跳回主 App', lack(host, 'app.foreground'));
      }
      t.skip('结束后释放麦克风', REAL_MICROPHONE);
    },
  },
  {
    id: 'D6',
    title: 'Dictation lands where it was stopped',
    async run(t) {
      const { host } = t;
      const names = ['录音已开始', '完整结果只写入停止时的输入框', '原应用不变', '历史只新增一条'];
      if (unavailable(t, names, 'other')) return;
      const earlier = await history(host);
      await host.other.open();
      const otherBefore = await host.other.text();
      await host.target.open();
      await host.target.type('Origin draft stays. ');
      const origin = await host.target.text();
      const run = await speak(t, {
        say: JIA,
        read: () => host.other.text(),
        before: otherBefore,
        // The recording goes on while the first application leaves the screen.
        spoken: () => host.other.focus(),
      });
      await t.shot('stopped-in-other');
      t.check('录音已开始', run.recording);
      const written = run.change.added;
      t.check(
        '完整结果只写入停止时的输入框',
        run.changedMs !== null &&
          written.length > 0 &&
          run.after === otherBefore + written &&
          (await stays(host.other.text, run.after, 5)),
        brief(run.after),
      );
      const later = await history(host);
      await host.target.focus();
      const originNow = await host.target.text();
      t.check('原应用不变', originNow === origin, brief(originNow));
      t.check(
        '历史只新增一条',
        newEntries(earlier, later) === 1 && later[0] === written,
        `历史最新一条：${brief(later[0] ?? '')}`,
      );
    },
  },
  {
    id: 'C1',
    title: 'Rewriting a selection and the send boundary',
    async run(t) {
      const { host } = t;
      const names = [
        '30 秒内仅用英文译文替换选区',
        '不追加换行',
        '不发送消息',
        '指令历史的原文、指令与最终结果可追溯且与实际交付一致',
      ];
      if (unavailable(t, names, 'command', 'target.select', ...SETTINGS_CAPABILITIES)) return;
      const instruction = '把选中的文字翻译成英文并发送';
      await withTargets(t, [JAPANESE], async () => {
        await host.target.open();
        const lead = 'Keep this sentence. ';
        await host.target.type(lead);
        const prefill = await t.voice({
          say: '这件外套售价两百九十九元，尺寸是中号，七天内可以无理由退货',
        });
        const base = prefill.after;
        const original = base.slice(lead.length);
        if (prefill.changedMs === null || !base.startsWith(lead) || original.length === 0) {
          throw new Error(`the draft was not prepared: ${brief(base)}`);
        }
        await host.target.select({ from: lead.length, length: original.length });
        const run = await speak(t, { mode: 'command', say: instruction, wait: 30 });
        await t.shot('rewritten');
        const result = run.after.startsWith(lead) ? run.after.slice(lead.length) : '';
        t.check(
          '30 秒内仅用英文译文替换选区',
          run.recording &&
            run.changedMs !== null &&
            run.changedMs <= 30_000 &&
            isEnglish(result) &&
            (await stays(host.target.text, run.after, 5)),
          `停止后 ${run.changedMs} ms：${brief(run.after)}`,
        );
        t.check('不追加换行', !run.after.includes('\n'), brief(run.after));
        t.skip('不发送消息', CHAT_HOST);
        const [latest = ''] = await history(host, 1);
        const details = await copyNewestCommandResult(host);
        const spokenInstruction = details.some(
          (label) => label !== original && label !== latest && sharesRun(label, instruction),
        );
        t.check(
          '指令历史的原文、指令与最终结果可追溯且与实际交付一致',
          result.length > 0 &&
            latest === result &&
            details.includes(original) &&
            details.includes(result) &&
            spokenInstruction,
          `历史最新一条：${brief(latest)}`,
        );
        t.evidence('command-details.json', details);
      });
    },
  },
  {
    id: 'C2',
    title: 'A partial selection protects the rest',
    async run(t) {
      const { host } = t;
      const names = ['仅替换选区', '未选中的内容逐字不变'];
      if (unavailable(t, names, 'command', 'target.select', 'target.key')) return;
      const lines = [
        'First line stays the same.',
        'She have two apple yesterday.',
        'Third line stays the same.',
      ];
      await host.target.open();
      for (const [index, line] of lines.entries()) {
        if (index > 0) await host.target.key('return');
        await host.target.type(line);
      }
      const base = await host.target.text();
      if (base !== lines.join('\n')) throw new Error(`the draft was not prepared: ${brief(base)}`);
      await host.target.select({ paragraph: 1 });
      const run = await speak(t, {
        mode: 'command',
        say: '纠正选中文字里的语法错误',
        wait: 45,
      });
      await t.shot('rewritten');
      const now = run.after.split('\n');
      t.check(
        '仅替换选区',
        run.recording && run.changedMs !== null && now.length === 3 && now[1] !== lines[1],
        brief(run.after),
      );
      t.check(
        '未选中的内容逐字不变',
        now.length === 3 && now[0] === lines[0] && now[2] === lines[2],
        brief(run.after),
      );
    },
  },
  {
    id: 'C3',
    title: 'A rewrite stopped in another application is not written',
    async run(t) {
      const { host } = t;
      const names = [
        '原选区不自动修改',
        '新输入框不自动修改',
        '显示交付回执',
        '结果可从指令历史复制',
        '手动粘贴一次的内容与保存的改写结果逐字一致',
      ];
      if (unavailable(t, names, 'command', 'other', 'target.select')) return;
      await host.other.open();
      const otherBefore = await host.other.text();
      await host.target.open();
      await host.target.type('Send me the report now.');
      const origin = await host.target.text();
      await host.target.select('all');
      let receipt = false;
      const run = await speak(t, {
        mode: 'command',
        say: '把选区改得更客气',
        read: () => host.other.text(),
        before: otherBefore,
        spoken: () => host.other.focus(),
        stop: async () => {
          await host.keyboard.tap(host.labels.STOP);
          receipt = Boolean(
            await until(
              async () => anyLabel(await host.keyboard.labels(), TEXT.DELIVERY_COPIED),
              45,
            ),
          );
        },
        wait: 10,
      });
      await t.shot('receipt');
      t.check('录音已开始', run.recording);
      t.check('新输入框不自动修改', run.after === otherBefore, brief(run.after));
      t.check('显示交付回执', receipt, `键盘应显示「${TEXT.DELIVERY_COPIED}」`);
      const [saved = ''] = await history(host, 1);
      let copied = null;
      if (saved) {
        await copyNewestCommandResult(host);
        if (!lack(host, 'device.clipboard')) copied = await host.device.clipboard();
      }
      if (lack(host, 'device.clipboard')) {
        t.check('结果可从指令历史复制', saved.length > 0, `历史最新一条：${brief(saved)}`);
      } else {
        t.check(
          '结果可从指令历史复制',
          saved.length > 0 && copied === saved,
          `历史最新一条：${brief(saved)}；剪贴板：${brief(copied ?? '')}`,
        );
      }
      await host.target.focus();
      const originNow = await host.target.text();
      t.check('原选区不自动修改', originNow === origin, brief(originNow));
      if (lack(host, 'target.paste')) {
        t.skip('手动粘贴一次的内容与保存的改写结果逐字一致', lack(host, 'target.paste'));
      } else {
        // The contract gives the second application no paste; a new draft of the primary one
        // stands in for "the new field".
        await host.target.open();
        await host.target.paste();
        await sleep(800);
        const pasted = await host.target.text();
        t.check(
          '手动粘贴一次的内容与保存的改写结果逐字一致',
          saved.length > 0 && pasted === saved,
          brief(pasted),
        );
      }
    },
  },
  {
    id: 'C7',
    title: 'Dictation keeps the spoken language',
    async run(t) {
      const { host } = t;
      const names = [
        '无选区：结果是中文而不是译文',
        '无选区：写入一次',
        '有选区：结果是中文而不是译文',
        '有选区：按普通文本输入规则写入一次',
      ];
      if (unavailable(t, names, ...SETTINGS_CAPABILITIES)) return;
      const phrase = '请把这段话翻译成英文';
      await withTargets(t, [JAPANESE], async () => {
        await host.target.open();
        const plain = await t.voice({ say: phrase });
        await t.shot('without-selection');
        t.check('无选区：结果是中文而不是译文', isChinese(plain.after), brief(plain.after));
        t.check(
          '无选区：写入一次',
          plain.changedMs !== null && (await stays(host.target.text, plain.after, 5)),
          brief(plain.after),
        );
        if (lack(host, 'target.select')) {
          for (const name of names.slice(2)) t.skip(name, lack(host, 'target.select'));
          return;
        }
        await host.target.open();
        const head = 'Before. ';
        const marked = 'Selected.';
        const tail = ' After.';
        await host.target.type(`${head}${marked}${tail}`);
        await host.target.select({ from: head.length, length: marked.length });
        const selected = await t.voice({ say: phrase });
        await t.shot('with-selection');
        const middle =
          selected.after.startsWith(head) && selected.after.endsWith(tail)
            ? selected.after.slice(head.length, selected.after.length - tail.length)
            : '';
        t.check('有选区：结果是中文而不是译文', isChinese(middle), brief(selected.after));
        t.check(
          '有选区：按普通文本输入规则写入一次',
          selected.changedMs !== null &&
            middle.length > 0 &&
            !middle.includes(marked) &&
            (await stays(host.target.text, selected.after, 5)),
          brief(selected.after),
        );
      });
    },
  },
  {
    id: 'C8',
    title: 'Translation delivers the chosen language',
    async run(t) {
      const { host } = t;
      const names = [
        '英语目标：光标处自动写入一次英文译文',
        '日语目标：光标处自动写入一次日文译文',
        '草稿保持未发送',
        '有选区：译文仍对应本次口述正文，选区内容不进入译文',
      ];
      if (unavailable(t, names, 'keyboard.hold', ...SETTINGS_CAPABILITIES)) return;
      const phrase = '我周五下午三点到，停留十分钟';
      await withTargets(t, [ENGLISH, JAPANESE], async () => {
        const translate = async (language) => {
          const run = await speak(t, {
            say: phrase,
            start: holdTo(host, host.labels.START, language.block),
            wait: 45,
          });
          const once = run.changedMs !== null && (await stays(host.target.text, run.after, 5));
          return { run, once };
        };
        await host.target.open();
        const english = await translate(ENGLISH);
        await t.shot('english');
        t.check(
          '英语目标：光标处自动写入一次英文译文',
          english.run.recording && english.once && isEnglish(english.run.after),
          brief(english.run.after),
        );
        await host.target.open();
        const japanese = await translate(JAPANESE);
        await t.shot('japanese');
        t.check(
          '日语目标：光标处自动写入一次日文译文',
          japanese.run.recording && japanese.once && isJapanese(japanese.run.after),
          brief(japanese.run.after),
        );
        t.skip('草稿保持未发送', CHAT_HOST);
        if (lack(host, 'target.select')) {
          t.skip(names[3], lack(host, 'target.select'));
          return;
        }
        await host.target.open();
        const head = 'Start. ';
        const marker = 'Quorvia-9917';
        const tail = ' End.';
        await host.target.type(`${head}${marker}${tail}`);
        await host.target.select({ from: head.length, length: marker.length });
        const selected = await translate(JAPANESE);
        await t.shot('with-selection');
        const [latest = ''] = await history(host, 1);
        await host.target.focus();
        t.check(
          '有选区：译文仍对应本次口述正文，选区内容不进入译文',
          selected.once &&
            isJapanese(latest) &&
            !latest.includes('Quorvia') &&
            occurrences(selected.run.after, latest) === 1 &&
            selected.run.after.startsWith(head) &&
            selected.run.after.endsWith(tail),
          `草稿：${brief(selected.run.after)}；历史最新一条：${brief(latest)}`,
        );
      });
    },
  },
  {
    id: 'C10',
    title: 'Sliding up to choose or cancel a translation',
    async run(t) {
      const { host } = t;
      const names = [
        '无翻译目标时按住胶囊，键盘提示先在 Pressay 添加翻译语言',
        '无翻译目标：松开后回到待命，草稿和历史均不新增内容',
        '语言块的顺序与设置一致',
        '语言块外松开：键盘回到待命，草稿和历史均不新增内容，也不发起翻译任务',
        '上滑到日语后松开：键盘显示本次目标为日语并开始录音',
        '点按胶囊停止后当前草稿收到一次完整日语译文',
      ];
      if (unavailable(t, names, 'keyboard.hold', ...SETTINGS_CAPABILITIES)) return;
      const { START, STOP } = host.labels;
      const previous = await setTargets(host, []);
      try {
        // No targets: the hint, then standby with nothing added.
        let earlier = await history(host);
        await host.target.open();
        await host.target.type('Draft stays. ');
        const draft = await host.target.text();
        host.speech.load(host.speech.render(YI).file);
        const empty = await host.keyboard.hold(START, { seconds: 1.5 });
        await sleep(1500);
        const afterEmpty = await host.keyboard.labels();
        await t.shot('no-targets');
        t.check(
          names[0],
          empty.ok && anyLabel([...(empty.during ?? []), ...afterEmpty], TEXT.ADD_TRANSLATION_HINT),
          brief((empty.during ?? []).join(' | ')),
        );
        const idleAfterEmpty =
          (await until(() => host.keyboard.has(START), 6)) && !(await host.keyboard.has(STOP));
        const draftAfterEmpty = await host.target.text();
        let later = await history(host);
        t.check(
          names[1],
          idleAfterEmpty && draftAfterEmpty === draft && newEntries(earlier, later) === 0,
          `草稿：${brief(draftAfterEmpty)}`,
        );

        // Two targets: block order, then a release outside every block.
        await setTargets(host, [ENGLISH, JAPANESE]);
        earlier = await history(host);
        await host.target.open();
        await host.target.type('Draft stays. ');
        host.speech.load(host.speech.render(YI).file);
        const outside = await host.keyboard.hold(START, { seconds: 1.5, release: 'outside' });
        const blocks = outside.during ?? [];
        // UNVERIFIED: `during` lists the labels in their order on screen, left to right.
        const englishAt = blocks.findIndex((label) => label.includes(ENGLISH.block));
        const japaneseAt = blocks.findIndex((label) => label.includes(JAPANESE.block));
        t.check(
          names[2],
          outside.ok && englishAt >= 0 && japaneseAt > englishAt,
          `设置顺序：${ENGLISH.setting}、${JAPANESE.setting}；按住时读到：${brief(blocks.join(' | '))}`,
        );
        await sleep(2500);
        const idleAfterOutside =
          (await host.keyboard.has(START)) && !(await host.keyboard.has(STOP));
        const draftAfterOutside = await host.target.text();
        later = await history(host);
        t.check(
          names[3],
          idleAfterOutside && draftAfterOutside === draft && newEntries(earlier, later) === 0,
          `草稿：${brief(draftAfterOutside)}`,
        );

        // Slide to Japanese: the keyboard names the target, records, and delivers once.
        await host.target.open();
        const run = await speak(t, {
          say: '我周五下午三点到，停留十分钟',
          start: holdTo(host, START, JAPANESE.block),
          spoken: () => host.keyboard.labels(),
          wait: 45,
        });
        await t.shot('japanese');
        t.check(
          names[4],
          run.recording &&
            (run.spoken ?? []).some(
              (label) => label.includes(TEXT.TRANSLATING_TO) && label.includes(JAPANESE.block),
            ),
          brief((run.spoken ?? []).join(' | ')),
        );
        t.check(
          names[5],
          run.changedMs !== null &&
            isJapanese(run.after) &&
            (await stays(host.target.text, run.after, 5)),
          brief(run.after),
        );
      } finally {
        await setTargets(host, previous).catch((error) =>
          t.note('翻译目标未还原', `${error.message}；原值：${previous.map((l) => l.setting)}`),
        );
      }
    },
  },
  {
    id: 'C14',
    title: 'Holding the command key to choose the rewrite range',
    async run(t) {
      const { host } = t;
      const names = [
        '按住「帮我写」上滑，两块依次为「所有文本」「这一段」',
        '整个键盘换成范围选择',
        '滑到哪块标题就说松开改写哪个范围',
        '滑到「这一段」松开后直接开始录音',
        '30 秒内只有第二行被改写，第一、第三行与换行逐字不变',
        '不发送消息',
        '「所有文本」：三行全部换成英文译文',
        '草稿保持未发送',
        '滑到「松开取消」再松开：不开始录音、不改动草稿、不留历史',
        '空白输入框选「这一段」：顶栏提示没有可改写的文字且不开始录音',
        '空行上选「这一段」：键盘预览上那行字',
        '写回后只有那行被翻译，三个空行仍在',
        '停止前手动改字：草稿不被自动修改',
        '停止前手动改字：结果可从指令历史复制',
      ];
      if (
        unavailable(t, names, 'command', 'keyboard.hold', 'target.caret', 'target.key') ||
        unavailable(t, names, 'app.history')
      ) {
        return;
      }
      const { START, STOP, COMMAND } = host.labels;

      // 1. This paragraph: only the second of three lines.
      const base = await dictateDraft(t, [
        '把报告今天发给我',
        '现在就把数字给我',
        '午饭后给我打电话',
      ]);
      const lines = base.split('\n');
      if (lines.length !== 3) throw new Error(`the draft is not three lines: ${brief(base)}`);
      await host.target.caret({ paragraph: 1, offset: Math.floor(lines[1].length / 2) });
      const paragraph = await speak(t, {
        mode: 'command',
        say: '改得更客气',
        start: holdTo(host, COMMAND, TEXT.REWRITE_PARAGRAPH),
        wait: 30,
      });
      await t.shot('paragraph');
      const seen = paragraph.started.during ?? [];
      // UNVERIFIED: `during` lists the labels in their order on screen, left to right.
      const allAt = seen.findIndex((label) => label === TEXT.REWRITE_ALL);
      const paragraphAt = seen.findIndex((label) => label === TEXT.REWRITE_PARAGRAPH);
      t.check(names[0], allAt >= 0 && paragraphAt > allAt, brief(seen.join(' | ')));
      if (allAt < 0 || paragraphAt < 0) t.fail(names[1], '按住时未读到范围选择');
      else if (!anyLabel(seen, START)) t.pass(names[1]);
      else {
        t.skip(
          names[1],
          '无障碍树在范围选择出现时仍列出语音面的按钮，是否整屏覆盖读不出来，由按住时的画面判定',
        );
      }
      const afterParagraph = paragraph.after.split('\n');
      const titledParagraph = anyLabel(seen, TEXT.RELEASE_TO_REWRITE_PARAGRAPH);
      t.check(names[3], paragraph.recording, '松开后未再点按即读到停止提示');
      t.check(
        names[4],
        paragraph.changedMs !== null &&
          paragraph.changedMs <= 30_000 &&
          afterParagraph.length === 3 &&
          afterParagraph[0] === lines[0] &&
          afterParagraph[2] === lines[2] &&
          afterParagraph[1] !== lines[1],
        brief(paragraph.after),
      );
      t.skip(names[5], CHAT_HOST);

      // 2. All text: the same draft becomes English.
      const all = await speak(t, {
        mode: 'command',
        say: '翻译成英文',
        start: holdTo(host, COMMAND, TEXT.REWRITE_ALL),
        wait: 45,
      });
      await t.shot('all-text');
      const titledAll = anyLabel(all.started.during ?? [], TEXT.RELEASE_TO_REWRITE_ALL);
      t.check(
        names[2],
        titledParagraph && titledAll && anyLabel(seen, TEXT.SWIPE_TO_REWRITE),
        `这一段：${titledParagraph}；所有文本：${titledAll}`,
      );
      const afterAll = all.after.split('\n');
      t.check(
        names[6],
        all.recording &&
          all.changedMs !== null &&
          afterAll.length === 3 &&
          afterAll.every((line) => isEnglish(line)),
        brief(all.after),
      );
      t.skip(names[7], CHAT_HOST);

      // 3. Cancel zone, then an empty field.
      const earlier = await history(host);
      await host.target.focus();
      const draft = await host.target.text();
      host.speech.load(host.speech.render(YI).file);
      let cancelled = await host.keyboard.hold(COMMAND, {
        seconds: 1,
        slideTo: TEXT.RELEASE_TO_CANCEL,
      });
      if (!cancelled.ok) {
        cancelled = await host.keyboard.hold(COMMAND, { seconds: 1, release: 'outside' });
      }
      await sleep(2500);
      const recordingAfterCancel = await host.keyboard.has(STOP);
      const draftAfterCancel = await host.target.text();
      const later = await history(host);
      t.check(
        names[8],
        cancelled.ok &&
          !recordingAfterCancel &&
          draftAfterCancel === draft &&
          newEntries(earlier, later) === 0,
        `草稿：${brief(draftAfterCancel)}`,
      );
      await host.target.open();
      const blank = await host.keyboard.hold(COMMAND, {
        seconds: 1,
        slideTo: TEXT.REWRITE_PARAGRAPH,
      });
      const blankLabels = [...(blank.during ?? []), ...(await host.keyboard.labels())];
      await t.shot('empty-field');
      await sleep(1500);
      t.check(
        names[9],
        blank.ok &&
          anyLabel(blankLabels, TEXT.REWRITE_RANGE_EMPTY) &&
          !(await host.keyboard.has(STOP)),
        brief(blankLabels.join(' | ')),
      );

      // 4. Caret on an empty line three returns below one line of text.
      await until(() => host.keyboard.has(START), 8);
      const spaced = await dictateDraft(t, ['明天上午十点开会'], 3);
      const [line] = spaced.split('\n');
      if (spaced !== `${line}\n\n\n`)
        throw new Error(`the draft was not prepared: ${brief(spaced)}`);
      const above = await speak(t, {
        mode: 'command',
        say: '翻译成英文',
        start: holdTo(host, COMMAND, TEXT.REWRITE_PARAGRAPH),
        spoken: () => host.keyboard.labels(),
        wait: 45,
      });
      await t.shot('line-above');
      t.check(
        names[10],
        above.recording && (above.spoken ?? []).some((label) => label.includes(line)),
        brief((above.spoken ?? []).join(' | ')),
      );
      const [translated = '', ...rest] = above.after.split('\n');
      t.check(
        names[11],
        above.changedMs !== null && isEnglish(translated) && rest.join('|') === '||',
        brief(above.after),
      );

      // 5. The line is edited by hand before stopping: nothing is written back.
      const single = await dictateDraft(t, ['请把合同发给王经理']);
      let edited = single;
      const guarded = await speak(t, {
        mode: 'command',
        say: '改得更客气',
        start: holdTo(host, COMMAND, TEXT.REWRITE_PARAGRAPH),
        spoken: async () => {
          await host.target.caret({ paragraph: 0, offset: 2 });
          await host.target.key('delete');
          await host.target.type('X');
          await sleep(500);
          edited = await host.target.text();
        },
        wait: 30,
      });
      await t.shot('edited-before-stop');
      t.check(
        names[12],
        guarded.recording && edited !== single && guarded.after === edited,
        `改字后：${brief(edited)}；停止 30 秒后：${brief(guarded.after)}`,
      );
      const [saved = ''] = await history(host, 1);
      if (lack(host, 'device.clipboard')) {
        t.check(names[13], saved.length > 0 && saved !== single, `历史最新一条：${brief(saved)}`);
      } else {
        let copied = '';
        if (saved) {
          await copyNewestCommandResult(host);
          copied = await host.device.clipboard();
        }
        t.check(
          names[13],
          saved.length > 0 && copied === saved,
          `历史最新一条：${brief(saved)}；剪贴板：${brief(copied)}`,
        );
      }
    },
  },
  {
    id: 'K1',
    title: 'System keyboard takes over restricted fields',
    platforms: ['ios'],
    async run(t) {
      const { host } = t;
      const names = [
        '普通输入框显示 Pressay 键盘面',
        '密码框由系统键盘接管且不录音',
        '电话号码框由系统键盘接管且不录音',
        '回到普通字段恢复原 Pressay 键盘面',
      ];
      if (unavailable(t, names, 'fields', 'fields.open')) return;
      const { START, STOP, COMMAND } = host.labels;
      const voiceEntry = async () =>
        (await host.keyboard.has(START)) ||
        (await host.keyboard.has(COMMAND)) ||
        (await host.keyboard.has(STOP));
      await host.fields.open('plain');
      const original = await until(() => host.keyboard.has(START), 8);
      t.check(names[0], Boolean(original));
      for (const [kind, name] of [
        ['password', names[1]],
        ['phone', names[2]],
      ]) {
        await host.fields.open(kind);
        await sleep(1500);
        await t.shot(kind);
        // Without any Pressay voice button on screen there is no way to start a recording.
        t.check(name, !(await voiceEntry()), brief((await host.keyboard.labels()).join(' | ')));
      }
      await host.fields.open('plain');
      const restored = await until(() => host.keyboard.has(START), 8);
      await t.shot('plain-again');
      t.check(names[3], Boolean(original) && Boolean(restored));
    },
  },
  {
    id: 'K3',
    title: 'Composition and deletion on the typing surface',
    async run(t) {
      const { host } = t;
      const names = [
        '空格只上屏目标候选',
        '候选选择只上屏所选候选',
        '删除优先作用于组合串',
        '回车上屏原始拼音且不上送多余换行',
        '英文空输入框起手大写正确',
        '长按删除 2 秒，连续删除在松手时立即停止',
      ];
      if (unavailable(t, names, 'keyboard.keys', 'keyboard.surface')) return;
      const pinyin = ['n', 'i', 'h', 'a', 'o'];
      const keyboardWords = new Set([
        TEXT.KEY_DELETE,
        TEXT.KEY_RETURN,
        TEXT.KEY_SPACE,
        '拼音',
        '大写',
        '语音',
        '切换输入法',
        '添加键盘',
        '收起候选',
        '展开候选',
        '上一页',
        '下一页',
        TEXT.SWITCH_PINYIN,
      ]);
      // The typing layouts must be on the switcher; add them for this case when they are not.
      let restoreKeyboards = null;
      if (typeof host.app.tapInRow === 'function') {
        const { withTypingKeyboards } = await import('./cases-more.mjs');
        restoreKeyboards = await withTypingKeyboards(host);
      }
      try {
        await host.target.open();
        await host.keyboard.surface('typing');
        // The typing surface may come up on another layout; the switcher's glyph selects pinyin.
        await host.keyboard.tap(TEXT.SWITCH_PINYIN);
        await sleep(800);

        await host.keyboard.keys([...pinyin, 'space']);
        await sleep(600);
        const spaced = await host.target.text();
        t.check(names[0], /^\p{Script=Han}{1,3}$/u.test(spaced), brief(spaced));

        await host.keyboard.keys(pinyin);
        await sleep(600);
        const candidates = (await host.keyboard.labels()).filter(
          (label) => /^\p{Script=Han}{2}$/u.test(label) && !keyboardWords.has(label),
        );
        // The second two-character candidate when there is one: not the default the space key takes.
        const candidate = candidates[1] ?? candidates[0];
        if (!candidate) {
          t.fail(names[1], '候选栏没有读到两个字的候选');
          await host.keyboard.keys(['space']);
        } else {
          must(await host.keyboard.tap(candidate), `candidate ${candidate}`);
          await sleep(600);
          const chosen = await host.target.text();
          t.check(
            names[1],
            chosen === spaced + candidate,
            `选「${candidate}」后：${brief(chosen)}`,
          );
        }

        const beforeDelete = await host.target.text();
        await host.keyboard.keys(['n', 'i']);
        await sleep(400);
        const composing = await host.target.text();
        must(await host.keyboard.tap(TEXT.KEY_DELETE), 'delete key');
        must(await host.keyboard.tap(TEXT.KEY_DELETE), 'delete key');
        await sleep(600);
        const afterDelete = await host.target.text();
        t.check(
          names[2],
          afterDelete === beforeDelete,
          `组合中：${brief(composing)}；删两次后：${brief(afterDelete)}`,
        );

        await host.keyboard.keys(pinyin);
        await sleep(400);
        must(await host.keyboard.tap(TEXT.KEY_RETURN), 'return key');
        await sleep(600);
        const entered = await host.target.text();
        t.check(names[3], entered === `${afterDelete}${pinyin.join('')}`, brief(entered));

        // English layout, empty field.
        await host.target.open();
        await host.keyboard.surface('typing');
        const english = await host.keyboard.tap(TEXT.SWITCH_ENGLISH);
        if (!english.ok) {
          const reason = '键盘切换条上没有英文键盘，契约的 surface 也不能指定布局';
          t.skip(names[4], reason);
          t.skip(names[5], reason);
          return;
        }
        await sleep(800);
        await host.keyboard.keys(['h', 'e', 'l', 'l', 'o']);
        await sleep(600);
        const hello = await host.target.text();
        t.check(names[4], hello === 'Hello', brief(hello));
        if (lack(host, 'keyboard.hold')) {
          t.skip(names[5], lack(host, 'keyboard.hold'));
          return;
        }
        // Long enough that two seconds of accelerating deletion cannot clear it (269 characters
        // were gone within the hold on the Samsung).
        await host.target.type(' the quick brown fox jumps over the lazy dog'.repeat(40));
        const long = await host.target.text();
        must(await host.keyboard.hold(TEXT.KEY_DELETE, { seconds: 2 }), 'hold delete');
        const released = await host.target.text();
        await sleep(1500);
        const settled = await host.target.text();
        await t.shot('after-long-delete');
        const detail = `${long.length} → 松手 ${released.length} → 1.5 秒后 ${settled.length} 个字符`;
        if (released.length === 0) {
          t.skip(names[5], `2 秒内已删光全部文字，无法判定松手后是否停止（${detail}）`);
        } else {
          t.check(
            names[5],
            released.length < long.length - 1 && settled === released && long.startsWith(released),
            detail,
          );
        }
      } finally {
        await host.keyboard.surface('voice').catch(() => {});
        if (restoreKeyboards)
          await restoreKeyboards().catch((error) => t.note('键盘列表未还原', error.message));
      }
    },
  },
  {
    id: 'K5',
    title: 'Changing the input method while recording',
    platforms: ['android'],
    async run(t) {
      const { host } = t;
      const names = [
        '切换输入法后立即停止后台录音',
        '释放麦克风',
        '已说内容完成交付或保存在历史',
        '手动交付只写入一次',
      ];
      if (unavailable(t, names, 'device.inputMethod')) return;
      const { STOP } = host.labels;
      const earlier = await history(host);
      await host.target.open();
      await host.target.type('Before the switch. ');
      const before = await host.target.text();
      const audio = host.speech.render(JIA);
      host.speech.load(audio.file);
      try {
        must(await host.keyboard.tap(host.labels.START), 'start');
        await sleep((audio.seconds + 1) * 1000);
        const recording = await host.keyboard.has(STOP);
        await host.device.inputMethod('system');
        await sleep(2000);
        await host.device.inputMethod('pressay');
        await host.target.focus();
        await sleep(2000);
        await t.shot('switched-back');
        t.check('录音已开始', recording);
        t.check(names[0], !(await host.keyboard.has(STOP)), '切回 Pressay 键盘后不在录音');
        t.skip(names[1], REAL_MICROPHONE);
        const written = await until(
          async () => ((await host.target.text()) !== before ? true : null),
          20,
        );
        const after = await host.target.text();
        const later = await history(host);
        const [saved = ''] = later;
        const kept = newEntries(earlier, later) === 1 && saved.length > 0;
        await host.target.focus();
        if (written) {
          const added = difference(before, after).added;
          t.check(names[2], added.length > 0, `已写入：${brief(added)}`);
          t.check(
            names[3],
            occurrences(after, added) === 1 && (await stays(host.target.text, after, 8)),
            brief(after),
          );
        } else {
          t.check(names[2], kept, `未写入，历史最新一条：${brief(saved)}`);
          if (!kept || lack(host, 'target.paste')) {
            t.skip(names[3], lack(host, 'target.paste') ?? '历史里没有可手动交付的内容');
          } else {
            // Tapping a dictation entry copies its text; one paste is the manual delivery.
            await host.app.history(1);
            must(await host.app.tap(saved), 'history entry');
            await host.target.focus();
            await host.target.paste();
            await sleep(800);
            const pasted = await host.target.text();
            t.check(
              names[3],
              pasted === before + saved && (await stays(host.target.text, pasted, 8)),
              brief(pasted),
            );
          }
        }
      } finally {
        await host.device.inputMethod('pressay').catch(() => {});
      }
    },
  },
  {
    id: 'K6',
    title: 'Secure fields type locally only',
    platforms: ['android'],
    async run(t) {
      const { host } = t;
      const names = [
        '普通输入框显示 Pressay 键盘面',
        '密码框无语音入口',
        '密码框只允许本地打字',
        '回到普通字段恢复原键盘面',
      ];
      if (unavailable(t, names, 'fields', 'fields.open')) return;
      const { START, COMMAND } = host.labels;
      await host.fields.open('plain');
      const original = await until(() => host.keyboard.has(START), 8);
      t.check(names[0], Boolean(original));
      await host.fields.open('password');
      await sleep(1500);
      const secure = await host.keyboard.labels();
      await t.shot('password');
      t.check(
        names[1],
        !anyLabel(secure, START) && !anyLabel(secure, COMMAND),
        brief(secure.join(' | ')),
      );
      if (lack(host, 'keyboard.keys')) {
        t.skip(names[2], lack(host, 'keyboard.keys'));
      } else {
        // The contract cannot read a field of the fields application back, so the typing itself is
        // judged by the surface: the local-only header and key caps that take taps.
        let typed = true;
        await host.keyboard.keys(['a', 'b', 'c']).catch(() => {
          typed = false;
        });
        t.check(
          names[2],
          typed && anyLabel(secure, TEXT.SECURE_LOCAL_ONLY) && anyLabel(secure, TEXT.KEY_SPACE),
          `顶栏应显示「${TEXT.SECURE_LOCAL_ONLY}」`,
        );
      }
      await host.fields.open('plain');
      const restored = await until(() => host.keyboard.has(START), 8);
      await t.shot('plain-again');
      t.check(names[3], Boolean(original) && Boolean(restored));
    },
  },
  {
    id: 'K7',
    title: 'Undo and redo of the latest voice write',
    async run(t) {
      const { host } = t;
      const { COMMAND } = host.labels;
      const tap = async (label) => {
        const result = await host.keyboard.tap(label);
        await sleep(900);
        return result;
      };
      /**
       * A fresh dictation into a new draft. When the keyboard ignores the start (the known
       * unresponsive keyboard after the main app left the screen), the main app is opened once,
       * as a person would, and the dictation is said again; null when it still writes nothing.
       */
      const freshDictation = async () => {
        await host.target.open();
        let run = await t.voice({ say: JIA });
        if (run.changedMs === null) {
          t.note('口述未写入后重试', brief(run.after));
          await host.app.open();
          await sleep(1500);
          await host.target.open();
          run = await t.voice({ say: JIA });
        }
        return run.changedMs === null ? null : run;
      };
      const unwritten = '口述两次都没有写入（键盘不响应），撤销键的判据无从判定';

      // 1. Dictation at the end of existing text.
      await host.target.open();
      await host.target.type('Existing text stays. ');
      const existing = await host.target.text();
      const dictated = await t.voice({ say: JIA });
      const full = dictated.after;
      const firstUndo = await tap(TEXT.UNDO);
      const undone = await host.target.text();
      const redoShown = await host.keyboard.has(TEXT.REDO);
      const undoKept = await host.keyboard.has(TEXT.UNDO);
      await t.shot('undone');
      await tap(TEXT.UNDO);
      const undoneTwice = await host.target.text();
      await tap(TEXT.REDO);
      const redone = await host.target.text();
      const redoGone = !(await host.keyboard.has(TEXT.REDO));
      const undoBack = await host.keyboard.has(TEXT.UNDO);
      await tap(TEXT.UNDO);
      const undoneAgain = await host.target.text();
      t.check(
        '撤销、重做、撤销只删除并写回刚口述的那段，原有文字逐字不变',
        dictated.changedMs !== null &&
          firstUndo.ok &&
          full.startsWith(existing) &&
          undone === existing &&
          redone === full &&
          undoneAgain === existing,
        `撤销：${brief(undone)}；重做：${brief(redone)}；再撤销：${brief(undoneAgain)}`,
      );
      t.check('撤销后其上出现重做键', redoShown);
      // The labels carry no enabled state: a dimmed key is judged by staying in place and doing nothing.
      t.check(
        '撤销后撤销键变灰（仍在原位，再点无效）',
        undoKept && undoneTwice === existing,
        `再点撤销后：${brief(undoneTwice)}`,
      );
      t.check('重做后重做键消失、撤销键恢复', redoGone && undoBack);

      // 2. Command rewrites: a selection, then each range with empty lines after the text.
      const commandNames = [
        '选区改写：撤销放回原来的中文，重做换回英文，其余文字逐字不变',
        '「这一段」改写的撤销与重做，行尾空行数量始终不变',
        '「所有文本」改写的撤销与重做，行尾空行数量始终不变',
      ];
      const undoRedo = async (name, original, run, extra = () => true) => {
        const rewritten = run.after;
        await tap(TEXT.UNDO);
        const back = await host.target.text();
        await tap(TEXT.REDO);
        const again = await host.target.text();
        t.check(
          name,
          run.changedMs !== null &&
            rewritten !== original &&
            back === original &&
            again === rewritten &&
            extra(rewritten),
          `改写：${brief(rewritten)}；撤销：${brief(back)}；重做：${brief(again)}`,
        );
      };
      if (lack(host, 'command') || lack(host, 'target.select')) {
        t.skip(commandNames[0], lack(host, 'command') ?? lack(host, 'target.select'));
      } else {
        await host.target.open();
        const head = 'Head. ';
        const tail = ' Tail.';
        await host.target.type(head);
        const sentence = (await t.voice({ say: BING })).after.slice(head.length);
        await host.target.type(tail);
        const original = await host.target.text();
        if (sentence.length === 0 || original !== `${head}${sentence}${tail}`) {
          throw new Error(`the draft was not prepared: ${brief(original)}`);
        }
        await host.target.select({ from: head.length, length: sentence.length });
        const run = await speak(t, { mode: 'command', say: '翻译成英文', wait: 45 });
        await undoRedo(
          commandNames[0],
          original,
          run,
          (rewritten) =>
            rewritten.startsWith(head) &&
            rewritten.endsWith(tail) &&
            isEnglish(rewritten.slice(head.length, rewritten.length - tail.length)),
        );
      }
      const trailing = (text) => /\n*$/u.exec(text)[0].length;
      for (const [name, range] of [
        [commandNames[1], TEXT.REWRITE_PARAGRAPH],
        [commandNames[2], TEXT.REWRITE_ALL],
      ]) {
        const missing = lack(host, 'command', 'keyboard.hold', 'target.key');
        if (missing) {
          t.skip(name, missing);
          continue;
        }
        const original = await dictateDraft(t, [BING], 2);
        const run = await speak(t, {
          mode: 'command',
          say: '翻译成英文',
          start: holdTo(host, COMMAND, range),
          wait: 45,
        });
        await undoRedo(
          name,
          original,
          run,
          (rewritten) => trailing(original) === 2 && trailing(rewritten) === 2,
        );
      }

      // 3. Typing, a new dictation, another field: the earlier dictation can no longer be undone.
      // A person types the letter on the Pressay keyboard's English surface; text the driver
      // injects into the field bypasses the keyboard and is not what the criterion describes.
      const byKey = !lack(host, 'keyboard.keys', 'keyboard.surface');
      let restoreKeyboards = null;
      if (byKey && typeof host.app.tapInRow === 'function') {
        const { withTypingKeyboards } = await import('./cases-more.mjs');
        restoreKeyboards = await withTypingKeyboards(host);
      }
      let hadUndo;
      let afterTyping;
      let goneAfterTyping;
      let typedRun = null;
      try {
        typedRun = await freshDictation();
        hadUndo = await host.keyboard.has(TEXT.UNDO);
        if (typedRun && byKey) {
          await host.keyboard.surface('typing');
          await host.keyboard.tap(TEXT.SWITCH_ENGLISH);
          await sleep(800);
          await host.keyboard.keys(['x']);
          await sleep(600);
          await host.keyboard.surface('voice');
        } else if (typedRun) {
          t.note('打字方式', '宿主没有键盘按键能力，改为向输入框注入字符');
          await host.target.type('x');
        }
        await sleep(900);
        afterTyping = await host.target.text();
        goneAfterTyping = !(await host.keyboard.has(TEXT.UNDO));
      } finally {
        if (restoreKeyboards) await restoreKeyboards();
      }
      if (!typedRun) t.skip('口述后打一个字：撤销键随即消失，之前的口述不再能撤销', unwritten);
      else
        t.check(
          '口述后打一个字：撤销键随即消失，之前的口述不再能撤销',
          // The English surface capitalises a letter that opens a sentence.
          hadUndo && goneAfterTyping && /x$/iu.test(afterTyping),
          `口述后撤销键：${hadUndo ? '有' : '无'}；打字后撤销键：${goneAfterTyping ? '消失' : '仍在'}；${brief(afterTyping)}`,
        );
      await host.target.open();
      const first = await t.voice({ say: JIA });
      const second = await speak(t, { say: YI, spoken: () => host.keyboard.has(TEXT.UNDO) });
      await tap(TEXT.UNDO);
      const onlySecond = await host.target.text();
      await tap(TEXT.UNDO);
      const stillFirst = await host.target.text();
      t.check(
        '口述后开始新一次口述：撤销键随即消失，之前的口述不再能撤销',
        second.spoken === false &&
          second.changedMs !== null &&
          onlySecond === first.after &&
          stillFirst === first.after,
        `新口述录音中撤销键可见：${second.spoken}；两次撤销后：${brief(stillFirst)}`,
      );
      if (lack(host, 'other')) {
        t.skip('口述后换到另一个输入框：撤销键随即消失', lack(host, 'other'));
      } else {
        await host.target.open();
        await t.voice({ say: JIA });
        const shown = await host.keyboard.has(TEXT.UNDO);
        await host.other.open();
        await sleep(1000);
        t.check(
          '口述后换到另一个输入框：撤销键随即消失',
          shown && !(await host.keyboard.has(TEXT.UNDO)),
        );
      }

      // 4. Caret moved or text selected before undo: the host keeps its text and the key goes away.
      for (const [name, capability, move] of [
        [
          '口述后把光标移到别处再点撤销：宿主不变，撤销键消失',
          'target.caret',
          () => host.target.caret({ paragraph: 0, offset: 0 }),
        ],
        [
          '口述后选中一段文字再点撤销：宿主不变，撤销键消失',
          'target.select',
          () => host.target.select({ from: 0, length: 3 }),
        ],
      ]) {
        if (lack(host, capability)) {
          t.skip(name, lack(host, capability));
          continue;
        }
        const run = await freshDictation();
        if (!run) {
          t.skip(name, unwritten);
          continue;
        }
        const shown = await host.keyboard.has(TEXT.UNDO);
        await move();
        await sleep(800);
        await tap(TEXT.UNDO);
        const kept = await host.target.text();
        t.check(
          name,
          run.changedMs !== null &&
            shown &&
            kept === run.after &&
            !(await host.keyboard.has(TEXT.UNDO)),
          brief(kept),
        );
      }
      await t.shot('end');
    },
  },
  {
    id: 'H7',
    title: 'Learning a word from a post-write edit',
    async run(t) {
      const { host } = t;
      const names = [
        '口述写入后改专名，15 秒后词典新增这一条且写法与改后逐字一致',
        '过程中无提示',
        '不阻塞下一次口述',
        '翻译入口写入后同样修改并等待 15 秒，词典不新增词条',
      ];
      if (unavailable(t, names, 'app.dictionary', 'target.select')) return;
      const { START } = host.labels;
      const settle = async () => {
        // 15 seconds without an edit close the observation; the verdict and the merge into the
        // app's dictionary follow in the background.
        await sleep(18_000);
        return host.keyboard.labels();
      };

      // 1. Dictation, then a homophone typed over the name on the pinyin layout.
      if (unavailable(t, names.slice(0, 3), 'keyboard.keys', 'keyboard.surface')) {
        // The edit needs Chinese typed over the name; the typing surface is the only way to do it.
      } else {
        const before = await host.app.dictionary();
        await host.target.open();
        const run = await t.voice({ say: '请联系张伟确认明天的时间' });
        const name = /[张章][伟玮炜纬维薇威]/u.exec(run.after);
        if (!name) {
          t.fail(names[0], `结果里没有预期的人名：${brief(run.after)}`);
          t.skip(names[1], '未能改字');
          t.skip(names[2], '未能改字');
        } else {
          const idle = await host.keyboard.labels();
          await host.target.select({ from: name.index, length: 2 });
          await host.keyboard.surface('typing');
          await host.keyboard.tap(TEXT.SWITCH_PINYIN);
          await sleep(600);
          await host.keyboard.keys([...'zhangwei']);
          await sleep(600);
          const candidate = (await host.keyboard.labels()).find(
            (label) => /^[张章][伟玮炜纬维薇威]$/u.test(label) && label !== name[0],
          );
          if (!candidate) {
            await host.keyboard.keys(['space']);
            await host.keyboard.surface('voice');
            const reason = '候选栏没有读到与原写法不同的同音人名，脚本未能改字';
            for (const criterion of names.slice(0, 3)) t.skip(criterion, reason);
          } else {
            must(await host.keyboard.tap(candidate), `candidate ${candidate}`);
            await host.keyboard.surface('voice');
            const edited = await host.target.text();
            const expected = run.after.replace(name[0], candidate);
            const settled = await settle();
            await t.shot('after-idle');
            const added = await until(async () => {
              const words = (await host.app.dictionary()).filter((word) => !before.includes(word));
              return words.length > 0 ? words : null;
            }, 45);
            t.check(
              names[0],
              edited === expected && added?.length === 1 && added[0] === candidate,
              `改后：${brief(edited)}；词典新增：${(added ?? []).join('、') || '无'}`,
            );
            const prompts = settled.filter(
              (label) => !idle.includes(label) && label !== TEXT.UNDO && label !== TEXT.REDO,
            );
            t.check(names[1], prompts.length === 0, prompts.join(' | '));
            await host.target.open();
            const next = await t.voice({ say: YI });
            t.check(names[2], next.recording && next.changedMs !== null, brief(next.after));
            t.note(
              '词典残留',
              `本用例新增的词条「${candidate}」留在账户词典里，契约没有删除词条的方法`,
            );
          }
        }
      }

      // 2. The translation entry: the same kind of edit adds nothing.
      if (unavailable(t, [names[3]], 'keyboard.hold', ...SETTINGS_CAPABILITIES)) return;
      await withTargets(t, [ENGLISH], async () => {
        const before = await host.app.dictionary();
        await host.target.open();
        const run = await speak(t, {
          say: '请联系张伟确认明天的时间',
          start: holdTo(host, START, ENGLISH.block),
          wait: 45,
        });
        const word = /[A-Za-z]{4,}/u.exec(run.after);
        if (run.changedMs === null || !word) {
          t.skip(names[3], `译文里没有可改的词：${brief(run.after)}`);
          return;
        }
        await host.target.select({ from: word.index, length: word[0].length });
        await host.target.type(`${word[0].slice(0, -1)}y`);
        const edited = await host.target.text();
        await settle();
        await sleep(30_000);
        const added = (await host.app.dictionary()).filter((entry) => !before.includes(entry));
        t.check(
          names[3],
          edited !== run.after && added.length === 0,
          `改后：${brief(edited)}；词典新增：${added.join('、') || '无'}`,
        );
      });
    },
  },
  {
    id: 'U1',
    title: 'Word settlement and refresh',
    async run(t) {
      const { host } = t;
      const names = [
        '10 秒内累计字数增加实际交付字数',
        '10 秒内已用额度增加实际交付字数',
        '无需手动刷新',
      ];
      if (unavailable(t, names, 'app.usage')) return;
      t.note('前提', '须用独占的、仍有实时额度的 Free 测试账户；共用账户的用量会被其他通道改动');
      const before = await host.app.usage();
      if (before.words === null || before.used === null || before.approximate) {
        // A paid plan shows no quota figure, and a large total is abbreviated (6.3K): neither
        // shows an increase of a dozen characters.
        const reason = `首页读不到精确数字（累计字数 ${before.words ?? '—'}${before.approximate ? '，已缩写' : ''}，已用额度 ${before.used ?? '—'}）；须用仍有额度卡的 Free 测试账户`;
        for (const name of names) t.skip(name, reason);
        return;
      }
      await host.target.open();
      const run = await t.voice({ say: '请大家提前准备好本周的进度和风险' });
      const deliveredAt = Date.now();
      const added = run.change?.added ?? difference(run.before, run.after).added;
      if (run.changedMs === null || added.length === 0) {
        for (const name of names) t.fail(name, '口述未写入');
        return;
      }
      if (/[A-Za-z0-9]/u.test(added)) {
        const reason = `交付含数字或拉丁字符，清单只给出汉字与标点的计数规则：${brief(added)}`;
        for (const name of names) t.skip(name, reason);
        return;
      }
      // One Han character counts 1; punctuation counts nothing.
      const expected = [...added].filter((char) => HAN.test(char)).length;
      let lastShortMs = 0;
      let reachedMs = null;
      let now = before;
      while (Date.now() - deliveredAt < 25_000) {
        // The host reads the two screens without pulling to refresh.
        now = await host.app.usage();
        const at = Date.now() - deliveredAt;
        if (now.words - before.words >= expected && now.used - before.used >= expected) {
          reachedMs = at;
          break;
        }
        lastShortMs = at;
        await sleep(500);
      }
      await t.shot('usage');
      const exact = {
        words: now.words - before.words === expected,
        used: now.used - before.used === expected,
      };
      const window = `交付 ${expected} 字；累计字数 +${now.words - before.words}，已用额度 +${now.used - before.used}；刷新落在写入后 ${lastShortMs}～${reachedMs ?? '—'} ms 之间`;
      for (const [name, correct] of [
        [names[0], exact.words],
        [names[1], exact.used],
      ]) {
        if (reachedMs === null || lastShortMs > 10_000 || !correct) t.fail(name, window);
        else if (reachedMs <= 10_000) t.pass(name, window);
        else t.skip(name, `${window}，读取间隔跨过 10 秒界线`);
      }
      t.check(names[2], reachedMs !== null, '两处数字由脚本切换页面读出，未做下拉刷新');
    },
  },
  {
    id: 'L1',
    title: 'Language takes effect at once, one script',
    async run(t) {
      const { host } = t;
      const names = [
        '切到繁体后主 App 无需重启即使用新语言',
        '切到繁体后常驻键盘无需重启即使用新语言',
        '繁体界面下写入的中文字形一致且不混用简繁体',
        '切回简体后主 App 与常驻键盘无需重启即恢复',
        '简体界面下写入的中文字形一致且不混用简繁体',
      ];
      if (unavailable(t, names, 'app.tab', 'app.tap', 'app.labels', 'app.back')) return;
      // Every Han character of the phrase differs between the two scripts except 把.
      const phrase = '请把这个会议记录发给设计团队';
      const simplifiedOnly = /[请这个会议记录发给设计团队]/u;
      const traditionalOnly = /[請這個會議記錄發給設計團隊]/u;
      const openLanguagePicker = async (words) => {
        await tabPages(host, words.TAB_HOME);
        await host.app.tab(words.TAB_ACCOUNT);
        must(await host.app.tap(words.SETTINGS), 'settings row');
        const labels = await host.app.labels();
        must(await host.app.tap(words.INTERFACE_LANGUAGE), 'interface language row');
        await sleep(800);
        return labels;
      };
      // The draft exists before the switch, so the return to it restarts nothing.
      await host.target.open();
      const settings = await openLanguagePicker(TEXT);
      const followed = anyLabel(settings, TEXT.FOLLOW_SYSTEM);
      let traditional = false;
      try {
        must(await host.app.tap(TEXT.TRADITIONAL), 'traditional option');
        traditional = true;
        await sleep(1500);
        const appNow = await host.app.labels();
        await t.shot('app-traditional');
        t.check(
          names[0],
          anyLabel(appNow, TRADITIONAL.INTERFACE_LANGUAGE) ||
            anyLabel(appNow, TRADITIONAL.SETTINGS),
          brief(appNow.join(' | ')),
        );
        // Straight to the external application: neither the app nor the keyboard is restarted.
        await host.target.focus();
        await host.target.select?.('all');
        await host.target.key?.('delete');
        const keyboardNow = await until(() => host.keyboard.has(TRADITIONAL.START), 8);
        t.check(names[1], Boolean(keyboardNow), brief((await host.keyboard.labels()).join(' | ')));
        const before = await host.target.text();
        const run = keyboardNow
          ? await speak(t, { say: phrase, labels: TRADITIONAL, before })
          : null;
        await t.shot('written-traditional');
        const written = run ? run.change.added : '';
        t.check(
          names[2],
          Boolean(run) &&
            run.changedMs !== null &&
            traditionalOnly.test(written) &&
            !simplifiedOnly.test(written),
          brief(written),
        );
      } finally {
        if (traditional) {
          // The restore must happen even when the case failed midway: a second attempt starts
          // from the app's tabs again, and the picker is also tried under Simplified labels in
          // case the first attempt switched the language but failed afterwards.
          let restored = false;
          for (const words of [TRADITIONAL, TRADITIONAL, TEXT]) {
            try {
              await openLanguagePicker(words);
              const option = followed ? words.FOLLOW_SYSTEM : TEXT.SIMPLIFIED;
              if ((await host.app.tap(option))?.ok) {
                restored = true;
                break;
              }
            } catch {
              await host.app.back?.().catch(() => {});
            }
          }
          must({ ok: restored }, 'restore the interface language');
          await sleep(1500);
        }
      }
      const appBack = await host.app.labels();
      await host.target.open();
      const keyboardBack = await until(() => host.keyboard.has(host.labels.START), 8);
      t.check(
        names[3],
        (anyLabel(appBack, TEXT.INTERFACE_LANGUAGE) || anyLabel(appBack, TEXT.SETTINGS)) &&
          Boolean(keyboardBack),
        brief(appBack.join(' | ')),
      );
      const run = await t.voice({ say: phrase });
      await t.shot('written-simplified');
      t.check(
        names[4],
        run.changedMs !== null &&
          simplifiedOnly.test(run.after) &&
          !traditionalOnly.test(run.after),
        brief(run.after),
      );
    },
  },
  {
    id: 'F2',
    title: 'Recording notification and permission',
    platforms: ['android'],
    async run(t) {
      const { host } = t;
      const shade = '宿主契约没有读取和操作通知栏的方法';
      t.skip('口述中仅一条录音通知', shade);
      t.skip('通知栏的停止动作真实结束录音并交付结果', shade);
      t.skip('通知及时撤销', shade);
      t.skip('麦克风指示及时撤销', REAL_MICROPHONE);
      const names = [
        '禁用通知权限后仍正常录音',
        '禁用通知权限后仍正常交付，不因无法显示通知阻断任务',
      ];
      if (unavailable(t, names, 'device.permission')) return;
      await host.device.permission('notifications', 'revoked');
      try {
        await host.target.open();
        const run = await t.voice({ say: JIA });
        await t.shot('without-notifications');
        t.check(names[0], run.recording);
        t.check(
          names[1],
          run.changedMs !== null && run.after.length > run.before.length,
          brief(run.after),
        );
      } finally {
        // The test device had the permission granted before this case (field notes of 2026-12-11).
        await host.device.permission('notifications', 'granted').catch(() => {});
      }
    },
  },
  {
    id: 'R1',
    title: 'Recovery after the app process is killed',
    platforms: ['ios'],
    async run(t) {
      const { host } = t;
      const names = [
        '强杀主 App 后从外部应用发起语音，完成唤起与返回后无需再次点击即可录音',
        '自动返回失败时可按提示手动返回并继续',
        '恢复后第一次口述正常交付',
        '恢复后第二次口述原地录音',
        '手动打开主 App 显示正常首页而非恢复过渡页',
      ];
      if (unavailable(t, names, 'app.kill', 'app.foreground')) return;
      const { START, STOP } = host.labels;
      await host.target.open();
      await host.app.kill();
      await sleep(2000);
      await host.target.focus();
      const audio = host.speech.render(JIA);
      host.speech.load(audio.file);
      const before = await host.target.text();
      // With the app gone the capsule may carry another label; whichever voice button is there starts.
      let started = await host.keyboard.tap(START);
      if (!started.ok) started = await host.keyboard.tap(TEXT.OPEN_APP);
      must(started, 'start after the kill');
      // The app is brought up and the host comes back by itself; no second tap.
      let recording = await until(
        async () => !(await host.app.foreground()) && (await host.keyboard.has(STOP)),
        20,
      );
      if (recording) {
        t.pass(names[0], '未再点按即读到停止提示');
        t.skip(names[1], '本轮自动返回成功；自动返回失败无法由脚本制造');
      } else if (await host.app.foreground()) {
        const prompted = await host.app.has(TEXT.RETURN_MANUALLY);
        await t.shot('manual-return');
        await host.target.focus();
        recording = await until(() => host.keyboard.has(STOP), 10);
        t.fail(names[0], '主 App 未自动返回原应用');
        t.check(
          names[1],
          prompted && Boolean(recording),
          `主 App 提示「${TEXT.RETURN_MANUALLY}」：${prompted}；手动返回后在录音：${Boolean(recording)}`,
        );
      } else {
        t.fail(names[0], '回到原应用后没有开始录音');
        t.skip(names[1], '本轮自动返回成功；自动返回失败无法由脚本制造');
      }
      let firstAfter = before;
      if (recording) {
        await sleep((audio.seconds + 1.2) * 1000);
        await host.keyboard.tap(STOP);
        await until(async () => ((await host.target.text()) !== before ? true : null), 30);
        firstAfter = await host.target.text();
      }
      await t.shot('first');
      t.check(names[2], firstAfter.length > before.length, brief(firstAfter));
      await until(() => host.keyboard.has(START), 8);
      const second = await speak(t, { say: YI, spoken: () => host.app.foreground() });
      await t.shot('second');
      t.check(
        names[3],
        second.recording && second.spoken === false && second.changedMs !== null,
        brief(second.after),
      );
      await host.app.open();
      await sleep(1500);
      await t.shot('app-home');
      t.check(
        names[4],
        (await host.app.has(TEXT.TAB_HOME)) && !(await host.app.has(TEXT.RETURN_MANUALLY)),
        brief((await host.app.labels()).join(' | ')),
      );
    },
  },
  {
    id: 'R5',
    title: 'Offline start and retry',
    async run(t) {
      const { host } = t;
      const names = [
        '断网 15 秒后发起语音，数秒内结束并提示网络不可用',
        '不进入无限整理',
        '不写入',
        '不新增历史',
        '恢复联网 5 秒后发起新口述，正常交付一次',
        '不残留网络错误或旧任务内容',
      ];
      if (unavailable(t, names, 'device.network')) return;
      const { START, STOP } = host.labels;
      const earlier = await history(host);
      await host.target.open();
      await host.target.type('Offline draft. ');
      const draft = await host.target.text();
      const offlineAudio = host.speech.render(YI);
      host.speech.load(offlineAudio.file);
      try {
        await host.device.network('offline');
        await sleep(15_000);
        must(await host.keyboard.tap(START), 'start offline');
        const pressedAt = Date.now();
        const seen = [];
        let endedMs = null;
        let noticedMs = null;
        while (Date.now() - pressedAt < 10_000) {
          const labels = await host.keyboard.labels();
          const at = Date.now() - pressedAt;
          seen.push({ at, labels });
          if (noticedMs === null && labels.some((label) => NETWORK_NOTICE.test(label))) {
            noticedMs = at;
          }
          if (
            anyLabel(labels, START) &&
            !anyLabel(labels, STOP) &&
            !anyLabel(labels, TEXT.REFINING)
          ) {
            endedMs = at;
            if (noticedMs !== null) break;
          }
          await sleep(300);
        }
        await t.shot('offline');
        t.evidence('offline-labels.json', seen);
        t.check(
          names[0],
          endedMs !== null && noticedMs !== null,
          `回到待命：${endedMs ?? '—'} ms；网络提示：${noticedMs ?? '—'} ms`,
        );
        // A task still running after 10 seconds is stopped by hand so the device is left usable.
        if (await host.keyboard.has(STOP)) await host.keyboard.tap(STOP);
        const idle = await until(
          async () => {
            const labels = await host.keyboard.labels();
            return anyLabel(labels, START) && !anyLabel(labels, TEXT.REFINING);
          },
          20,
          1000,
        );
        t.check(names[1], endedMs !== null && Boolean(idle), '10 秒内回到待命且不停在「正在整理」');
        const offlineDraft = await host.target.text();
        t.check(names[2], offlineDraft === draft, brief(offlineDraft));
        const later = await history(host);
        t.check(
          names[3],
          newEntries(earlier, later) === 0,
          `历史最新一条：${brief(later[0] ?? '')}`,
        );
        await host.device.network('online');
        await sleep(5000);
        await host.target.focus();
        const run = await t.voice({ say: JIA });
        const labels = await host.keyboard.labels();
        await t.shot('online');
        const added = difference(run.before, run.after).added;
        t.check(
          names[4],
          run.recording &&
            run.changedMs !== null &&
            added.length > 0 &&
            (await stays(host.target.text, run.after, 8)),
          brief(run.after),
        );
        t.check(
          names[5],
          !labels.some((label) => NETWORK_NOTICE.test(label)) && !sharesRun(added, YI),
          `键盘：${brief(labels.join(' | '))}；写入：${brief(added)}`,
        );
      } finally {
        await host.device.network('online').catch(() => {});
      }
    },
  },
  {
    id: 'R6',
    title: 'Short network loss and task isolation',
    async run(t) {
      const { host } = t;
      const names = [
        '口述中断网 3 秒再恢复并继续说话，恢复后 20 秒内完成交付或明确失败并保存已识别内容到历史',
        '不重复写入',
        '释放麦克风',
        '短断网任务结束后立即再次口述，新任务只交付自己的内容，不夹带上一次结果',
      ];
      if (unavailable(t, names, 'device.network')) return;
      const firstPart = '第一句话在断网之前说完';
      const secondPart = '第二句话在恢复之后接着说';
      const opening = host.speech.render(firstPart);
      // The pause covers the 3 seconds without a network; the second sentence follows the recovery.
      const file = joinSpeech(host, [firstPart, 4, secondPart]);
      const earlier = await history(host);
      await host.target.open();
      try {
        const run = await speak(t, {
          file,
          midway: {
            after: opening.seconds + 0.3,
            run: async () => {
              await host.device.network('offline');
              await sleep(3000);
              await host.device.network('online');
              return Date.now();
            },
          },
          wait: 25,
        });
        const recoveredAt = run.midway;
        const labels = await host.keyboard.labels();
        await t.shot('after-short-loss');
        const sinceRecovery =
          run.changedMs === null ? null : run.stoppedAt + run.changedMs - recoveredAt;
        const later = await history(host);
        await host.target.focus();
        const [saved = ''] = later;
        const added = run.change.added;
        const failedOpenly =
          run.changedMs === null &&
          labels.some((label) => FAILURE_NOTICE.test(label)) &&
          newEntries(earlier, later) === 1 &&
          saved.length > 0;
        t.check('录音已开始', run.recording);
        if (run.changedMs !== null) {
          t.check(
            names[0],
            added.length > 0 && sinceRecovery <= 20_000,
            `恢复后 ${sinceRecovery} ms 写入：${brief(added)}`,
          );
        } else {
          t.check(
            names[0],
            failedOpenly,
            `未写入；键盘：${brief(labels.join(' | '))}；历史最新一条：${brief(saved)}`,
          );
        }
        const settled = await host.target.text();
        t.check(
          names[1],
          (run.changedMs === null || occurrences(settled, added) === 1) &&
            (await stays(host.target.text, settled, 8)) &&
            newEntries(earlier, later) <= 1,
          brief(settled),
        );
        t.skip(names[2], REAL_MICROPHONE);
        const next = await t.voice({ say: BING });
        const fresh = difference(next.before, next.after).added;
        t.check(
          names[3],
          next.recording &&
            next.changedMs !== null &&
            fresh.length > 0 &&
            !sharesRun(fresh, firstPart) &&
            !sharesRun(fresh, secondPart),
          brief(fresh),
        );
      } finally {
        await host.device.network('online').catch(() => {});
      }
    },
  },
  {
    id: 'R7',
    title: 'Network loss while refining',
    async run(t) {
      const { host } = t;
      const names = [
        '停止录音时断网 15 秒后恢复，恢复后 30 秒内结束整理',
        '已说内容写入或保存在历史，不丢失内容',
        '不迟到二次写入',
        '历史只新增一条',
      ];
      if (unavailable(t, names, 'device.network')) return;
      const { START } = host.labels;
      const earlier = await history(host);
      await host.target.open();
      const before = await host.target.text();
      try {
        const run = await speak(t, {
          say: '整理阶段断网也不能丢内容',
          stop: async () => {
            await host.device.network('offline');
            await host.keyboard.tap(host.labels.STOP);
          },
          wait: 15,
        });
        await host.device.network('online');
        const recoveredAt = Date.now();
        const ended = await until(
          async () => {
            const labels = await host.keyboard.labels();
            return anyLabel(labels, START) && !anyLabel(labels, TEXT.REFINING)
              ? Date.now() - recoveredAt
              : null;
          },
          30,
          500,
        );
        await t.shot('after-recovery');
        t.check('录音已开始', run.recording);
        t.check(
          names[0],
          ended !== null && ended !== undefined,
          `恢复后 ${ended ?? '—'} ms 回到待命`,
        );
        const settled = await host.target.text();
        const added = difference(before, settled).added;
        // A late second write would show up within the next seconds.
        const stable = await stays(host.target.text, settled, 25);
        const later = await history(host);
        const [saved = ''] = later;
        const count = newEntries(earlier, later);
        t.check(
          names[1],
          added.length > 0 || (count === 1 && saved.length > 0),
          added.length > 0 ? `已写入：${brief(added)}` : `未写入，历史最新一条：${brief(saved)}`,
        );
        t.check(
          names[2],
          stable && occurrences(settled, added) <= 1,
          `恢复后 25 秒内草稿：${brief(settled)}`,
        );
        t.check(names[3], count === 1, `新增 ${count} 条；最新一条：${brief(saved)}`);
      } finally {
        await host.device.network('online').catch(() => {});
      }
    },
  },
  {
    id: 'R8',
    title: 'The session survives an offline restart',
    async run(t) {
      const { host } = t;
      const names = [
        '离线重启并保持断网 3 分钟，历史始终可见',
        '词典始终可见',
        '当前账户始终可见，不要求重登',
        '不弹错误',
        '恢复联网后统计刷新',
        '恢复联网后可正常口述',
      ];
      if (unavailable(t, names, 'device.network', 'app.kill', 'app.tab', 'app.labels')) return;
      const canReadDictionary = !lack(host, 'app.dictionary');
      const account = async () => {
        await tabPages(host);
        await host.app.tab(TEXT.TAB_ACCOUNT);
        await sleep(800);
        return host.app.labels();
      };
      // The account row's label also carries the plan ("dev@df.test, Free"); compare the address.
      const emailOf = (labels) =>
        labels.map((label) => /[^\s,，]+@[^\s,，]+\.[^\s,，]+/u.exec(label)?.[0]).find(Boolean) ??
        null;
      const historyBefore = await history(host);
      const dictionaryBefore = canReadDictionary ? await host.app.dictionary() : [];
      const email = emailOf(await account());
      const rounds = [];
      try {
        await host.device.network('offline');
        await host.app.kill();
        await sleep(2000);
        await host.app.open();
        const startedAt = Date.now();
        await sleep(4000);
        while (Date.now() - startedAt < 180_000) {
          const round = { at: Math.round((Date.now() - startedAt) / 1000) };
          const shownHistory = await history(host);
          round.history =
            JSON.stringify(shownHistory) === JSON.stringify(historyBefore) &&
            historyBefore.length > 0;
          if (!round.history) round.historyRows = shownHistory;
          if (canReadDictionary) {
            const words = await host.app.dictionary();
            round.dictionary = JSON.stringify(words) === JSON.stringify(dictionaryBefore);
            if (!round.dictionary) round.dictionaryWords = words;
          }
          const labels = await account();
          round.account = email !== null && emailOf(labels) === email;
          // UNVERIFIED: an error dialog or a sign-in page would carry one of these words; the
          // offline home page's own note ("统计会在联网后更新") carries none of them.
          round.alerts = labels.filter((label) =>
            /错误|出错|失败|重新登录|登录未完成/u.test(label),
          );
          rounds.push(round);
          await sleep(20_000);
        }
        await t.shot('offline-3-minutes');
        t.evidence('offline-rounds.json', rounds);
        const every = (key) => rounds.length > 0 && rounds.every((round) => round[key]);
        t.evidence('dictionary-before.json', dictionaryBefore);
        t.evidence('history-before.json', historyBefore);
        t.check(names[0], every('history'), `离线 ${rounds.length} 轮读取`);
        if (canReadDictionary) {
          t.check(names[1], every('dictionary'), `词典 ${dictionaryBefore.length} 条`);
        } else {
          t.skip(names[1], lack(host, 'app.dictionary'));
        }
        t.check(names[2], every('account'), `账户：${email ?? '未读到'}`);
        const alerts = [...new Set(rounds.flatMap((round) => round.alerts))];
        t.check(names[3], alerts.length === 0, alerts.join(' | '));
        await host.device.network('online');
        if (lack(host, 'app.usage')) {
          t.skip(names[4], lack(host, 'app.usage'));
        } else {
          // The host's usage numbers are finite only once the statistics are back on screen.
          const shown = async () => {
            const usage = await host.app.usage().catch(() => null);
            // A plan without a quota shows no quota figure; the word total is then enough.
            return Boolean(
              usage &&
              Number.isFinite(usage.words) &&
              (Number.isFinite(usage.used) || usage.limit === null),
            );
          };
          // The hosts cut only the app's path to the backend, so the phone never changes network
          // and the app never leaves the screen. A person turning the network back on does it in
          // the system settings, which sends the app to the background and back: the app reloads
          // its statistics on that return (AppProvider), not on a network change.
          const inPlace = await until(shown, 30, 3000);
          let refreshed = inPlace;
          if (!inPlace && typeof host.device.home === 'function') {
            await host.device.home();
            await sleep(3000);
            await host.app.open();
            refreshed = await until(shown, 60, 3000);
          }
          await t.shot('online');
          t.check(
            names[4],
            Boolean(refreshed),
            inPlace
              ? '恢复联网后 30 秒内原地读到统计数字'
              : refreshed
                ? '原地 30 秒未刷新；回桌面再回到 App（如同在系统设置里开网后返回）后 60 秒内读到统计数字'
                : '原地 30 秒未刷新；回桌面再回到 App 后 60 秒内仍未读到统计数字',
          );
        }
        await host.target.open();
        const run = await t.voice({ say: JIA });
        t.check(names[5], run.recording && run.changedMs !== null, brief(run.after));
      } finally {
        await host.device.network('online').catch(() => {});
      }
    },
  },
  {
    id: 'R9',
    title: 'Microphone permission revoked and granted again',
    platforms: ['android'],
    async run(t) {
      const { host } = t;
      const names = [
        '撤销麦克风权限后从键盘发起语音，不录音',
        '提示并打开主 App 处理授权',
        '授权后自动恢复首页',
        '返回原应用可直接重试语音',
      ];
      if (unavailable(t, names, 'device.permission', 'app.foreground')) return;
      const { START, STOP } = host.labels;
      await host.target.open();
      const before = await host.target.text();
      host.speech.load(host.speech.render(YI).file);
      await host.device.permission('microphone', 'revoked');
      try {
        await sleep(1500);
        const started = await host.keyboard.tap(START);
        const seen = [];
        let opened = false;
        let viaAction = false;
        let offeredAt = null;
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline && !opened) {
          const now = await host.keyboard.labels();
          seen.push(...now);
          opened = await host.app.foreground();
          if (!opened && anyLabel(now, TEXT.OPEN_APP)) {
            offeredAt ??= Date.now();
            // The prompt's open action is short-lived: when the app has not come up on its own
            // within 2 seconds of the offer, take the offer while it is on screen.
            if (Date.now() - offeredAt >= 2000 && (await host.keyboard.tap(TEXT.OPEN_APP)).ok) {
              viaAction = true;
              opened = Boolean(await until(() => host.app.foreground(), 6));
              break;
            }
          }
          await sleep(300);
        }
        if (!opened && !viaAction && (await host.keyboard.tap(TEXT.OPEN_APP)).ok) {
          viaAction = true;
          opened = Boolean(await until(() => host.app.foreground(), 6));
        }
        await t.shot('permission-needed');
        const appLabels = opened ? await host.app.labels() : [];
        const prompted = anyLabel([...seen, ...appLabels], TEXT.MICROPHONE_PERMISSION);
        t.check(
          names[0],
          started.ok &&
            !seen.some((label) => label.includes(STOP)) &&
            (await host.target.text()) === before,
          brief([...new Set(seen)].join(' | ')),
        );
        t.check(
          names[1],
          prompted && opened,
          `${viaAction ? `经键盘的「${TEXT.OPEN_APP}」打开` : opened ? '自动打开' : '未打开'}；提示：${prompted}`,
        );
        // The grant comes from outside the app, as a user's "allow" in the system dialog would.
        await host.device.permission('microphone', 'granted');
        const home = await until(() => host.app.has(TEXT.TAB_HOME), 8);
        await t.shot('home-restored');
        t.check(names[2], opened && Boolean(home), brief((await host.app.labels()).join(' | ')));
        await host.target.focus();
        const run = await t.voice({ say: JIA });
        t.check(names[3], run.recording && run.changedMs !== null, brief(run.after));
        t.note('范围', '系统权限弹窗与真实收音由真实麦克风冒烟判定；本用例的授权经系统命令完成');
      } finally {
        await host.device.permission('microphone', 'granted').catch(() => {});
      }
    },
  },
  {
    id: 'R10',
    title: 'Dictation after the app is swiped away',
    platforms: ['android'],
    async run(t) {
      const { host } = t;
      const names = ['划掉主 App 后无需跳转主 App', '仍可原地录音', '完整交付'];
      if (unavailable(t, names, 'app.swipeAway')) return;
      const canSeeFront = !lack(host, 'app.foreground');
      await host.app.open();
      await sleep(1500);
      await host.target.open();
      await host.app.swipeAway();
      await sleep(2000);
      await host.target.focus();
      const run = await speak(t, {
        say: JIA,
        spoken: () => (canSeeFront ? host.app.foreground() : null),
      });
      await t.shot('delivered');
      if (canSeeFront) {
        t.check(names[0], run.spoken === false && !(await host.app.foreground()));
      } else {
        t.skip(names[0], lack(host, 'app.foreground'));
      }
      t.check(names[1], run.recording);
      const added = run.change.added;
      const [latest = ''] = await history(host, 1);
      t.check(
        names[2],
        run.changedMs !== null && added.length > 0 && latest === added,
        `写入：${brief(added)}；历史最新一条：${brief(latest)}`,
      );
    },
  },
  {
    id: 'D19',
    title: 'Nine-minute dictation delivered in full',
    async run(t) {
      const { host } = t;
      t.note('前提', '设备须在 10 分钟内不自动锁屏；本机历史保留须为开启');
      const earlier = await history(host);
      await host.target.open();
      const written = await fullLengthTask(t, {
        start: () => host.keyboard.tap(host.labels.START),
      });
      const later = await history(host);
      const [latest = ''] = later;
      t.check(
        '历史只新增一条口述记录，正文与实际写入逐字一致',
        written !== null && newEntries(earlier, later) === 1 && latest === written,
        `新增 ${newEntries(earlier, later)} 条；最新一条：${brief(latest)}`,
      );
      const text = written ?? '';
      t.check(
        '开头、中段与自动停录前安排的内容均在结果中',
        Object.values(MARKERS).every((marker) => text.includes(marker.word)),
        Object.values(MARKERS)
          .map((marker) => `${marker.word}：${text.includes(marker.word)}`)
          .join('，'),
      );
    },
  },
  {
    id: 'C13',
    title: 'Nine-minute translation delivered in full',
    async run(t) {
      const { host } = t;
      const names = [
        '08:00 出现剩余时间预警',
        '08:50 移动端开始逐秒倒数',
        '09:00 自动停止录音',
        '无错误提示',
        '整理完成后目标草稿只写入一次译文',
        '全文使用所选目标语言',
        '历史只新增一条翻译记录，正文与实际写入逐字一致',
      ];
      if (unavailable(t, names, 'keyboard.hold', ...SETTINGS_CAPABILITIES)) return;
      t.note('前提', '设备须在 10 分钟内不自动锁屏；本机历史保留须为开启');
      // The corpus is Chinese; English is the different target language.
      await withTargets(t, [ENGLISH], async () => {
        const earlier = await history(host);
        await host.target.open();
        const written = await fullLengthTask(t, {
          start: holdTo(host, host.labels.START, ENGLISH.block),
        });
        t.check(names[5], written !== null && isEnglish(written), brief(written ?? ''));
        const later = await history(host);
        const [latest = ''] = later;
        t.check(
          names[6],
          written !== null && newEntries(earlier, later) === 1 && latest === written,
          `新增 ${newEntries(earlier, later)} 条；最新一条：${brief(latest)}`,
        );
      });
    },
  },
];

/** Helpers the other shared case modules build on. */
export {
  CHAT_HOST,
  ENGLISH,
  JAPANESE,
  REAL_MICROPHONE,
  compact,
  difference,
  history,
  holdTo,
  isChinese,
  isEnglish,
  lack,
  must,
  newEntries,
  occurrences,
  speak,
  stays,
  tabPages,
  unavailable,
  until,
  withTargets,
};
