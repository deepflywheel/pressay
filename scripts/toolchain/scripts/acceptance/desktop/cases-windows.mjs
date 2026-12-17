/**
 * Desktop acceptance cases that operate the candidate's own windows: onboarding, the translation
 * target chooser, the shortcut recorder, and the hub's dictionary, history, quota and language
 * settings.
 *
 * Windows are driven through `host.ui` (visible text, accessible names, test ids), global keys are
 * synthetic, and verdicts are cross-checked against the bridge and the diagnostic log. Selectors
 * and visible texts come from the renderer sources and the zh-CN catalog; the test account's
 * interface language is Simplified Chinese. Anything that could not be grounded in the sources is
 * marked `UNVERIFIED`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { brief } from '../report.mjs';
import { sleep } from './host-shared.mjs';

const HUB = 'hub.html';
const ONBOARDING = 'onboarding.html';
const TRANSLATION = 'translation.html';
const CAPSULE = 'capsule.html';

const TERMINAL_EVENTS = new Set([
  'voice.delivery.completed',
  'voice.delivery.aborted',
  'voice.run.failed',
  'voice.run.cancelled',
  'voice.run.empty',
  'voice.run.discarded',
  'voice.run.aborted',
]);

const HAN = /\p{Script=Han}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const latinShare = (text) => {
  const letters = [...text].filter((char) => /\p{L}/u.test(char));
  return letters.length === 0
    ? 0
    : letters.filter((char) => /[A-Za-z]/u.test(char)).length / letters.length;
};
const occurrences = (text, part) => (part ? text.split(part).length - 1 : 0);
const sameSet = (left, right) =>
  Array.isArray(left) &&
  Array.isArray(right) &&
  left.length === right.length &&
  left.every((item) => right.includes(item));

const MEETING = '今天下午三点在二号会议室开项目周会';
const NOTES = '会后把纪要发到项目群里';
const ARRIVAL = '我周五下午三点到，停留十分钟';
const NOTICE = '写一句请同事周五下午三点参加项目会的通知';
/** Rich in characters whose Simplified and Traditional forms differ; see GLYPH_PAIRS. */
const GLYPH_PHRASE = '这个会议讨论开发计划和测试问题';
const ENGLISH_PHRASE = 'Please send the weekly report to the team before Friday afternoon.';
/** 駅, 図 and 読 are Japanese forms that differ from both Chinese scripts. */
const JAPANESE_PHRASE = '駅の近くの図書館で本を読みます。';
const JAPANESE_FORMS = /[駅図読]/u;
const CHINESE_FORMS_OF_JAPANESE = /[驿驛图圖读讀]/u;

/** Simplified form first, Traditional form second. */
const GLYPH_PAIRS = [
  ['这', '這'],
  ['个', '個'],
  ['会', '會'],
  ['议', '議'],
  ['讨', '討'],
  ['论', '論'],
  ['开', '開'],
  ['发', '發'],
  ['计', '計'],
  ['划', '劃'],
  ['画', '畫'],
  ['测', '測'],
  ['试', '試'],
  ['问', '問'],
  ['题', '題'],
];
const glyphs = (text) => ({
  simplified: GLYPH_PAIRS.filter(([simplified]) => text.includes(simplified)).length,
  traditional: GLYPH_PAIRS.filter(([, traditional]) => text.includes(traditional)).length,
});
const glyphsFollow = (text, locale) => {
  const { simplified, traditional } = glyphs(text);
  return locale === 'zh-TW'
    ? traditional >= 3 && simplified === 0
    : simplified >= 3 && traditional === 0;
};
const glyphDetail = (text) => {
  const { simplified, traditional } = glyphs(text);
  return `简体特征字 ${simplified} 个，繁体特征字 ${traditional} 个：${brief(text)}`;
};

// --- bridge and window helpers -------------------------------------------------------------------

/**
 * A window that is open right now. `host.bridge` falls back to the first debuggable page when the
 * named one is missing, so calls that act on "this window" must name one that exists. Every
 * window shares the same preload (main/windows/window-manager.ts).
 */
async function anyPage(host) {
  const open = await host.ui.windows();
  return [HUB, ONBOARDING, CAPSULE].find((page) => open.includes(page)) ?? HUB;
}
const call = async (host, expression) => host.bridge(expression, await anyPage(host));
const readSettings = (host) => call(host, 'window.pressay.settings.get()');
const updateSettings = (host, patch) =>
  call(host, `window.pressay.settings.update(${JSON.stringify(patch)})`);
const voiceState = (host) => call(host, 'window.pressay.voice.getState()');
const authState = (host) => call(host, 'window.pressay.auth.getState()');
const historyList = (host, limit = 200) => call(host, `window.pressay.history.list(${limit})`);
const dictionaryActive = async (host) =>
  (await call(host, 'window.pressay.dictionary.list()')).filter((entry) => !entry.deletedAt);

async function removeHistorySince(host, since) {
  for (const entry of await historyList(host)) {
    if (Date.parse(entry.createdAt) >= since) {
      await call(host, `window.pressay.history.remove(${JSON.stringify(entry.id)})`).catch(
        () => {},
      );
    }
  }
}

async function openHub(host, route = '/home') {
  await call(host, `window.pressay.windows.openHub(${JSON.stringify(route)})`);
  if (!(await host.ui.waitWindow(HUB, 10))) throw new Error('the hub window did not open');
  await sleep(600);
}

/** Samples the voice run state for `ms`; a confirmed sample means a task really started. */
async function watchVoice(host, ms) {
  const samples = [];
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    samples.push(await voiceState(host).catch(() => null));
    await sleep(150);
  }
  return samples.filter(Boolean);
}
const startedIn = (samples) => samples.find((state) => state.confirmed && state.phase !== 'idle');

async function settleVoice(host) {
  const state = await voiceState(host).catch(() => null);
  if (state && state.phase !== 'idle') {
    // Esc is sent only while a task is live; a finished task returns to idle on its own, and a
    // stray Esc would land in the target application.
    if (['preparing', 'sustained', 'refining'].includes(state.phase)) host.keys.escape();
    await host.ui.wait(async () => (await voiceState(host)).phase === 'idle', 8);
  }
  host.keys.release();
}

async function waitTerminal(host, mark, seconds) {
  const deadline = Date.now() + seconds * 1000;
  let events = [];
  while (Date.now() < deadline) {
    await sleep(200);
    events = host.log.since(mark);
    if (events.some((event) => TERMINAL_EVENTS.has(event.name))) break;
  }
  await sleep(900);
  return host.log.since(mark);
}

// --- synthetic keys --------------------------------------------------------------------------------

/**
 * Host-tool key names for the product's shortcut key names (shared/shortcuts.ts). macOS letters
 * and Space are virtual key codes (`kNN`); a generic modifier is pressed on its left side.
 */
const KEY_TOKENS = {
  darwin: {
    Fn: 'fn',
    Option: 'lopt',
    LeftOption: 'lopt',
    RightOption: 'ropt',
    Shift: 'lshift',
    LeftShift: 'lshift',
    RightShift: 'rshift',
    Control: 'lctrl',
    LeftControl: 'lctrl',
    RightControl: 'rctrl',
    Command: 'lcmd',
    LeftCommand: 'lcmd',
    RightCommand: 'rcmd',
    Space: 'k49',
    J: 'k38',
    K: 'k40',
    F9: 'k101',
    F10: 'k109',
  },
  win32: {
    Alt: 'lalt',
    LeftAlt: 'lalt',
    RightAlt: 'ralt',
    Shift: 'lshift',
    LeftShift: 'lshift',
    RightShift: 'rshift',
    Control: 'lctrl',
    LeftControl: 'lctrl',
    RightControl: 'rctrl',
    Space: 'space',
    J: 'j',
    K: 'k',
  },
};
const tokens = (binding) =>
  binding.map((key) => {
    const token = KEY_TOKENS[process.platform]?.[key];
    if (!token) throw new Error(`no host-tool key for shortcut key ${key} on ${process.platform}`);
    return token;
  });
const press = (keys, gap = 50) => keys.flatMap((key) => [{ down: key }, { wait: gap }]);
const release = (keys, gap = 40) => keys.flatMap((key) => [{ up: key }, { wait: gap }]);
/** Presses the keys in order, holds, and releases them in reverse, like a hand does. */
const chord = (keys, hold = 80) => [
  ...press(keys),
  { wait: hold },
  ...release([...keys].reverse()),
];

/**
 * The acceptance voice shortcut for D16. A leaked key must be visible in the editor: on macOS
 * Option+K types "˚", on Windows Shift+K types "K".
 * UNVERIFIED: that neither combination is occupied on the test machine; the recorder reports it
 * and the case then stops with that message.
 */
const REPLACEMENT_SHORTCUT = {
  darwin: ['LeftOption', 'K'],
  win32: ['RightShift', 'K'],
};
/** Modifiers to try as the unrelated key, least disruptive first for each platform. */
const UNRELATED_KEYS = {
  darwin: ['LeftControl', 'LeftShift', 'RightControl'],
  // Left Ctrl + right Alt is AltGr on Windows; prefer Shift there.
  win32: ['LeftShift', 'RightControl', 'LeftControl'],
};
const keyFamily = (key) => key.replace(/^(Left|Right)/u, '');

// --- onboarding ------------------------------------------------------------------------------------

/** Mirror of ONBOARDING_STEP_KEYS (shared/onboarding-flow.ts, flow version 4); checked on open. */
const ONBOARDING_STEP_KEYS = [
  'permissions',
  'microphone',
  'languages',
  'dictation-intro',
  'shortcut',
  'practice-fillers',
  'practice-correction',
  'practice-structure',
  'translation-intro',
  'translation-shortcut',
  'translation-settings',
  'practice-translate',
  'command-intro',
  'command-shortcut',
  'practice-rewrite',
  'practice-create',
  'survey-source',
  'survey-role',
  'survey-industry',
];
const YES_CONTINUE = '是的，继续';
const CONTINUE = '继续';
const SKIP_PRACTICE = { selector: '[data-testid="onboarding-skip-practice"]' };
const CONTINUE_PRACTICE = { selector: '[data-testid="onboarding-continue-practice"]' };
const PRACTICE_FIELD = '[data-testid="onboarding-practice-field"]';
const PRACTICES = [
  { key: 'practice-fillers', mode: 'dictation', title: '口述练习一' },
  { key: 'practice-correction', mode: 'dictation', title: '口述练习二' },
  { key: 'practice-structure', mode: 'dictation', title: '口述练习三' },
  { key: 'practice-translate', mode: 'translation', title: '翻译练习' },
  { key: 'practice-rewrite', mode: 'command', title: '改写练习' },
  { key: 'practice-create', mode: 'command', title: '写作练习' },
];
const MODE_KEY = { dictation: 'voice', translation: 'translate', command: 'command' };

async function onboardingStep(host) {
  if (!(await host.ui.isOpen(ONBOARDING))) return null;
  return host
    .bridge(
      `document.querySelector('[data-onboarding-step]')?.getAttribute('data-onboarding-step') ?? null`,
      ONBOARDING,
    )
    .catch(() => null);
}

async function closeOnboarding(host) {
  if (!(await host.ui.isOpen(ONBOARDING))) return;
  // Not awaited inside the page: the reply would go to a window that no longer exists.
  await host.bridge('(window.pressay.windows.closeSelf(), true)', ONBOARDING).catch(() => {});
  await host.ui.wait(async () => !(await host.ui.isOpen(ONBOARDING)), 5);
}

/** Brings the onboarding window to the front; shortcut checks and practices need its focus. */
async function focusOnboarding(host) {
  await call(host, 'window.pressay.windows.openOnboarding()');
  await sleep(500);
  return host.bridge('document.hasFocus()', ONBOARDING).catch(() => false);
}

/**
 * Reopens onboarding on one step for an account that already finished it, the same way the
 * product's own end-to-end tests do: the device progress, then `windows.openOnboarding()`. The
 * progress belongs to the signed-in account, so the owner is written with it.
 */
async function openOnboardingAt(host, key, preferences) {
  await closeOnboarding(host);
  const auth = await authState(host);
  await updateSettings(host, {
    device: {
      onboardingStep: ONBOARDING_STEP_KEYS.indexOf(key),
      onboardingOwnerId: auth.user?.id ?? null,
    },
    ...(preferences ? { preferences } : {}),
  });
  await sleep(300);
  await call(host, 'window.pressay.windows.openOnboarding()');
  const shown = await host.ui.wait(async () => (await onboardingStep(host)) === key, 15);
  if (!shown) {
    throw new Error(`onboarding did not open on ${key}; it shows ${await onboardingStep(host)}`);
  }
  await sleep(700);
}

async function onboardingSnapshot(host) {
  const settings = await readSettings(host);
  return {
    onboardingStep: settings.device.onboardingStep,
    onboardingOwnerId: settings.device.onboardingOwnerId,
    onboardingCompleted: settings.preferences.onboardingCompleted,
    spokenLanguages: settings.preferences.spokenLanguages,
    translationLanguages: settings.preferences.translationLanguages,
    lastTranslationLanguage: settings.preferences.lastTranslationLanguage,
  };
}

async function restoreOnboarding(host, snapshot) {
  if (!host.running()) await host.launch();
  await settleVoice(host).catch(() => {});
  await closeOnboarding(host);
  await updateSettings(host, {
    device: {
      onboardingStep: snapshot.onboardingStep,
      onboardingOwnerId: snapshot.onboardingOwnerId,
    },
    preferences: {
      onboardingCompleted: snapshot.onboardingCompleted,
      spokenLanguages: snapshot.spokenLanguages,
      translationLanguages: snapshot.translationLanguages,
      lastTranslationLanguage: snapshot.lastTranslationLanguage,
    },
  });
  await sleep(800);
  // With onboarding pending the hub entrance opens onboarding instead; only reopen when done.
  if (snapshot.onboardingCompleted) await openHub(host).catch(() => {});
}

const microphoneStatus = (host) =>
  host
    .bridge(
      `document.querySelector('[data-onboarding-step="microphone"] [role="status"]')?.innerText ?? ''`,
      ONBOARDING,
    )
    .catch(() => '');

/** Walks the pages between two practices: transition pages, shortcut checks, translation targets. */
async function walkTo(t, target) {
  const { host } = t;
  for (let hop = 0; hop < 8; hop += 1) {
    const step = await onboardingStep(host);
    if (step === target) return;
    if (step === 'shortcut' || step?.endsWith('-shortcut')) {
      const mode =
        step === 'shortcut'
          ? 'dictation'
          : step === 'translation-shortcut'
            ? 'translation'
            : 'command';
      await focusOnboarding(host);
      host.keys[MODE_KEY[mode]]();
      const ready = await host.ui.wait(async () => {
        const state = await host.ui.state(ONBOARDING, YES_CONTINUE);
        return state && !state.disabled;
      }, 5);
      await settleVoice(host);
      if (!ready) throw new Error(`the ${step} page did not accept the ${mode} shortcut`);
      await host.ui.click(ONBOARDING, YES_CONTINUE);
    } else if (step?.endsWith('-intro') || step === 'translation-settings') {
      await host.ui.click(ONBOARDING, CONTINUE);
    } else {
      throw new Error(`cannot walk from onboarding step ${step} to ${target}`);
    }
    await host.ui.wait(async () => (await onboardingStep(host)) !== step, 5);
  }
  throw new Error(`onboarding did not reach ${target}`);
}

const practiceFieldValue = (host) =>
  host.bridge(
    `document.querySelector(${JSON.stringify(PRACTICE_FIELD)})?.value ?? null`,
    ONBOARDING,
  );
const practiceActionTop = (host) =>
  host.bridge(
    `(() => { const action = document.querySelectorAll('.onboarding-practice-action'); return action.length === 1 ? Math.round(action[0].getBoundingClientRect().top) : null; })()`,
    ONBOARDING,
  );
/**
 * Selects the whole practice draft. The rewrite page shows its instruction only once a selection
 * exists; the selection is made in the page because the host has no select-all key.
 */
const selectPracticeDraft = (host) =>
  host.bridge(
    `(() => { const field = document.querySelector(${JSON.stringify(PRACTICE_FIELD)}); if (!field) return false; field.focus(); field.select(); return true; })()`,
    ONBOARDING,
  );
const practiceSample = (host) =>
  host.bridge(
    `document.querySelector('[data-testid="onboarding-practice-guide"] blockquote [data-user-content]')?.textContent ?? null`,
    ONBOARDING,
  );

/**
 * One practice page: speaks the sample the page shows with the page's mode, stops with the voice
 * key, and waits for 「继续」 to replace 「跳过」. A failed first attempt is retried once; both
 * attempts are kept in `rows`.
 */
async function runPractice(t, practice, rows) {
  const { host } = t;
  const name = practice.title;
  await focusOnboarding(host);
  if (practice.key === 'practice-rewrite') {
    await selectPracticeDraft(host);
    await sleep(500);
  }
  const sample = await host.ui.wait(() => practiceSample(host), 5);
  if (!sample) {
    t.fail(`${name}：使用对应模式得到结果`, '页面没有给出练习语料');
    return false;
  }
  const skipShown = await host.ui.exists(ONBOARDING, SKIP_PRACTICE);
  const topBefore = await practiceActionTop(host);
  const before = await practiceFieldValue(host);
  let first = null;
  let last = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await focusOnboarding(host);
    if (practice.key === 'practice-rewrite') {
      await selectPracticeDraft(host);
      await sleep(400);
    }
    const seconds = host.speech.say(sample);
    host.keys.release();
    const mark = host.log.mark();
    host.keys[MODE_KEY[practice.mode]]();
    await sleep((seconds + 0.9) * 1000);
    host.keys.voice();
    const stoppedAt = Date.now();
    const done = await host.ui.wait(() => host.ui.exists(ONBOARDING, CONTINUE_PRACTICE), 25, 200);
    last = {
      practice: practice.key,
      attempt,
      ok: Boolean(done),
      seconds: done ? Math.round((Date.now() - stoppedAt) / 100) / 10 : null,
      events: host.log
        .since(mark)
        .map((event) => event.name)
        .filter(
          (eventName) =>
            eventName.startsWith('voice.run') || eventName.startsWith('voice.delivery'),
        ),
    };
    rows.push(last);
    first ??= last;
    host.keys.release();
    if (done) break;
    await settleVoice(host);
    await sleep(1500);
  }
  const retry = last !== first ? `；重测${last.ok ? ` ${last.seconds} 秒` : '仍无结果'}` : '';
  t.check(
    `${name}：停止后 20 秒内得到结果`,
    first.ok && first.seconds <= 20,
    `${first.ok ? `首测 ${first.seconds} 秒` : '首测 25 秒内无结果'}${retry}`,
  );
  if (!last.ok) {
    t.fail(`${name}：结果写入后原位显示「继续」`, '没有得到结果');
    return false;
  }
  const after = await practiceFieldValue(host);
  const topAfter = await practiceActionTop(host);
  t.check(
    `${name}：使用对应模式得到结果并写入`,
    typeof after === 'string' && after.trim().length > 0 && after !== before,
    brief(after ?? ''),
  );
  t.check(
    `${name}：结果写入后原位显示「继续」`,
    skipShown &&
      !(await host.ui.exists(ONBOARDING, SKIP_PRACTICE)) &&
      topBefore !== null &&
      topAfter !== null &&
      Math.abs(topAfter - topBefore) <= 2,
    `「跳过」纵向位置 ${topBefore}，「继续」纵向位置 ${topAfter}`,
  );
  await sleep(2000);
  t.check(
    `${name}：不点击不推进`,
    (await onboardingStep(host)) === practice.key,
    `停留 2 秒后在 ${await onboardingStep(host)}`,
  );
  return true;
}

async function continuePractice(t, practice) {
  const { host } = t;
  await host.ui.click(ONBOARDING, CONTINUE_PRACTICE);
  const moved = await host.ui.wait(async () => (await onboardingStep(host)) !== practice.key, 6);
  t.check(
    `${practice.title}：点击「继续」才推进`,
    Boolean(moved),
    `点击后在 ${(await onboardingStep(host)) ?? '引导已结束'}`,
  );
}

// --- shortcut recorder -----------------------------------------------------------------------------

const RECORDER = '[data-testid="shortcut-recorder"]';

/**
 * Records a voice shortcut through the home page's shortcut entry and the recorder dialog: the
 * helper captures the synthetic combination, the dialog validates it, and 「保存」 writes it.
 * Returns false when the dialog did not take the combination.
 */
async function recordVoiceShortcut(host, binding) {
  await openHub(host, '/home');
  await host.ui.click(HUB, { selector: '[data-testid="home-shortcut-edit"]' });
  if (!(await host.ui.wait(() => host.ui.exists(HUB, { selector: RECORDER }), 5))) return false;
  await sleep(700);
  host.keys.sequence(chord(tokens(binding), 120));
  const save = { text: '保存', within: RECORDER };
  const ready = await host.ui.wait(async () => {
    const state = await host.ui.state(HUB, save);
    return state && !state.disabled;
  }, 6);
  if (ready) await host.ui.click(HUB, save);
  const closed = await host.ui.wait(
    async () => !(await host.ui.exists(HUB, { selector: RECORDER })),
    5,
  );
  if (!closed) {
    await host.ui.press(HUB, 'Escape');
    await sleep(500);
  }
  host.keys.release();
  return (
    Boolean(ready && closed) && sameSet((await readSettings(host)).device.voiceShortcut, binding)
  );
}

/** One voice task started and stopped with raw key sequences instead of the runner's voice key. */
async function runWithSequence(t, { say, start, stop, timeout = 30 }) {
  const { host } = t;
  host.keys.release();
  const before = host.editor.get();
  const seconds = host.speech.say(say);
  const mark = host.log.mark();
  host.keys.sequence(start);
  const samples = await watchVoice(host, 1500);
  const started = Boolean(startedIn(samples));
  let unchangedWhileRecording = null;
  let stoppedAt = null;
  if (started) {
    await sleep(Math.max(0, seconds + 0.9 - 1.5) * 1000);
    unchangedWhileRecording = host.editor.get() === before;
    host.keys.sequence(stop);
    stoppedAt = Date.now();
  }
  const events = started ? await waitTerminal(host, mark, timeout) : host.log.since(mark);
  host.keys.release();
  const delivery = events.find((event) => event.name === 'voice.delivery.completed');
  return {
    started,
    before,
    events,
    unchangedWhileRecording,
    outcome: delivery?.attributes['voice.delivery_outcome'] ?? null,
    deliveredMs: delivery && stoppedAt ? Date.parse(delivery.time) - stoppedAt : null,
  };
}

/** Sends one gesture and reports whether a task was confirmed; a started task is cancelled. */
async function gesture(host, steps) {
  host.keys.release();
  const mark = host.log.mark();
  host.keys.sequence(steps);
  const samples = await watchVoice(host, 1600);
  const state = startedIn(samples);
  await settleVoice(host);
  return {
    started: Boolean(state),
    mode: state?.inputMode ?? state?.mode ?? null,
    names: host.log.since(mark).map((event) => event.name),
  };
}

// --- interface language ----------------------------------------------------------------------------

const LOCALE_NAMES = { 'en-US': 'English', 'zh-CN': '简体中文', 'zh-TW': '繁體中文' };
const SETTINGS_DIALOG = '[data-testid="settings-dialog"]';

/**
 * Chooses the interface language in Settings › General the way a person does: open the select,
 * pick the option. `locale` null is 「跟随系统」, the first option. Returns 'ui' when the select
 * took it, 'bridge' when the same patch the select writes had to be applied directly.
 *
 * UNVERIFIED: the DOM the select renders (a trigger showing the selected label, options with
 * role="option" in a role="listbox" popover) and that it reacts to synthetic pointer events; the
 * settings are read back to tell which path worked.
 */
async function setInterfaceLocale(host, locale) {
  const applied = async () => {
    const settings = await readSettings(host);
    return locale === null
      ? settings.device.localeOverride === null
      : settings.device.localeOverride === locale && settings.locale === locale;
  };
  let via = 'bridge';
  try {
    const current = await readSettings(host);
    await openHub(host, '/settings/general');
    if (await host.ui.wait(() => host.ui.exists(HUB, { selector: SETTINGS_DIALOG }), 5)) {
      const shown =
        LOCALE_NAMES[
          current.device.localeOverride ?? current.preferences.locale ?? current.systemLocale
        ];
      await host.ui.click(HUB, { text: shown, within: SETTINGS_DIALOG });
      await host.ui.wait(
        () => host.ui.exists(HUB, { selector: '[role="listbox"] [role="option"]' }),
        3,
      );
      await host.ui.click(
        HUB,
        locale === null
          ? { selector: '[role="listbox"] [role="option"]', index: 0 }
          : { text: LOCALE_NAMES[locale], within: '[role="listbox"]' },
      );
      if (await host.ui.wait(applied, 4)) via = 'ui';
    }
  } catch {
    // fall through to the bridge patch below
  }
  if (via === 'bridge') {
    // The patch general-pane.tsx writes: an explicit choice sets the device override and the
    // account language; follow-system only clears the device override.
    await updateSettings(
      host,
      locale === null
        ? { device: { localeOverride: null } }
        : { device: { localeOverride: locale }, preferences: { locale } },
    );
    if (!(await host.ui.wait(applied, 4))) {
      throw new Error(`the interface language did not change to ${locale ?? 'follow-system'}`);
    }
  }
  await host.ui.press(HUB, 'Escape').catch(() => {});
  await sleep(600);
  return via;
}

/** System voices for the non-Chinese samples. UNVERIFIED: installed on the test machines. */
const FOREIGN_VOICES = {
  darwin: { english: 'Samantha', japanese: 'Kyoko' },
  win32: { english: 'Microsoft Zira Desktop', japanese: 'Microsoft Haruka Desktop' },
};

// --- quota -----------------------------------------------------------------------------------------

const PER_CHARACTER = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}]/u;
const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;
const PUNCTUATION_OR_SYMBOL = /[\p{P}\p{S}]/u;
const NOT_PORTED =
  /[\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}\p{sc=Tibetan}\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\u{FE0F}\u{20E3}\u{200D}]/u;

/**
 * Port of packages/word-count/native/count_words.cpp for text without emoji or dictionary-segmented
 * scripts, applied to the NFC form: separators split tokens; in a token with Han or kana every such character counts one
 * unless it is punctuation, and each run of other letters or digits counts one; a token without
 * them counts one when it has a letter or digit. Returns null for text the port does not cover.
 */
function countWordsPorted(raw) {
  if (NOT_PORTED.test(raw)) return null;
  const text = raw.normalize('NFC');
  const separator = (char) => {
    const code = char.codePointAt(0);
    if (/\p{White_Space}/u.test(char) || code === 0xfeff || code === 0x200b) return true;
    if (!PUNCTUATION_OR_SYMBOL.test(char)) return false;
    return (
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef) ||
      code === 0x2014 ||
      code === 0x2026 ||
      PER_CHARACTER.test(char)
    );
  };
  const countToken = (token) => {
    if (!token.some((char) => PER_CHARACTER.test(char))) {
      return token.some((char) => LETTER_OR_NUMBER.test(char)) ? 1 : 0;
    }
    let count = 0;
    let pendingRun = false;
    for (const char of token) {
      if (PER_CHARACTER.test(char)) {
        count += (pendingRun ? 1 : 0) + (PUNCTUATION_OR_SYMBOL.test(char) ? 0 : 1);
        pendingRun = false;
      } else {
        pendingRun = pendingRun || LETTER_OR_NUMBER.test(char);
      }
    }
    return count + (pendingRun ? 1 : 0);
  };
  let total = 0;
  let token = [];
  for (const char of text) {
    if (separator(char)) {
      total += countToken(token);
      token = [];
    } else {
      token.push(char);
    }
  }
  return total + countToken(token);
}

/** The product's own counter when its build is present, else the port above. */
async function countWords(host, text) {
  try {
    const module = await import(
      pathToFileURL(path.join(host.options.appRoot, 'packages/word-count/dist/index.js')).href
    );
    return { count: module.countWords(text), source: '@pressay/word-count' };
  } catch {
    return { count: countWordsPorted(text), source: '脚本内移植的计数规则' };
  }
}

/** The limit the server configuration gives the account's plan, read from the product sources. */
function configuredLimit(host, auth) {
  if (auth.entitlement?.source === 'pro') return { limit: null, source: 'Pro 不限字数' };
  const read = (file, pattern) => {
    try {
      const match = pattern.exec(readFileSync(path.join(host.options.appRoot, file), 'utf8'));
      return match ? Number(match[1].replace(/_/gu, '')) : Number.NaN;
    } catch {
      return Number.NaN;
    }
  };
  if (auth.quotaBackupEnabled) {
    return {
      limit: read(
        'apps/server/src/data-access/usage-record.repository.ts',
        /FREE_REALTIME_WEEKLY_WORDS = ([\d_]+)/u,
      ),
      source: 'FREE_REALTIME_WEEKLY_WORDS',
    };
  }
  // UNVERIFIED: the development backend takes this variable from the same environment as the
  // runner, or leaves it at the default in apps/server/src/config/env.ts.
  const fromEnvironment = process.env.PRESSAY_FREE_WEEKLY_WORD_LIMIT;
  return {
    limit: fromEnvironment
      ? Number(fromEnvironment)
      : read(
          'apps/server/src/config/env.ts',
          /PRESSAY_FREE_WEEKLY_WORD_LIMIT:[^\n]*default\(([\d_]+)\)/u,
        ),
    source: 'PRESSAY_FREE_WEEKLY_WORD_LIMIT',
  };
}

const readQuotaCard = (host) =>
  host.bridge(
    `(() => { const card = document.querySelector('[data-testid="sidebar-quota"]'); const usage = card ? /([\\d,.\\s]+)\\/\\s*([\\d,.]+)\\s*字/u.exec(card.innerText) : null; const digits = (value) => Number(value.replace(/\\D/gu, '')); return { shown: Boolean(card), used: usage ? digits(usage[1]) : null, limit: usage ? digits(usage[2]) : null, plan: document.querySelector('[data-plan]')?.getAttribute('data-plan') ?? null }; })()`,
    HUB,
  );

// --- hub lists -------------------------------------------------------------------------------------

const historyRowTexts = (host) =>
  host.bridge(
    `[...document.querySelectorAll('[data-testid="history-row"] [data-user-content]')].map((item) => item.textContent)`,
    HUB,
  );
/** Marks the history row that shows `text` so its own action buttons can be addressed. */
const tagHistoryRow = (host, text, tag) =>
  host.bridge(
    `(() => { const row = [...document.querySelectorAll('[data-testid="history-row"]')].find((item) => item.querySelector('[data-user-content]')?.textContent === ${JSON.stringify(text)}); if (!row) return false; row.setAttribute('data-acceptance-row', ${JSON.stringify(tag)}); return true; })()`,
    HUB,
  );
const dictionaryCellTexts = (host) =>
  host.bridge(
    `[...document.querySelectorAll('[data-testid="dictionary-cell"] [data-user-content]')].map((item) => item.textContent)`,
    HUB,
  );
const ADD_WORD_INPUT = { selector: 'input[placeholder="添加新词"]' };

/** Types a word into the 「新词」 dialog and submits it; returns the dialog's error text, if any. */
async function addDictionaryWord(host, word) {
  await host.ui.click(HUB, '新词');
  if (!(await host.ui.wait(() => host.ui.exists(HUB, ADD_WORD_INPUT), 5))) {
    throw new Error('the add-word dialog did not open');
  }
  await host.ui.fill(HUB, ADD_WORD_INPUT, word);
  await host.ui.click(HUB, '添加词条');
  const closed = await host.ui.wait(async () => !(await host.ui.exists(HUB, ADD_WORD_INPUT)), 5);
  if (closed) return { added: true, error: '' };
  const error = await host
    .bridge(
      `(document.querySelector('[role="dialog"] [role="alert"]') ?? document.querySelector('[role="alert"]'))?.innerText ?? ''`,
      HUB,
    )
    .catch(() => '');
  await host.ui.click(HUB, '取消');
  await host.ui.wait(async () => !(await host.ui.exists(HUB, ADD_WORD_INPUT)), 5);
  return { added: false, error };
}

async function removeDictionaryWords(host, words) {
  const keys = words.map((word) => word.normalize('NFKC').trim().toLowerCase());
  for (const entry of await dictionaryActive(host)) {
    if (keys.includes(entry.word.normalize('NFKC').trim().toLowerCase())) {
      await call(host, `window.pressay.dictionary.remove(${JSON.stringify(entry.id)})`).catch(
        () => {},
      );
    }
  }
}

export const CASES = [
  {
    id: 'O10',
    title: 'Microphone and shortcut checks',
    async run(t) {
      const { host } = t;
      const snapshot = await onboardingSnapshot(host);
      try {
        // Microphone: the page opens a new capture each time it mounts, so the file that is the
        // microphone at that moment is what the check hears.
        await host.speech.silence(8);
        await openOnboardingAt(host, 'microphone');
        await host.ui.wait(async () => {
          const state = await host.ui.state(ONBOARDING, YES_CONTINUE);
          return state && !state.disabled;
        }, 8);
        await sleep(4000);
        const quiet = await microphoneStatus(host);
        const quietButton = await host.ui.state(ONBOARDING, YES_CONTINUE);
        t.check(
          '保持安静：不把静音误判为已收到声音',
          quiet.includes('试着说一句话') && !quiet.includes('已检测到麦克风输入'),
          `页面提示「${brief(quiet)}」，「${YES_CONTINUE}」${quietButton?.disabled ? '不可用' : '可用'}`,
        );
        const seconds = host.speech.say(MEETING);
        await openOnboardingAt(host, 'microphone');
        const heard = await host.ui.wait(
          async () => (await microphoneStatus(host)).includes('已检测到麦克风输入'),
          seconds + 6,
        );
        const speechButton = await host.ui.state(ONBOARDING, YES_CONTINUE);
        t.check(
          '说话：检测结果随真实输入变化',
          Boolean(heard),
          `页面提示「${brief(await microphoneStatus(host))}」，「${YES_CONTINUE}」${speechButton?.disabled ? '不可用' : '可用'}`,
        );

        // Shortcut check.
        await openOnboardingAt(host, 'shortcut');
        const focused = await focusOnboarding(host);
        t.note('shortcut-page-focused', focused);
        const beforeKey = await host.ui.state(ONBOARDING, YES_CONTINUE);
        await host.ui.click(ONBOARDING, YES_CONTINUE).catch(() => {});
        await sleep(800);
        t.check(
          '未触发快捷键时不能继续',
          beforeKey?.disabled === true && (await onboardingStep(host)) === 'shortcut',
          `「${YES_CONTINUE}」${beforeKey?.disabled ? '不可用' : '可用'}，尝试后在 ${await onboardingStep(host)}`,
        );
        host.speech.say(MEETING);
        await focusOnboarding(host);
        host.keys.release();
        const mark = host.log.mark();
        host.keys.voice();
        const samples = await watchVoice(host, 2500);
        const afterKey = await host.ui.state(ONBOARDING, YES_CONTINUE);
        const status = await host.ui.text(ONBOARDING);
        const names = host.log.since(mark).map((event) => event.name);
        t.check(
          '触发一次有效快捷键后允许继续',
          afterKey?.disabled === false && status.includes('已识别到这个快捷键'),
          `「${YES_CONTINUE}」${afterKey?.disabled === false ? '可用' : '不可用'}`,
        );
        const voiceEvents = names.filter(
          (eventName) =>
            eventName.startsWith('voice.run.') || eventName.startsWith('voice.capture.'),
        );
        t.check(
          '快捷键校验不启动语音任务或占用麦克风',
          voiceEvents.length === 0 && samples.every((state) => state.phase === 'idle'),
          voiceEvents.length > 0
            ? `诊断日志出现 ${[...new Set(voiceEvents)].join('、')}`
            : `任务状态 ${[...new Set(samples.map((state) => state.phase))].join('、')}`,
        );
        await settleVoice(host);
        await host.ui.click(ONBOARDING, YES_CONTINUE);
        const next = await host.ui.wait(async () => (await onboardingStep(host)) !== 'shortcut', 5);
        t.check(
          '收到有效按键后点击继续进入下一页',
          Boolean(next),
          `在 ${await onboardingStep(host)}`,
        );

        // Languages: a first run starts with nothing saved and offers Chinese and English.
        await openOnboardingAt(host, 'languages', {
          onboardingCompleted: false,
          spokenLanguages: [],
        });
        const offered = await host.ui.text(ONBOARDING);
        await host.ui.click(ONBOARDING, '确认并继续');
        await host.ui.wait(async () => (await onboardingStep(host)) !== 'languages', 8);
        const saved = (await readSettings(host)).preferences.spokenLanguages;
        t.check(
          '接受默认的中文与英文后继续，常用语言正确保存',
          JSON.stringify(saved) === JSON.stringify(['zh', 'en']) &&
            (await onboardingStep(host)) === 'dictation-intro',
          `保存为 ${JSON.stringify(saved)}，页面在 ${await onboardingStep(host)}；语言页：${brief(offered, 80)}`,
        );
        // The practice that follows sends the saved spoken languages in the start message of its
        // speech connection; the fault proxy in front of the backend keeps that one field of the
        // client's WebSocket text messages. Two saved lists must arrive as sent.
        const usedLanguages = '常用语言用于后续练习';
        if (!t.network?.capture) {
          t.skip(usedLanguages, '本轮没有经故障代理连接后端，读不到练习任务带的语言');
        } else {
          const observedLanguages = [];
          for (const languages of [
            ['zh', 'en'],
            ['zh', 'en', 'ja'],
          ]) {
            await openOnboardingAt(host, PRACTICES[0].key, {
              onboardingCompleted: false,
              spokenLanguages: languages,
            });
            await focusOnboarding(host);
            const sample = await host.ui.wait(() => practiceSample(host), 5);
            const captured = t.network.capture(/"spokenLanguages":\[[^\]]*\]/u);
            const seconds = host.speech.say(sample || '今天下午三点开会');
            host.keys.release();
            host.keys.voice();
            await sleep((seconds + 0.9) * 1000);
            host.keys.voice();
            await host.ui.wait(() => host.ui.exists(ONBOARDING, CONTINUE_PRACTICE), 25, 200);
            await settleVoice(host);
            const sent = captured.map((entry) => JSON.parse(`{${entry.text}}`).spokenLanguages);
            t.network.capture(null);
            observedLanguages.push({ languages, sent });
          }
          t.check(
            usedLanguages,
            observedLanguages.every(
              (item) =>
                item.sent.length > 0 &&
                item.sent.every((list) => list.join(',') === item.languages.join(',')),
            ),
            observedLanguages
              .map(
                (item) =>
                  `保存 ${item.languages.join('、')} → 练习任务发出 ${item.sent.map((list) => list.join('、')).join('／') || '无'}`,
              )
              .join('；'),
          );
        }

        // Microphone indicator on the real microphone: the system lights it for any process that
        // captures input, so the check reads the system's capture list. The microphone page is the
        // control (it must show up there), then the shortcut page must not capture at all.
        const indicator = '快捷键校验期间系统麦克风指示不亮';
        if (!host.microphoneHeld) {
          t.skip(indicator, '该宿主没有读取系统采音进程的方法，由真实麦克风的人工核对判定');
        } else {
          await host.relaunch({ microphone: 'real' });
          try {
            await openOnboardingAt(host, 'microphone');
            let control = false;
            for (let attempt = 0; attempt < 20 && !control; attempt += 1) {
              await sleep(250);
              control = host.microphoneHeld();
            }
            await openOnboardingAt(host, 'shortcut');
            await sleep(3000);
            const held = [host.microphoneHeld()];
            await focusOnboarding(host);
            host.keys.release();
            host.keys.voice();
            for (let attempt = 0; attempt < 12; attempt += 1) {
              await sleep(250);
              held.push(host.microphoneHeld());
            }
            if (!control) {
              t.skip(indicator, '真实麦克风下麦克风页 5 秒内系统没有登记采音，读数无从对照');
            } else {
              t.check(
                indicator,
                !held.some(Boolean),
                `麦克风页：系统登记采音；快捷键页（进入 3 秒后与按键后 3 秒内 ${held.length} 次采样）：${held.filter(Boolean).length} 次在采音`,
              );
            }
            await settleVoice(host);
          } finally {
            await host.relaunch();
          }
        }
      } finally {
        await restoreOnboarding(host, snapshot);
      }
    },
  },
  {
    id: 'O11',
    title: 'Onboarding survives closing and restarting',
    async run(t) {
      const { host } = t;
      const snapshot = await onboardingSnapshot(host);
      try {
        for (const [name, key] of [
          ['过渡页', 'dictation-intro'],
          ['练习页', 'practice-fillers'],
        ]) {
          // Onboarding must be unfinished for a restart to come back to it.
          await openOnboardingAt(host, key, { onboardingCompleted: false });
          // Give the account preference time to reach the server before the candidate quits.
          await sleep(2500);
          await closeOnboarding(host);
          await sleep(2000);
          const alive = host.running() && (await voiceState(host).catch(() => null)) !== null;
          t.check(
            `${name}：关窗不退出应用`,
            alive && !(await host.ui.isOpen(ONBOARDING)),
            alive ? '引导窗口已关，应用仍在运行' : '关窗后应用不再响应',
          );
          await host.quit();
          await host.launch();
          const restored = await host.ui.wait(async () => (await onboardingStep(host)) === key, 15);
          t.check(
            `${name}：重启恢复原页`,
            Boolean(restored),
            `重启后引导在 ${(await onboardingStep(host)) ?? '未打开'}`,
          );
          const auth = await authState(host);
          const loginOpen = await host.ui.isOpen('login.html');
          t.check(
            `${name}：重启不要求重新登录`,
            auth.signedIn === true && !loginOpen,
            `登录状态 ${auth.signedIn}，登录窗口${loginOpen ? '已打开' : '未打开'}`,
          );
        }
      } finally {
        await restoreOnboarding(host, snapshot);
      }
    },
  },
  {
    id: 'O12',
    title: 'Practice gate and completion state',
    async run(t) {
      const { host } = t;
      const snapshot = await onboardingSnapshot(host);
      const startedAt = Date.now();
      const rows = [];
      try {
        // The translation practice needs a target; the pages before it refuse to continue without.
        await t.setTranslationLanguages(['en-US']);
        await openOnboardingAt(host, PRACTICES[0].key);
        for (const practice of PRACTICES) {
          await walkTo(t, practice.key);
          const done = await runPractice(t, practice, rows);
          if (!done) break;
          if (practice === PRACTICES[0]) {
            const voiceKey = host.options.voiceKey;
            // UNVERIFIED: these modifiers are not part of any shortcut bound on the candidate.
            const unrelated = process.platform === 'win32' ? 'lshift' : 'lctrl';
            const available = async () => {
              const state = await host.ui.state(ONBOARDING, CONTINUE_PRACTICE);
              return Boolean(state) && !state.disabled;
            };
            await focusOnboarding(host);
            host.keys.sequence([{ down: voiceKey }, { wait: 900 }, { up: voiceKey }]);
            await sleep(900);
            await settleVoice(host);
            t.check('完成练习后无效长按：「继续」保持可用', await available());
            await focusOnboarding(host);
            host.keys.sequence([
              ...press([voiceKey, unrelated], 60),
              ...release([unrelated, voiceKey], 60),
            ]);
            await sleep(900);
            await settleVoice(host);
            t.check('完成练习后无效组合键：「继续」保持可用', await available());
            await host.speech.silence(2);
            await focusOnboarding(host);
            host.keys.release();
            const mark = host.log.mark();
            host.keys.voice();
            await sleep(2500);
            host.keys.voice();
            const failed = await waitTerminal(host, mark, 20);
            await settleVoice(host);
            rows.push({
              practice: practice.key,
              attempt: 'silent-retry',
              ok: false,
              seconds: null,
              events: failed
                .map((event) => event.name)
                .filter((eventName) => eventName.startsWith('voice.run')),
            });
            t.check(
              '完成练习后再次失败：「继续」保持可用',
              await available(),
              `无声重测结束于 ${failed.findLast((event) => TERMINAL_EVENTS.has(event.name))?.name ?? '无终态事件'}`,
            );
            await continuePractice(t, practice);
            await host.ui.click(ONBOARDING, { selector: '[data-testid="onboarding-back"]' });
            await host.ui.wait(async () => (await onboardingStep(host)) === practice.key, 5);
            t.check(
              '返回已成功页：「继续」保持可用',
              (await onboardingStep(host)) === practice.key && (await available()),
              `返回后在 ${await onboardingStep(host)}`,
            );
            await host.ui.click(ONBOARDING, CONTINUE_PRACTICE);
            await host.ui.wait(async () => (await onboardingStep(host)) !== practice.key, 6);
          } else {
            await continuePractice(t, practice);
          }
        }
        const completed = PRACTICES.filter((practice) =>
          rows.some((row) => row.practice === practice.key && row.ok),
        );
        t.check(
          '在当前平台完成六个练习',
          completed.length === PRACTICES.length,
          `得到结果的练习 ${completed.length} 个`,
        );
        t.note('practices', rows);
        t.evidence('practices.json', rows);
      } finally {
        await restoreOnboarding(host, snapshot);
        await removeHistorySince(host, startedAt).catch(() => {});
      }
    },
  },
  {
    id: 'C9',
    title: 'First translation and switching the target while recording',
    async run(t) {
      const { host } = t;
      const original = (await readSettings(host)).preferences;
      const startedAt = Date.now();
      const events = [];
      try {
        // No targets: the shortcut only opens the chooser.
        await updateSettings(host, {
          preferences: { translationLanguages: [], lastTranslationLanguage: null },
        });
        await sleep(500);
        const draft = '首次翻译用例的草稿。';
        await host.editor.open(draft);
        host.keys.caretToEnd();
        const before = host.editor.get();
        const historyBefore = (await historyList(host)).map((entry) => entry.id);
        host.speech.say(ARRIVAL);
        host.keys.release();
        let mark = host.log.mark();
        host.keys.translate();
        const chooser = await host.ui.waitWindow(TRANSLATION, 6);
        t.check('清空目标后点按翻译快捷键：打开目标语言选择浮层', Boolean(chooser));
        const choosing = await watchVoice(host, 3000);
        t.check(
          '选择期间不录音',
          Boolean(chooser) && !startedIn(choosing),
          `任务状态 ${[...new Set(choosing.map((state) => `${state.phase}${state.confirmed ? '（已确认）' : ''}`))].join('、')}`,
        );
        host.keys.escape();
        const closed = await host.ui.wait(async () => !(await host.ui.isOpen(TRANSLATION)), 5);
        await sleep(1500);
        t.check('按 Esc 关闭浮层', Boolean(closed));
        const afterEscape = (await readSettings(host)).preferences.translationLanguages;
        t.check('目标列表仍为空', afterEscape.length === 0, JSON.stringify(afterEscape));
        const historyAfterEscape = (await historyList(host)).map((entry) => entry.id);
        t.check(
          '草稿和历史均不新增内容',
          host.editor.get() === before &&
            JSON.stringify(historyAfterEscape) === JSON.stringify(historyBefore),
          brief(host.editor.get()),
        );
        events.push(...host.log.since(mark));
        await settleVoice(host);

        // Choosing English starts recording at once.
        await host.editor.activate();
        host.keys.caretToEnd();
        const seconds = host.speech.say(ARRIVAL);
        host.keys.release();
        mark = host.log.mark();
        host.keys.translate();
        if (!(await host.ui.waitWindow(TRANSLATION, 6))) {
          t.fail('再次触发首次选择并选英语', '目标语言选择浮层没有再次打开');
        } else {
          await sleep(600);
          // The chooser closes on the choice and can take the pending evaluation with it.
          await host.ui.click(TRANSLATION, 'English').catch(() => null);
          const recording = startedIn(await watchVoice(host, 3000));
          const frontAfterChoice = host.frontmost();
          t.check(
            '浮层关闭后恢复原输入位置并直接开始翻译录音',
            Boolean(recording) &&
              recording.inputMode === 'translation' &&
              !(await host.ui.isOpen(TRANSLATION)) &&
              frontAfterChoice === host.editorName,
            `任务 ${recording ? `${recording.phase}／${recording.inputMode}` : '未开始'}，前台 ${frontAfterChoice}`,
          );
          await sleep(Math.max(0, seconds + 0.9 - 3) * 1000);
          host.keys.voice();
          const run = await waitTerminal(host, mark, 45);
          host.keys.release();
          events.push(...run);
          const text = host.editor.get();
          const added = text.startsWith(before) ? text.slice(before.length) : null;
          const [latest] = await t.history(1);
          const delivery = run.find((event) => event.name === 'voice.delivery.completed');
          t.check(
            '用口述快捷键停止后原草稿收到一次完整英文译文',
            delivery?.attributes['voice.delivery_outcome'] === 'inserted' &&
              added !== null &&
              latinShare(added) > 0.9 &&
              latest?.inputMode === 'translation' &&
              latest.text === added &&
              occurrences(text, added) === 1,
            brief(text),
          );
          const chosen = (await readSettings(host)).preferences.translationLanguages;
          t.check(
            '所选英语存为翻译目标',
            JSON.stringify(chosen) === JSON.stringify(['en-US']),
            JSON.stringify(chosen),
          );
        }
        await settleVoice(host);

        // English and Japanese: switch in the capsule's language strip while recording.
        const targets = ['en-US', 'ja'];
        await updateSettings(host, {
          preferences: { translationLanguages: targets, lastTranslationLanguage: 'en-US' },
        });
        await sleep(500);
        await host.editor.open();
        const observed = {};
        const switched = await t.voice({
          mode: 'translate',
          say: ARRIVAL,
          expectFrontmost: host.editorName,
          afterStart: async () => {
            await sleep(700);
            observed.before = await voiceState(host);
            // Collapsed, the strip is one button named 「翻译目标语言」; expanded, it lists the targets.
            // Hosts with a real pointer click it as a person does, through the window server, so
            // a click that would activate the capsule window and take the focus shows up.
            const japanese = { text: '日本語', within: '.capsule-translation-target' };
            if (host.pointer) {
              observed.pointer = true;
              const strip = await host.ui.screenPoint(CAPSULE, '翻译目标语言');
              if (strip) host.pointer.click(strip.x, strip.y);
              await sleep(500);
              const option = await host.ui.screenPoint(CAPSULE, japanese);
              if (option) host.pointer.click(option.x, option.y);
              observed.points = { strip, option };
            } else {
              await host.ui.click(CAPSULE, '翻译目标语言');
              await host.ui.click(CAPSULE, japanese);
            }
            await sleep(500);
            observed.after = await voiceState(host);
            observed.front = host.frontmost();
            observed.focus = host.focused?.() ?? null;
          },
        });
        events.push(...switched.events);
        const japanese = host.editor.get();
        t.check(
          '录音中从英语切到日语：录音持续',
          observed.before?.phase === 'sustained' &&
            observed.after?.phase === 'sustained' &&
            observed.after.runId === observed.before.runId &&
            observed.after.outputLanguage === 'ja',
          `切换前 ${observed.before?.phase}／${observed.before?.outputLanguage}，切换后 ${observed.after?.phase}／${observed.after?.outputLanguage}`,
        );
        t.check(
          '切换后前台仍是草稿所在应用',
          observed.front === host.editorName,
          `前台 ${observed.front}`,
        );
        if (observed.pointer) {
          t.check(
            '真实指针点击语言条时草稿焦点保持',
            observed.front === host.editorName &&
              observed.focus?.role === 'AXTextArea' &&
              observed.after?.outputLanguage === 'ja',
            `系统点击 ${JSON.stringify(observed.points)}；其后前台 ${observed.front}，焦点 ${observed.focus?.role ?? '未知'}，目标 ${observed.after?.outputLanguage}`,
          );
        } else {
          t.skip(
            '真实指针点击语言条时草稿焦点保持',
            '该宿主没有系统级指针点击，脚本在胶囊页面内派发指针事件，不经过系统的窗口激活',
          );
        }
        t.check(
          '停止后写入日语译文',
          switched.outcome === 'inserted' && KANA.test(japanese),
          brief(japanese),
        );
        const afterSwitch = (await readSettings(host)).preferences;
        t.check(
          '常用目标列表顺序保持一致',
          JSON.stringify(afterSwitch.translationLanguages) === JSON.stringify(targets),
          JSON.stringify(afterSwitch.translationLanguages),
        );
        await host.editor.open();
        const defaults = {};
        const next = await t.voice({
          mode: 'translate',
          say: ARRIVAL,
          expectFrontmost: host.editorName,
          afterStart: async () => {
            await sleep(700);
            defaults.state = await voiceState(host);
          },
        });
        events.push(...next.events);
        const nextText = host.editor.get();
        t.check(
          '下一次默认沿用日语',
          afterSwitch.lastTranslationLanguage === 'ja' &&
            defaults.state?.outputLanguage === 'ja' &&
            next.outcome === 'inserted' &&
            KANA.test(nextText),
          `默认目标 ${defaults.state?.outputLanguage}：${brief(nextText)}`,
        );
        t.evidence('events.json', events);
      } finally {
        await settleVoice(host).catch(() => {});
        if (await host.ui.isOpen(TRANSLATION)) host.keys.escape();
        await updateSettings(host, {
          preferences: {
            translationLanguages: original.translationLanguages,
            lastTranslationLanguage: original.lastTranslationLanguage,
          },
        }).catch(() => {});
        await removeHistorySince(host, startedAt).catch(() => {});
      }
    },
  },
  {
    id: 'D16',
    title: 'Replacing the voice shortcut',
    async run(t) {
      const { host } = t;
      const startedAt = Date.now();
      const device = (await readSettings(host)).device;
      const preferences = (await readSettings(host)).preferences;
      // The binding the runner was started for is taken as the default key of this candidate.
      const original = device.voiceShortcut;
      const replacement = REPLACEMENT_SHORTCUT[process.platform];
      const oldKeys = tokens(original);
      const newKeys = tokens(replacement);
      const events = [];
      try {
        // The shortcut is changed through the home page's recorder dialog. Only when the dialog
        // does not take the synthetic combination is the same device patch the dialog writes
        // (`settings.update({ device: { voiceShortcut } })`) applied directly, and the recorder
        // criterion is then reported as not judged.
        const recorded = await recordVoiceShortcut(host, replacement);
        if (!recorded) {
          await updateSettings(host, { device: { voiceShortcut: replacement } });
          t.skip(
            '通过设置界面录入新快捷键',
            '录入对话框没有接受合成按键；本轮改用对话框保存时写入的同一设备设置，界面录入需人工核对',
          );
        } else {
          t.pass('通过设置界面录入新快捷键', replacement.join(' + '));
        }

        await host.editor.open('快捷键用例的原文。');
        host.keys.caretToEnd();
        host.speech.say(NOTES);
        const oldAttempt = await gesture(host, chord(oldKeys));
        events.push(oldAttempt.names);
        t.check(
          '旧键立即失效',
          !oldAttempt.started,
          oldAttempt.started ? `旧键仍启动了${oldAttempt.mode}任务` : '旧键未启动任务',
        );

        await host.editor.activate();
        host.keys.caretToEnd();
        const fresh = await runWithSequence(t, {
          say: NOTES,
          start: chord(newKeys),
          stop: chord(newKeys),
        });
        events.push(fresh.events.map((event) => event.name));
        const document = host.editor.get();
        const [latest] = await t.history(1);
        t.check(
          '新键可起停',
          fresh.started && fresh.outcome === 'inserted',
          `启动 ${fresh.started}，交付 ${fresh.outcome}`,
        );
        t.check(
          '新键不泄漏按键字符',
          fresh.started &&
            fresh.unchangedWhileRecording === true &&
            Boolean(latest?.text) &&
            document === fresh.before + latest.text,
          brief(document),
        );

        await host.relaunch();
        const afterRestart = (await readSettings(host)).device.voiceShortcut;
        await host.editor.activate();
        host.speech.say(NOTES);
        const newAfterRestart = await gesture(host, chord(newKeys));
        const oldAfterRestart = await gesture(host, chord(oldKeys));
        t.check(
          '重启保留设置',
          sameSet(afterRestart, replacement) && newAfterRestart.started && !oldAfterRestart.started,
          `重启后设置 ${afterRestart.join(' + ')}，新键${newAfterRestart.started ? '可' : '不可'}启动，旧键${oldAfterRestart.started ? '可' : '不可'}启动`,
        );

        const restored = await recordVoiceShortcut(host, original);
        if (!restored) await updateSettings(host, { device: { voiceShortcut: original } });
        await host.editor.activate();
        host.speech.say(NOTES);
        const defaultAgain = await gesture(host, chord(oldKeys));
        const replacedAgain = await gesture(host, chord(newKeys));
        t.check(
          '恢复默认后立即生效',
          defaultAgain.started && !replacedAgain.started,
          `默认键${defaultAgain.started ? '可' : '不可'}启动，替换键${replacedAgain.started ? '仍可' : '不可'}启动${restored ? '' : '（经设备设置恢复）'}`,
        );

        // Second criterion: only an exact, timely tap starts a task.
        const bindings = (await readSettings(host)).device;
        const longer = bindings.translationShortcut;
        const extra = longer?.filter((key) => !original.includes(key)) ?? [];
        const used = [original, bindings.translationShortcut, bindings.commandShortcut]
          .filter(Boolean)
          .flat()
          .map(keyFamily);
        const unrelatedKey = UNRELATED_KEYS[process.platform].find(
          (key) => !used.includes(keyFamily(key)),
        );
        if (!unrelatedKey) throw new Error('no modifier is free to act as the unrelated key');
        const unrelated = tokens([unrelatedKey]);
        await t.setTranslationLanguages(['en-US']);
        await host.editor.open('候选用例的原文。');
        host.keys.caretToEnd();
        const before = host.editor.get();
        host.speech.say(NOTES);
        const mark = host.log.mark();
        const attempts = {};
        const attempt = async (name, steps) => {
          await host.editor.activate();
          host.speech.say(NOTES);
          attempts[name] = await gesture(host, steps);
          return attempts[name];
        };
        const exact = await attempt('exact-tap', chord(oldKeys));
        t.check(
          '完整匹配且按时松开的点按启动任务',
          exact.started && exact.mode === 'dictation',
          exact.started ? `启动${exact.mode}` : '未启动',
        );
        // A shared prefix needs a longer shortcut that contains the voice shortcut and whose
        // extra keys are modifiers (a character key would type into the draft).
        const prefixed =
          Boolean(longer) &&
          original.every((key) => longer.includes(key)) &&
          extra.length > 0 &&
          extra.every((key) => /Shift|Control|Option|Alt|Command|Fn/u.test(key));
        if (!prefixed) {
          const reason = `翻译快捷键 ${longer ? longer.join(' + ') : '未配置'} 不是口述快捷键 ${original.join(' + ')} 加修饰键的组合，本机没有可用的共用前缀样本`;
          t.skip('共用前缀：只按较长组合独有的键不启动任务', reason);
          t.skip('共用前缀：补齐较长组合后启动的是该组合的任务', reason);
          t.skip('按键顺序互换：完整匹配仍只启动该组合的任务', reason);
          t.skip('较长组合夹入无关键不启动任务', reason);
          t.skip('较长组合长按超过 600 毫秒不启动任务', reason);
        } else {
          const extraKeys = tokens(extra);
          const partial = await attempt('prefix-partial', chord(extraKeys));
          t.check('共用前缀：只按较长组合独有的键不启动任务', !partial.started);
          const completed = await attempt('prefix-completed', chord([...oldKeys, ...extraKeys]));
          t.check(
            '共用前缀：补齐较长组合后启动的是该组合的任务',
            completed.started && completed.mode === 'translation',
            completed.started ? `启动${completed.mode}` : '未启动',
          );
          // The constitution's tap rule: the combination must match in full, in any order.
          const swapped = await attempt('order-swapped', chord([...extraKeys, ...oldKeys]));
          t.check(
            '按键顺序互换：完整匹配仍只启动该组合的任务',
            swapped.started && swapped.mode === 'translation',
            swapped.started ? `启动${swapped.mode}` : '未启动',
          );
          const longerInterrupted = await attempt('longer-interrupted', [
            ...press([...oldKeys, ...extraKeys, ...unrelated], 60),
            ...release([...unrelated, ...extraKeys, ...oldKeys], 60),
          ]);
          t.check('较长组合夹入无关键不启动任务', !longerInterrupted.started);
          const longerHeld = await attempt('longer-held', chord([...oldKeys, ...extraKeys], 900));
          t.check('较长组合长按超过 600 毫秒不启动任务', !longerHeld.started);
        }
        const interrupted = await attempt('interrupted', [
          ...press([...oldKeys, ...unrelated], 60),
          ...release([...unrelated, ...oldKeys], 60),
        ]);
        t.check('夹入无关键不启动任务', !interrupted.started, `无关键 ${unrelatedKey}`);
        const held = await attempt('held', chord(oldKeys, 900));
        t.check('长按超过 600 毫秒不启动任务', !held.started);
        await sleep(12_000);
        const late = host.log
          .since(mark)
          .filter((event) => event.name === 'voice.delivery.completed');
        t.check(
          '失败候选不产生迟到交付',
          late.length === 0 && host.editor.get() === before,
          late.length > 0 ? `出现 ${late.length} 次交付` : brief(host.editor.get()),
        );
        t.note('gestures', attempts);
        t.evidence('events.json', { events, attempts });
      } finally {
        await settleVoice(host).catch(() => {});
        if (!host.running()) await host.launch();
        const current = (await readSettings(host)).device.voiceShortcut;
        if (!sameSet(current, original)) {
          await updateSettings(host, { device: { voiceShortcut: original } }).catch(() => {});
        }
        await updateSettings(host, {
          preferences: { translationLanguages: preferences.translationLanguages },
        }).catch(() => {});
        host.keys.release();
        await removeHistorySince(host, startedAt).catch(() => {});
      }
    },
  },
  {
    id: 'L2',
    title: 'Output glyphs follow the interface language',
    async run(t) {
      const { host } = t;
      const startedAt = Date.now();
      const original = await readSettings(host);
      const events = [];
      const paths = [];
      const dictate = async (options) => {
        await host.editor.open();
        const run = await t.voice({ expectFrontmost: host.editorName, ...options });
        events.push(...run.events);
        const text = host.editor.get();
        const [latest] = await t.history(1);
        return { run, text, latest };
      };
      const foreign = (language, phrase) => {
        try {
          return host.speech.render(phrase, { voice: FOREIGN_VOICES[process.platform][language] })
            .file;
        } catch (error) {
          t.note(`voice-${language}`, String(error.message ?? error));
          return null;
        }
      };
      try {
        // Japanese is enabled next to the defaults; the output language stays automatic.
        await updateSettings(host, {
          preferences: { outputLanguage: 'auto', spokenLanguages: ['zh', 'en', 'ja'] },
        });
        const english = foreign('english', ENGLISH_PHRASE);
        const japanese = foreign('japanese', JAPANESE_PHRASE);
        for (const [locale, name] of [
          ['zh-TW', '繁体界面'],
          ['zh-CN', '简体界面'],
        ]) {
          paths.push(await setInterfaceLocale(host, locale));
          const chinese = await dictate({ say: GLYPH_PHRASE });
          t.check(
            `切到${name}后立即口述：结果字形与界面一致`,
            chinese.run.outcome === 'inserted' && glyphsFollow(chinese.text, locale),
            glyphDetail(chinese.text),
          );
          const auth = await authState(host);
          t.check(
            `切到${name}：无需重登或重启`,
            auth.signedIn === true && !(await host.ui.isOpen('login.html')),
          );
          if (!english) {
            t.skip(`${name}下口述英文保持原语言`, '本机没有可用的英文系统语音来生成语料');
          } else {
            const result = await dictate({ file: english });
            t.check(
              `${name}下口述英文保持原语言`,
              result.run.outcome === 'inserted' &&
                latinShare(result.text) > 0.9 &&
                !HAN.test(result.text),
              brief(result.text),
            );
          }
          if (!japanese) {
            t.skip(
              `${name}下口述日文保持原语言且字形不被转成中文`,
              '本机没有可用的日文系统语音来生成语料',
            );
          } else {
            const result = await dictate({ file: japanese });
            t.check(
              `${name}下口述日文保持原语言且字形不被转成中文`,
              result.run.outcome === 'inserted' &&
                KANA.test(result.text) &&
                JAPANESE_FORMS.test(result.text) &&
                !CHINESE_FORMS_OF_JAPANESE.test(result.text),
              brief(result.text),
            );
          }
        }

        // A manual choice, then follow-system, then restarts under each system language.
        paths.push(await setInterfaceLocale(host, 'zh-TW'));
        paths.push(await setInterfaceLocale(host, null));
        const manual = 'zh-TW';
        const oldHistory = new Map(
          (await historyList(host, 30)).map((entry) => [entry.id, entry.text]),
        );
        for (const [systemLocale, name, appleLanguage] of [
          ['zh-CN', '简体', 'zh-Hans-CN'],
          ['zh-TW', '繁体', 'zh-Hant-TW'],
        ]) {
          // The candidate reads the system language from `app.getPreferredSystemLanguages()`
          // (main/system/system-locale.ts) and has no language switch of its own.
          // UNVERIFIED: that the macOS `-AppleLanguages` argument domain reaches that call. On
          // Windows no launch argument changes it. The settings are read back, and a restart
          // that did not change the system language is reported as not judged.
          await host.relaunch({
            args: [
              ...(host.launchDefaults.args ?? []),
              `--lang=${systemLocale}`,
              ...(process.platform === 'darwin' ? ['-AppleLanguages', `(${appleLanguage})`] : []),
            ],
          });
          const settings = await readSettings(host);
          const title = `以${name}系统语言重启`;
          if (settings.systemLocale !== systemLocale) {
            const reason = `启动参数没有改变应用读到的系统语言（读到 ${settings.systemLocale}）；需在系统设置切换语言后人工执行`;
            t.skip(`${title}：按实际界面语言选择字形，不沿用旧手动值`, reason);
            t.skip(`${title}：历史与交付一致且旧历史不被重写`, reason);
            continue;
          }
          const result = await dictate({ say: GLYPH_PHRASE });
          t.note(`follow-system-${systemLocale}`, {
            interfaceLocale: settings.locale,
            localeOverride: settings.device.localeOverride,
            accountLocale: settings.preferences.locale,
            manual,
          });
          t.check(
            `${title}：按实际界面语言选择字形，不沿用旧手动值`,
            result.run.outcome === 'inserted' &&
              settings.device.localeOverride === null &&
              glyphsFollow(result.text, settings.locale),
            `实际界面语言 ${settings.locale}，旧手动值 ${manual}；${glyphDetail(result.text)}`,
          );
          const now = await historyList(host, 60);
          const rewritten = [...oldHistory].filter(([id, text]) => {
            const entry = now.find((item) => item.id === id);
            return entry !== undefined && entry.text !== text;
          });
          t.check(
            `${title}：历史与交付一致且旧历史不被重写`,
            result.latest?.text === result.text && rewritten.length === 0,
            rewritten.length > 0
              ? `${rewritten.length} 条旧历史被改写`
              : brief(result.latest?.text ?? ''),
          );
        }
        if (paths.includes('bridge')) {
          t.skip(
            '通过设置界面切换界面语言',
            '语言下拉没有响应脚本的指针事件；本轮按该下拉写入的同一设置切换，界面操作需人工核对',
          );
        } else {
          t.pass('通过设置界面切换界面语言');
        }
        t.evidence('events.json', events);
      } finally {
        if (!host.running()) await host.launch();
        await updateSettings(host, {
          device: { localeOverride: original.device.localeOverride },
          preferences: {
            locale: original.preferences.locale,
            outputLanguage: original.preferences.outputLanguage,
            spokenLanguages: original.preferences.spokenLanguages,
          },
        }).catch(() => {});
        await removeHistorySince(host, startedAt).catch(() => {});
      }
    },
  },
  {
    id: 'H4',
    title: 'Dictionary management and persistence',
    async run(t) {
      const { host } = t;
      const brand = 'QuorviaLab';
      const words = ['镜澜科技', '顾予棠', '岚图计划', brand];
      const exactWords = async () => (await dictionaryActive(host)).map((entry) => entry.word);
      const listed = async () => {
        const all = await exactWords();
        return words.filter((word) => all.filter((item) => item === word).length === 1);
      };
      try {
        await removeDictionaryWords(host, words);
        await openHub(host, '/home');
        await host.ui.click(HUB, '词典');
        await host.ui.wait(() => host.ui.exists(HUB, '新词'), 5);
        const failures = [];
        for (const word of words) {
          const result = await addDictionaryWord(host, word);
          if (!result.added) failures.push(`${word}：${result.error || '对话框未关闭'}`);
        }
        const afterAdd = await listed();
        t.check(
          '添加四个词条（含大小写混排的英文品牌词）',
          failures.length === 0 && afterAdd.length === words.length,
          failures.join('；') || `词典列出 ${afterAdd.join('、')}`,
        );
        const cellsBefore = await dictionaryCellTexts(host);
        t.check(
          '词典页显示四个词条且写法逐字一致',
          words.every((word) => cellsBefore.includes(word)),
          brief(cellsBefore.join('、')),
        );

        await host.relaunch();
        const afterRestart = await listed();
        await openHub(host, '/home');
        await host.ui.click(HUB, '词典');
        const shown = await host.ui.wait(async () => {
          const cells = await dictionaryCellTexts(host);
          return words.every((word) => cells.includes(word)) ? cells : null;
        }, 8);
        t.check(
          '重启后词典仍列出这四条，写法与大小写和输入时逐字一致',
          afterRestart.length === words.length && Boolean(shown),
          `桥接列出 ${afterRestart.join('、') || '无'}；页面${shown ? '已显示四条' : `显示 ${brief((await dictionaryCellTexts(host)).join('、'))}`}`,
        );

        const snapshot = JSON.stringify(
          (await dictionaryActive(host)).map((entry) => [entry.id, entry.word]),
        );
        const unchanged = async () =>
          JSON.stringify((await dictionaryActive(host)).map((entry) => [entry.id, entry.word])) ===
          snapshot;
        const duplicate = await addDictionaryWord(host, brand.toUpperCase());
        t.check(
          '仅大小写不同的重复词被拒绝且不改变现有词典',
          !duplicate.added && duplicate.error.includes('已在词典中') && (await unchanged()),
          duplicate.added ? '被接受' : `提示「${brief(duplicate.error)}」`,
        );
        const single = await addDictionaryWord(host, '镜');
        t.check(
          '单字符词被拒绝且不改变现有词典',
          !single.added && single.error.includes('至少需要 2 个字符') && (await unchanged()),
          single.added ? '被接受' : `提示「${brief(single.error)}」`,
        );
      } finally {
        if (!host.running()) await host.launch();
        if (await host.ui.exists(HUB, ADD_WORD_INPUT).catch(() => false)) {
          await host.ui.click(HUB, '取消').catch(() => {});
        }
        await removeDictionaryWords(host, [...words, '镜']).catch(() => {});
      }
    },
  },
  {
    id: 'H5',
    title: 'History copy, targeted delete, and mode filters',
    async run(t) {
      const { host } = t;
      const startedAt = Date.now();
      const original = (await readSettings(host)).preferences;
      const events = [];
      try {
        await t.setTranslationLanguages(['en-US']);
        const samples = [
          { mode: 'dictation', key: 'voice', label: '口述', say: MEETING },
          { mode: 'translation', key: 'translate', label: '翻译', say: ARRIVAL },
          { mode: 'command', key: 'command', label: '指令', say: NOTICE },
        ];
        for (const sample of samples) {
          await host.editor.open();
          const run = await t.voice({
            mode: sample.key === 'voice' ? 'dictation' : sample.key,
            say: sample.say,
            expectFrontmost: host.editorName,
            timeout: 45,
          });
          events.push(...run.events);
          sample.outcome = run.outcome;
          sample.text = host.editor.get();
          [sample.entry] = await t.history(1);
        }
        const ready = samples.every(
          (sample) =>
            sample.outcome === 'inserted' &&
            sample.text.length > 0 &&
            sample.entry?.inputMode === sample.mode,
        );
        if (!ready) {
          t.fail(
            '各取一次口述、翻译和指令的成功结果',
            samples
              .map((sample) => `${sample.label} ${sample.outcome}／${sample.entry?.inputMode}`)
              .join('；'),
          );
          return;
        }

        await openHub(host, '/home');
        await host.ui.click(HUB, '历史记录');
        await host.ui.wait(async () => (await historyRowTexts(host)).length > 0, 8);
        const toolbar = '[data-testid="history-toolbar"]';
        for (const filter of ['全部', '口述', '翻译', '指令']) {
          await host.ui.click(HUB, { text: filter, within: toolbar });
          await sleep(600);
          const rows = await historyRowTexts(host);
          const counts = samples.map(
            (sample) => rows.filter((text) => text === sample.text).length,
          );
          // The same phrase is dictated by other cases too, so a text may be listed more than
          // once under its own mode; it must never be listed under another mode.
          const placed = samples.every((sample, index) =>
            filter === '全部' || filter === sample.label ? counts[index] >= 1 : counts[index] === 0,
          );
          t.check(
            `筛选「${filter}」：三条各归入对应模式且正文与实际写入逐字一致`,
            placed,
            `口述 ${counts[0]} 条、翻译 ${counts[1]} 条、指令 ${counts[2]} 条（共 ${rows.length} 行）`,
          );
        }
        await host.ui.click(HUB, { text: '全部', within: toolbar });
        await sleep(600);

        // Copy and delete the dictation entry through its row.
        const target = samples[0];
        const row = '[data-acceptance-row="target"]';
        if (!(await tagHistoryRow(host, target.text, 'target'))) {
          t.fail('复制历史并在外部粘贴', '历史页没有显示目标记录');
          return;
        }
        host.pasteboard.setText('复制用例的剪贴板原内容');
        await host.ui.click(HUB, { text: '复制', within: row });
        await host.ui.wait(() => host.pasteboard.getText() === target.text, 3);
        const copied = host.pasteboard.getText();
        await host.editor.open();
        host.keys.paste();
        await sleep(800);
        host.keys.release();
        const pasted = host.editor.get();
        t.check(
          '复制历史并在外部粘贴：复制结果逐字一致',
          copied === target.text && pasted === target.text,
          `剪贴板「${brief(copied)}」，粘贴得到「${brief(pasted)}」`,
        );

        const idsBefore = (await historyList(host)).map((entry) => entry.id);
        const openDelete = async () => {
          await host.ui.click(HUB, { text: '更多', within: row });
          await host.ui.click(HUB, '删除转录');
          return host.ui.waitText(HUB, '删除这条记录？', 4);
        };
        const asked = await openDelete();
        const stillThere = (await historyList(host)).some((entry) => entry.id === target.entry.id);
        if (asked) await host.ui.click(HUB, '取消');
        await sleep(800);
        const keptAfterCancel = (await historyList(host)).some(
          (entry) => entry.id === target.entry.id,
        );
        t.check(
          '删除需确认',
          Boolean(asked) && stillThere && keptAfterCancel,
          `确认框${asked ? '已出现' : '未出现'}；确认前记录${stillThere ? '仍在' : '已被删除'}，取消后${keptAfterCancel ? '仍在' : '已被删除'}`,
        );
        if (await openDelete()) await host.ui.click(HUB, '删除');
        await host.ui.wait(
          async () => !(await historyList(host)).some((entry) => entry.id === target.entry.id),
          5,
        );
        const after = await historyList(host);
        const idsAfter = after.map((entry) => entry.id);
        const others = samples.slice(1).every((sample) => {
          const entry = after.find((item) => item.id === sample.entry.id);
          return entry !== undefined && entry.text === sample.text;
        });
        t.check(
          '删除只影响目标记录',
          // The list is capped: when it was full, an older record takes the freed place at its end.
          !idsAfter.includes(target.entry.id) &&
            JSON.stringify(idsAfter.filter((id) => idsBefore.includes(id))) ===
              JSON.stringify(idsBefore.filter((id) => id !== target.entry.id)) &&
            others,
          `删除前 ${idsBefore.length} 条，删除后 ${idsAfter.length} 条`,
        );
        t.evidence('events.json', events);
      } finally {
        await updateSettings(host, {
          preferences: { translationLanguages: original.translationLanguages },
        }).catch(() => {});
        await removeHistorySince(host, startedAt).catch(() => {});
      }
    },
  },
  {
    id: 'U3',
    title: 'Quota card, plan limit, and settlement',
    async run(t) {
      const { host } = t;
      const startedAt = Date.now();
      try {
        await openHub(host, '/home');
        const auth = await authState(host);
        const card = await readQuotaCard(host);
        const quota = auth.quota;
        if (!quota) {
          t.fail('额度卡与账户套餐一致', '账户快照里没有额度');
          return;
        }
        const pro = auth.entitlement?.source === 'pro';
        const realtime = Boolean(auth.quotaBackupEnabled);
        const displayed = (used, limit) => (realtime && limit ? Math.min(used, limit) : used);
        t.check(
          '额度卡与账户套餐一致',
          card.plan === (pro ? 'pro' : 'free') &&
            (quota.wordsLimitPerPeriod === null
              ? !card.shown
              : card.shown &&
                card.limit === quota.wordsLimitPerPeriod &&
                card.used === displayed(quota.wordsUsedThisPeriod, quota.wordsLimitPerPeriod)),
          `套餐标识 ${card.plan}，额度卡${card.shown ? ` ${card.used} / ${card.limit} 字` : '不显示'}；账户 ${quota.wordsUsedThisPeriod} / ${quota.wordsLimitPerPeriod ?? '不限'}`,
        );
        const configured = configuredLimit(host, auth);
        if (configured.limit !== null && !Number.isFinite(configured.limit)) {
          t.skip('额度上限与当前套餐配置一致', `没能从产品源码读到 ${configured.source}`);
        } else {
          t.check(
            '额度上限与当前套餐配置一致',
            quota.wordsLimitPerPeriod === configured.limit,
            `账户上限 ${quota.wordsLimitPerPeriod ?? '不限'}，${configured.source} 为 ${configured.limit ?? '不限'}`,
          );
        }

        await host.editor.open();
        const run = await t.voice({ say: MEETING, expectFrontmost: host.editorName });
        const text = host.editor.get();
        const deliveredAt = run.stoppedAt + (run.deliveredMs ?? 0);
        const [latest] = await t.history(1);
        if (run.outcome !== 'inserted' || text.length === 0) {
          t.fail('已用字数按实际交付计数', `口述没有写入：${run.outcome ?? run.terminal}`);
          return;
        }
        const counted = await countWords(host, text);
        if (counted.count === null) {
          t.skip('已用字数按实际交付计数', `交付文字含脚本移植规则未覆盖的字符：${brief(text)}`);
          return;
        }
        const expectedUsed = quota.wordsUsedThisPeriod + counted.count;
        // The hub is not touched while waiting: the card has to refresh on its own.
        let refreshedMs = null;
        let account = quota;
        while (Date.now() - deliveredAt < 10_000) {
          account = (await authState(host)).quota ?? account;
          const now = await readQuotaCard(host);
          const shownUsed =
            quota.wordsLimitPerPeriod === null ? account.wordsUsedThisPeriod : now.used;
          if (shownUsed === displayed(expectedUsed, quota.wordsLimitPerPeriod)) {
            refreshedMs = Date.now() - deliveredAt;
            break;
          }
          await sleep(300);
        }
        await sleep(1500);
        account = (await authState(host)).quota ?? account;
        const finalCard = await readQuotaCard(host);
        t.check(
          '已用字数按实际交付计数',
          account.wordsUsedThisPeriod === expectedUsed,
          `交付「${brief(text, 60)}」按${counted.source}计 ${counted.count} 字（历史记录 ${latest?.wordCount ?? '无'} 字）；已用 ${quota.wordsUsedThisPeriod} → ${account.wordsUsedThisPeriod}`,
        );
        if (quota.wordsLimitPerPeriod === null) {
          t.skip('额度卡已用字数 10 秒内刷新', 'Pro 账户不显示额度卡；需用 Free 测试账户执行本项');
        } else if (realtime && quota.wordsUsedThisPeriod >= quota.wordsLimitPerPeriod) {
          t.skip(
            '额度卡已用字数 10 秒内刷新',
            '账户本周额度已用完，额度卡封顶显示，看不出增长；需用未用完额度的账户执行本项',
          );
        } else {
          t.check(
            '额度卡已用字数 10 秒内刷新',
            refreshedMs !== null,
            refreshedMs !== null
              ? `交付后 ${refreshedMs} ms 内显示 ${finalCard.used} 字`
              : `10 秒后仍显示 ${finalCard.used} 字，应为 ${displayed(expectedUsed, quota.wordsLimitPerPeriod)} 字`,
          );
        }
        t.evidence('events.json', run.events);
      } finally {
        await removeHistorySince(host, startedAt).catch(() => {});
      }
    },
  },
];
