/**
 * Mobile acceptance cases that drive the Pressay application itself: onboarding, account, dictionary,
 * history retention, the Android input method gate, and Android installation. Shared by the iPhone,
 * Android and HarmonyOS runners; a case only talks to the host described in `host-contract.md`.
 *
 * Options read from `host.options`:
 *   accounts.primary          the account the device is signed in to between cases
 *                             (default: the development test account)
 *   accounts.secondary        the second account (default: the development billing test account)
 *   accounts.deleteSecondary  true allows deleting and re-creating the secondary account. Onboarding
 *                             can only start from an account that never onboarded on this platform,
 *                             and deletion is the only supported way to get one (default: false)
 *   packages.candidate        path of the candidate package (I3, I4)
 *   packages.previous         path of the previous release package (I4)
 *   packages.candidateVersion version name the candidate must report (I3, I4)
 *
 * Only the two development test accounts have a fixed verification code; any other address gets a
 * random code by mail, which a script cannot read. The code is read at run time from the
 * development account package and is never written to output or evidence.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brief } from '../report.mjs';
import { sleep } from './util.mjs';

const PRODUCT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
/** Where the development server takes its test accounts and their fixed verification code from. */
const DEV_ACCOUNT_SOURCE = 'packages/dev-account/code/src/test-accounts.ts';

/** Visible strings of the Simplified Chinese interface, each with the source file that defines it. */
const TEXT = {
  // apps/mobile/src/app/App.tsx (bottom tabs)
  tabHome: '首页',
  tabHistory: '历史记录',
  tabDictionary: '词典',
  tabAccount: '账户',
  // apps/mobile/src/app/screens/AuthScreen.tsx, apps/mobile/src/ui/curated-localizations.json (mobile.auth.*)
  authTitle: '登录 Pressay',
  authEmail: '邮箱',
  authSend: '获取验证码',
  authCodeTitle: '输入验证码',
  authCode: '6 位验证码',
  authVerify: '登录',
  authChangeEmail: '更换邮箱',
  // apps/mobile/src/app/screens/PrivacyConsentScreen.tsx
  consentTitle: '隐私优先设计',
  consentAgree: '同意并继续',
  // apps/mobile/src/app/screens/PermissionPages.tsx
  microphoneTitle: '开启麦克风权限',
  microphoneDeniedTitle: '允许麦克风访问',
  keyboardTitle: '设置 Pressay 键盘',
  keyboardIncompleteTitle: '设置未完成',
  fullAccessTitle: '允许完全访问',
  // apps/mobile/src/app/screens/OnboardingScreen.tsx, apps/mobile/src/app/screens/HomeScreen.tsx
  switchTitleAndroid: '切换到 Pressay',
  switchTitleIos: '切换键盘以激活 Pressay',
  typingTitle: '添加打字键盘',
  typingAdd: '添加新键盘',
  introStart: '开始体验',
  spokenTitle: '你通常说什么语言？',
  spokenPick: '选择常用语言',
  spokenSearch: '搜索语言',
  recommended: ' · 推荐',
  confirmContinue: '确认并继续',
  skip: '跳过',
  proceed: '继续',
  finishStart: '开始使用',
  commandInput: '指令练习文本',
  // apps/mobile/src/ui/curated-localizations.json (mobile.onboarding.*)
  practiceInput: '口述练习输入框',
  practiceSample:
    '嗨 Anna，这是我的购物清单，香蕉、燕麦奶、白巧克力……哦，其实是黑巧克力。谢谢，Jack。',
  practiceSuccess: '自动为你格式化电子邮件',
  translationTitle: '想翻译成什么语言？',
  translationInput: '翻译练习输入框',
  translationSample: '我大约 10 分钟后就到。',
  translationSuccess: '即时把你说的话翻译成目标语言',
  commandInstruction: '帮我写一条消息，告诉 Anna 我会晚到十分钟。',
  commandSuccess: '按你说的要求把内容写好',
  successPrefix: '看看 Pressay',
  translationAdd: '添加语言',
  // packages/contracts/src/common/language-catalog.generated.ts (names shown in the interface language)
  chinese: '中文',
  english: '英语',
  japanese: '日语',
  japaneseQuery: 'Japanese',
  englishTarget: '英语（美国）',
  // apps/mobile/src/keyboard/translation-language-names.localized.ts (block on the keyboard, native name)
  englishBlock: 'English (United States)',
  // apps/mobile/src/domain/keyboard-catalog.ts (names in lists, glyphs on the keyboard's switch bar)
  keyboardEnglish: 'English (US)',
  keyboardChinese: '简体中文',
  keyboardDutch: 'Nederlands (Nederland)',
  glyphEnglish: 'EN',
  glyphChinese: '拼',
  glyphDutch: 'NL',
  // apps/mobile/src/keyboard/strings.localized.ts
  glyphVoice: '语音',
  // apps/mobile/src/app/screens/AccountScreen.tsx, AccountSettingsScreen.tsx
  settings: '设置',
  accountSettingsTitle: '账户设置',
  signOut: '退出登录',
  signOutTitle: '要退出 Pressay 吗？',
  deleteAccount: '删除账户',
  planFree: 'Free',
  planPro: 'Pro',
  // apps/mobile/src/app/screens/DeleteAccountScreen.tsx, curated-localizations.json (mobile.account.delete.*)
  deleteHeading: '永久删除账户？',
  deleteEmail: '账户邮箱',
  deleteSend: '发送验证码',
  deleteConfirm: '永久删除',
  cancel: '取消',
  // apps/mobile/src/app/screens/SettingsScreen.tsx, KeyboardsScreen.tsx
  settingsKeyboards: 'Pressay 键盘',
  spokenRow: '常用口述语言',
  // apps/mobile/src/ui/primitives.tsx (sheet and dialog close button)
  close: '关闭',
  // apps/mobile/src/app/features/dictionary/DictionaryScreen.tsx
  dictionaryAdd: '添加到词典',
  dictionaryField: '添加新单词',
  dictionarySubmit: '添加单词',
  dictionaryDuplicate: '这个词已经在词典里',
  dictionaryInvalid: '词条至少两个字符',
  // apps/mobile/src/app/features/history/HistoryScreen.tsx, curated-localizations.json (mobile.history.*)
  keepTitle: '保存历史',
  keepForever: '永久',
  keepDay: '24 小时',
  keepNone: '不保存',
  shortenTitle: '缩短保存时长？',
  shortenConfirm: '缩短并删除旧记录',
  historyOff: '历史已关闭',
  // apps/mobile/src/app/screens/HomeScreen.tsx (a statistic only the home page shows)
  homeStat: '累计字数',
  // UNVERIFIED: the notice the keyboard shows while signed out. The app's own message is
  // '请先打开 Pressay 登录' (apps/mobile/src/app/AppProvider.tsx); the Android keyboard has
  // '登录状态已失效' and the action '打开 Pressay' (android/app/src/main/res/values-zh-rCN/strings.xml).
  keyboardSignInHints: ['登录', '打开 Pressay'],
};

const REASON = {
  packages: '未提供安装包路径',
  hold: '契约没有扣住并稍后放行单个语音任务结果的手段（只能整体断开应用到后端的通路）',
  unreached: '前置步骤未成立，未走到这一步',
  errored: '脚本在此之前出错，未判',
};

/** The platform or the environment cannot do what the criteria need; `reason` goes into the report. */
class Unscriptable extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'Unscriptable';
    this.reason = reason;
  }
}

/** Sign-in could not be driven on this platform or for this address. */
class SignInUnavailable extends Unscriptable {
  constructor(reason) {
    super(reason);
    this.name = 'SignInUnavailable';
  }
}

// --- small helpers ---------------------------------------------------------------------------------

async function until(probe, { timeout = 15_000, every = 500 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() >= deadline) return null;
    await sleep(every);
  }
}

/** Reason a capability such as `app.fill` is missing on this host, or null when it is there. */
function lacks(host, ...capabilities) {
  for (const capability of capabilities) {
    const parts = capability.split('.');
    const method = parts[parts.length - 1];
    const declared = host.limits?.[capability] ?? host.limits?.[method];
    if (declared) return declared;
    let value = host;
    for (const part of parts) value = value?.[part];
    if (typeof value !== 'function') return `本平台的宿主未提供 ${capability}`;
  }
  return null;
}

function demand(host, ...capabilities) {
  const reason = lacks(host, ...capabilities);
  if (reason) throw new Unscriptable(reason);
}

async function press(t, text, where = 'app') {
  const result = await t.host[where].tap(text);
  if (!result?.ok) throw new Error(`cannot tap "${text}": ${result?.error ?? 'no result'}`);
}

const exactly = (labels, text) => labels.some((label) => label.trim() === text);
const containing = (labels, text) => labels.some((label) => label.includes(text));
const sameList = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const condensed = (text) => text.replace(/[\p{P}\s]/gu, '');

/** Wraps a case so that every criterion it names ends up with a check or an explicit not-judged entry. */
function defineCase({ criteria, run, ...rest }) {
  const names = Object.values(criteria);
  const fill = (t, reason) => {
    for (const name of names) {
      if (!t.checks.some((check) => check.name === name)) t.skip(name, reason);
    }
  };
  return {
    ...rest,
    async run(t) {
      try {
        await run(t, criteria);
      } catch (error) {
        if (!(error instanceof Unscriptable)) {
          fill(t, REASON.errored);
          throw error;
        }
        fill(t, error.reason);
        return;
      }
      fill(t, REASON.unreached);
    },
  };
}

// --- accounts and the development verification code ---------------------------------------------------

let devAccountCache = null;
function devAccounts() {
  if (devAccountCache) return devAccountCache;
  let source;
  try {
    source = readFileSync(path.join(PRODUCT_ROOT, DEV_ACCOUNT_SOURCE), 'utf8');
  } catch {
    throw new SignInUnavailable(`读不到开发测试账户定义（${DEV_ACCOUNT_SOURCE}）`);
  }
  const pick = (name) => new RegExp(`${name}\\s*=\\s*'([^']+)'`, 'u').exec(source)?.[1] ?? null;
  devAccountCache = {
    primary: pick('DF_DEV_TEST_ACCOUNT_EMAIL'),
    secondary: pick('DF_DEV_BILLING_TEST_ACCOUNT_EMAIL'),
    code: pick('DF_DEV_TEST_ACCOUNT_OTP'),
  };
  return devAccountCache;
}

function accountsOf(host) {
  const defaults = devAccounts();
  const chosen = host.options?.accounts ?? {};
  return {
    primary: chosen.primary ?? defaults.primary,
    secondary: chosen.secondary ?? defaults.secondary,
    deleteSecondary: chosen.deleteSecondary === true,
  };
}

/** The fixed development code for `email`; never logged, never put into check details. */
function verificationCode(email) {
  const defaults = devAccounts();
  const fixed = [defaults.primary, defaults.secondary].filter(Boolean);
  if (!defaults.code || !fixed.includes(email.trim().toLowerCase())) {
    throw new SignInUnavailable(
      `开发服务端只给 ${fixed.join('、')} 固定验证码；${email} 的验证码只经邮件或本机通知送达，脚本读不到`,
    );
  }
  return defaults.code;
}

/** A six-digit code that is certainly not the right one. */
const wrongCode = (code) => code.replace(/\d/gu, (digit) => String((Number(digit) + 1) % 10));

function requireDeletableSecondary(host) {
  const accounts = accountsOf(host);
  if (!accounts.deleteSecondary) {
    throw new Unscriptable(
      '未允许删除第二测试账户（options.accounts.deleteSecondary）：引导与新账户状态只能从删除后重建的账户取得，重置某账户的引导进度没有受支持的接口',
    );
  }
  if (!accounts.secondary || accounts.secondary === accounts.primary) {
    throw new Unscriptable('第二测试账户未配置，或与主账户相同');
  }
  return accounts;
}

// --- where the application is ---------------------------------------------------------------------------

const PERMISSION_PAGES = ['microphone', 'addKeyboard', 'fullAccess', 'switch'];
const PRACTICE_PAGES = ['practice', 'translationPractice', 'commandPractice'];

function pageOf(labels) {
  const has = (text) => containing(labels, text);
  if (has(TEXT.authTitle) || has(TEXT.authChangeEmail)) return 'auth';
  if (has(TEXT.consentAgree)) return 'consent';
  // The home page's own permission pages keep the bottom tabs; onboarding has none.
  if (exactly(labels, TEXT.tabHistory) && exactly(labels, TEXT.tabDictionary)) return 'home';
  if (has(TEXT.microphoneTitle) || has(TEXT.microphoneDeniedTitle)) return 'microphone';
  if (has(TEXT.typingTitle)) return 'typing';
  if (has(TEXT.keyboardTitle) || has(TEXT.keyboardIncompleteTitle)) return 'addKeyboard';
  if (has(TEXT.switchTitleAndroid) || has(TEXT.switchTitleIos)) return 'switch';
  if (has(TEXT.fullAccessTitle)) return 'fullAccess';
  if (has(TEXT.introStart)) return 'intro';
  if (has(TEXT.spokenTitle)) return 'spoken';
  if (has(TEXT.translationTitle)) return 'translationLanguage';
  if (has(TEXT.practiceInput) || has(TEXT.practiceSample) || has(TEXT.practiceSuccess))
    return 'practice';
  if (has(TEXT.translationInput) || has(TEXT.translationSample) || has(TEXT.translationSuccess))
    return 'translationPractice';
  if (has(TEXT.commandInput) || has(TEXT.commandInstruction) || has(TEXT.commandSuccess))
    return 'commandPractice';
  if (has(TEXT.finishStart)) return 'finish';
  return 'unknown';
}

async function where(t) {
  return pageOf(await t.host.app.labels());
}

/** The page once the application has settled on one (launch and account loading show a bare logo). */
async function settled(t, timeout = 20_000) {
  return (
    (await until(
      async () => {
        const page = await where(t);
        return page === 'unknown' ? null : page;
      },
      { timeout },
    )) ?? 'unknown'
  );
}

async function expectPage(t, page, timeout = 15_000) {
  const reached = await until(async () => (await where(t)) === page, { timeout });
  if (!reached) throw new Error(`expected page ${page}, the application shows ${await where(t)}`);
}

/** The button that moves an onboarding page forward without doing its exercise. */
async function forward(t, page) {
  const labels = await t.host.app.labels();
  switch (page) {
    case 'consent':
      return press(t, TEXT.consentAgree);
    case 'intro':
      return press(t, TEXT.introStart);
    case 'spoken':
    case 'translationLanguage':
      return press(t, TEXT.confirmContinue);
    case 'finish':
      return press(t, TEXT.finishStart);
    case 'typing':
    case 'practice':
    case 'translationPractice':
    case 'commandPractice':
      return press(t, exactly(labels, TEXT.skip) ? TEXT.skip : TEXT.proceed);
    default:
      throw new Error(`no way forward from page ${page}`);
  }
}

/** Taps through onboarding until `target` shows. Permission pages must pass on their own. */
async function advanceTo(t, target, seen = []) {
  for (let step = 0; step < 24; step += 1) {
    const page = await settled(t);
    seen.push(page);
    if (page === target) return seen;
    if (page === 'auth' || page === 'home' || page === 'unknown') {
      throw new Error(`cannot reach ${target}: the application shows ${page}`);
    }
    if (PERMISSION_PAGES.includes(page)) {
      const passed = await until(async () => (await where(t)) !== page, { timeout: 8_000 });
      if (!passed) throw new Error(`cannot reach ${target}: onboarding waits on ${page}`);
      continue;
    }
    await forward(t, page);
    await until(async () => (await where(t)) !== page, { timeout: 8_000 });
  }
  throw new Error(`cannot reach ${target} within the step budget`);
}

async function practiceKeyboard(t) {
  const up = await until(() => t.host.keyboard.has(t.host.labels.START), { timeout: 12_000 });
  if (!up) throw new Error('the Pressay voice keyboard did not appear on the practice page');
}

// --- sign-in, sign-out, deletion ----------------------------------------------------------------------

/**
 * Signs in on the sign-in screen with the e-mail code flow, which stays inside the application on
 * every platform (Google and Apple hand over to a web page and are not driven here).
 * No screenshot is taken while the code is on screen.
 */
async function signIn(t, email) {
  const { host } = t;
  const reason = lacks(host, 'app.fill', 'app.tap', 'app.labels');
  if (reason) throw new SignInUnavailable(reason);
  const code = verificationCode(email);
  if ((await settled(t)) !== 'auth') throw new Error('sign-in needs the sign-in screen');
  if (await host.app.has(TEXT.authChangeEmail)) await press(t, TEXT.authChangeEmail);
  await host.app.fill(TEXT.authEmail, email);
  await press(t, TEXT.authSend);
  const asked = await until(() => host.app.has(TEXT.authCodeTitle), { timeout: 20_000 });
  if (asked) {
    // UNVERIFIED: the six code cells sit on one hidden input labelled '6 位验证码'; `fill` must reach it.
    await host.app.fill(TEXT.authCode, code);
    await press(t, TEXT.authVerify);
  } else if (host.app.typeFocused && (await host.app.labels()).length === 0) {
    // A screen the host cannot read at all (the Android code page never goes idle for uiautomator
    // while its caret blinks). The code input takes focus on its own, so the code is typed into
    // it; whether sign-in worked is judged by leaving the sign-in screen below.
    await host.app.typeFocused(code);
    await sleep(1500);
    if (await host.app.has(TEXT.authVerify)) await press(t, TEXT.authVerify);
    t.note('验证码页', '界面读不到，验证码按自动聚焦的输入框直接键入');
  } else {
    throw new SignInUnavailable('请求验证码后没有进入验证码页（开发后端不可达或拒绝）');
  }
  // An unreadable screen is not a page left: the code page itself may be what cannot be read.
  const left = await until(async () => !['auth', 'unknown'].includes(await where(t)), {
    timeout: 30_000,
  });
  if (!left) throw new SignInUnavailable('提交验证码后仍停在登录页');
}

/** Leaves detail pages until the bottom tabs show again. */
async function toTabs(t) {
  for (let step = 0; step < 4; step += 1) {
    if ((await where(t)) === 'home') return;
    await t.host.app.back();
    await sleep(600);
  }
  throw new Error('could not get back to the tabs');
}

async function currentEmail(t) {
  await t.host.app.tab(TEXT.tabAccount);
  return (await t.host.app.labels()).find((label) => label.includes('@'))?.trim() ?? null;
}

async function openAccountSettings(t) {
  const email = await currentEmail(t);
  if (!email) throw new Error('the account page shows no e-mail row');
  await press(t, email);
  const open = await until(() => t.host.app.has(TEXT.accountSettingsTitle), { timeout: 8_000 });
  if (!open) throw new Error('account settings did not open');
  return email;
}

/** Signs out from the home pages. The confirmation dialog repeats the label of the page's button. */
async function signOut(t) {
  const { host } = t;
  await openAccountSettings(t);
  await press(t, TEXT.signOut);
  const asked = await until(() => host.app.has(TEXT.signOutTitle), { timeout: 8_000 });
  if (!asked) throw new Error('the sign-out confirmation did not appear');
  // UNVERIFIED: two elements carry '退出登录' now (the page's button under the dialog and the
  // dialog's button); the host has to resolve the tap to the dialog's.
  await press(t, TEXT.signOut);
  const out = await until(async () => (await where(t)) === 'auth', { timeout: 20_000 });
  if (!out) throw new Error('still signed in after confirming sign-out');
}

async function openDeleteAccount(t) {
  await openAccountSettings(t);
  await press(t, TEXT.deleteAccount);
  const open = await until(() => t.host.app.has(TEXT.deleteHeading), { timeout: 8_000 });
  if (!open) throw new Error('the delete-account page did not open');
}

/** On the delete-account page: types the address and asks for the code. */
async function requestDeletionCode(t, email) {
  await t.host.app.fill(TEXT.deleteEmail, email);
  await press(t, TEXT.deleteSend);
  const asked = await until(() => t.host.app.has(TEXT.authCodeTitle), { timeout: 20_000 });
  if (!asked) throw new Error('the deletion code page did not appear');
}

/** On the deletion code page: submits `code`. No screenshot while the code is on screen. */
async function submitDeletionCode(t, code) {
  await t.host.app.fill(TEXT.authCode, code);
  // UNVERIFIED: the sentence above the cells also contains '永久删除'; the host has to resolve the
  // tap to the button.
  await press(t, TEXT.deleteConfirm);
}

/** Deletes the signed-in account through the interface; ends on the sign-in screen. */
async function deleteAccount(t, email) {
  await openDeleteAccount(t);
  await requestDeletionCode(t, email);
  await submitDeletionCode(t, verificationCode(email));
  const out = await until(async () => (await where(t)) === 'auth', { timeout: 40_000 });
  if (!out) throw new Error('the account was not deleted: the application did not sign out');
}

/**
 * Leaves the device signed in to the secondary account as a newly created account on its consent
 * page: whatever state the address had, it is completed, deleted, and signed in again.
 */
async function freshSecondary(t) {
  const { host } = t;
  const { secondary } = requireDeletableSecondary(host);
  demand(host, 'app.fill', 'app.tab', 'app.kill');
  await host.app.open();
  if ((await settled(t)) !== 'auth') {
    await advanceTo(t, 'home');
    await signOut(t);
  }
  await signIn(t, secondary);
  await advanceTo(t, 'home');
  await deleteAccount(t, secondary);
  await signIn(t, secondary);
  await expectPage(t, 'consent');
  return secondary;
}

/** From any onboarding page of the secondary account: delete it and sign in again as a new account. */
async function renewSecondary(t, email) {
  await advanceTo(t, 'home');
  await deleteAccount(t, email);
  await signIn(t, email);
  await expectPage(t, 'consent');
}

/** Best effort: signed in to the primary account, onboarding complete, on the home tab. */
async function ensurePrimary(t) {
  const { host } = t;
  const { primary } = accountsOf(host);
  if (!lacks(host, 'device.network')) await host.device.network('online');
  await host.app.open();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const page = await settled(t);
    if (page === 'auth') {
      await signIn(t, primary);
    } else if (page === 'home') {
      const email = await currentEmail(t);
      if (email?.toLowerCase().includes(primary)) {
        await host.app.tab(TEXT.tabHome);
        return;
      }
      await signOut(t);
    } else {
      await advanceTo(t, 'home');
    }
  }
  throw new Error('could not return to the primary account');
}

/** Runs `body`, then puts the device back on the primary account whatever happened. */
async function restoring(t, body, cleanup) {
  try {
    await body();
  } finally {
    try {
      if (cleanup) await cleanup();
      await ensurePrimary(t);
    } catch (error) {
      t.note('restore', `未能恢复到主账户：${error instanceof Error ? error.message : error}`);
    }
  }
}

// --- practice pages ----------------------------------------------------------------------------------

/** Labels that are page furniture after a practice result arrived, not the result itself. */
const practiceFurniture = (label) =>
  [TEXT.proceed, TEXT.skip].includes(label.trim()) ||
  [TEXT.successPrefix, TEXT.practiceSuccess, TEXT.translationSuccess, TEXT.commandSuccess].some(
    (text) => label.includes(text),
  );

/**
 * The practice field's text: what is on screen now and was not when the page was entered.
 * UNVERIFIED: the contract has no reader for one field's value, so this relies on `labels()`
 * listing the field's text as one entry with its line breaks.
 */
async function practiceText(t, baseline) {
  const labels = await t.host.app.labels();
  return labels
    .filter((label) => !baseline.includes(label) && !practiceFurniture(label))
    .sort((left, right) => right.length - left.length)[0]
    ?.trim();
}

/** The sentence the page asks to be read: the longest text on the page that is not an instruction. */
function sampleOnScreen(labels, expected) {
  const shown = labels.find((label) => label.includes(expected));
  if (shown) return expected;
  return (
    labels
      .filter((label) => !/[{}]|点击|点一下|按住|语音键/u.test(label))
      .sort((left, right) => right.length - left.length)[0] ?? expected
  );
}

/** One voice task on a practice page with the real keyboard; the microphone file carries the speech. */
async function practiceRun(t, { mode = 'dictation', say, silence, block, wait = 30 }) {
  const { host } = t;
  const { START, STOP, COMMAND } = host.labels;
  const baseline = await host.app.labels();
  const rendered = await (silence ? host.speech.silence(silence) : host.speech.render(say));
  await host.speech.load(rendered.file);
  const before = (await practiceText(t, baseline)) ?? '';
  const started =
    mode === 'translation'
      ? await host.keyboard.hold(START, { seconds: 1, slideTo: block, release: 'on' })
      : await host.keyboard.tap(mode === 'command' ? COMMAND : START);
  if (!started?.ok) throw new Error(`cannot start ${mode}: ${started?.error ?? 'no result'}`);
  await sleep((rendered.seconds + 1.2) * 1000);
  const recording = await host.keyboard.has(STOP);
  const during = (await practiceText(t, baseline)) ?? '';
  let after = during;
  let changedMs = null;
  if (recording) {
    await host.keyboard.tap(STOP);
    const stoppedAt = Date.now();
    while (Date.now() - stoppedAt < wait * 1000) {
      after = (await practiceText(t, baseline)) ?? '';
      if (after !== during) {
        changedMs = Date.now() - stoppedAt;
        break;
      }
      await sleep(300);
    }
  }
  return { before, during, after, recording, changedMs, seen: started.during ?? [] };
}

const unlocked = async (t) => exactly(await t.host.app.labels(), TEXT.proceed);

/** Makes sure English is among the translation targets on the onboarding page, then confirms. */
async function confirmTranslationTargets(t) {
  const { host } = t;
  await expectPage(t, 'translationLanguage');
  if (!(await host.app.has(TEXT.english))) {
    await press(t, TEXT.translationAdd);
    await sleep(800);
    await press(t, TEXT.englishTarget);
    await sleep(800);
  }
  const listed = (await host.app.labels()).filter((label) => label.includes(TEXT.english));
  await press(t, TEXT.confirmContinue);
  return listed;
}

/** From the dictation practice page: does all three exercises for real and stops on the last page. */
async function completePractices(t) {
  const { host } = t;
  demand(host, 'keyboard.hold');
  if (host.limits?.command) throw new Unscriptable(host.limits.command);
  await expectPage(t, 'practice');
  await practiceKeyboard(t);
  const dictation = await practiceRun(t, {
    say: sampleOnScreen(await host.app.labels(), TEXT.practiceSample),
  });
  const dictationUnlocked = await unlocked(t);
  if (dictationUnlocked) await press(t, TEXT.proceed);
  await confirmTranslationTargets(t);
  await expectPage(t, 'translationPractice');
  await practiceKeyboard(t);
  const translation = await practiceRun(t, {
    mode: 'translation',
    block: TEXT.englishBlock,
    say: sampleOnScreen(await host.app.labels(), TEXT.translationSample),
  });
  const translationUnlocked = await unlocked(t);
  if (translationUnlocked) await press(t, TEXT.proceed);
  await expectPage(t, 'commandPractice');
  await practiceKeyboard(t);
  const command = await practiceRun(t, {
    mode: 'command',
    wait: 45,
    say: sampleOnScreen(await host.app.labels(), TEXT.commandInstruction),
  });
  const commandUnlocked = await unlocked(t);
  if (commandUnlocked) await press(t, TEXT.proceed);
  return {
    dictation,
    translation,
    command,
    unlocked: dictationUnlocked && translationUnlocked && commandUnlocked,
  };
}

// --- home pages ---------------------------------------------------------------------------------------

const delivered = (run) =>
  run.after.startsWith(run.before) ? run.after.slice(run.before.length) : run.after;

/** One dictation into the external target with the keyboard; returns what was written. */
async function dictateInTarget(t, say) {
  await t.host.target.open();
  const run = await t.voice({ say });
  return { ...run, added: delivered(run) };
}

async function addWord(t, word) {
  const { host } = t;
  await host.app.tab(TEXT.tabDictionary);
  await press(t, TEXT.dictionaryAdd);
  const open = await until(() => host.app.has(TEXT.dictionarySubmit), { timeout: 8_000 });
  if (!open) throw new Error('the add-word dialog did not open');
  await host.app.fill(TEXT.dictionaryField, word);
  await press(t, TEXT.dictionarySubmit);
  await sleep(1000);
  const labels = await host.app.labels();
  const rejected = [TEXT.dictionaryDuplicate, TEXT.dictionaryInvalid].find((text) =>
    containing(labels, text),
  );
  if (containing(labels, TEXT.dictionarySubmit)) await press(t, TEXT.cancel);
  return { accepted: !rejected && !containing(labels, TEXT.dictionarySubmit), rejected };
}

const letters = (count) =>
  Array.from({ length: count }, () =>
    String.fromCharCode(97 + Math.floor(Math.random() * 26)),
  ).join('');

async function addKeyboardInSettings(t, name) {
  const { host } = t;
  await host.app.tab(TEXT.tabAccount);
  await press(t, TEXT.settings);
  await press(t, TEXT.settingsKeyboards);
  await press(t, TEXT.typingAdd);
  await sleep(800);
  await press(t, name);
  await sleep(800);
  await toTabs(t);
}

/** Glyphs of the typing keyboards on the Pressay keyboard's switch bar. */
async function switchBar(t) {
  const labels = await t.host.keyboard.labels();
  return {
    voice: exactly(labels, TEXT.glyphVoice),
    english: exactly(labels, TEXT.glyphEnglish),
    chinese: exactly(labels, TEXT.glyphChinese),
    dutch: exactly(labels, TEXT.glyphDutch),
  };
}

async function hasTypingKeyboard(t) {
  const bar = await switchBar(t);
  return bar.english || bar.chinese || bar.dutch;
}

/**
 * History rows as `time|text`, so two rows with the same words stay apart; hosts without
 * `app.historyRows` give the texts only.
 */
async function historyIds(host, limit) {
  if (typeof host.app.historyRows !== 'function') return host.app.history(limit);
  await host.app.history(1);
  return (await host.app.historyRows(limit)).map((row) => `${row.time}|${row.text}`);
}
const idText = (row) => row.slice(row.indexOf('|') + 1);

/**
 * The dictionary once it no longer changes between cold starts: a start syncs the account's
 * words, including those another device added since the app last ran.
 */
async function syncedDictionary(t) {
  const { host } = t;
  let words = await host.app.dictionary();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await host.app.kill();
    await host.app.open();
    await toTabs(t);
    await sleep(4000);
    const again = await host.app.dictionary();
    if (sameList(again, words)) return again;
    words = again;
  }
  return words;
}

/** Sets the history retention from the history tab; returns whether the shorten dialog appeared. */
async function chooseRetention(t, option, { confirm = true } = {}) {
  const { host } = t;
  await host.app.tab(TEXT.tabHistory);
  await press(t, TEXT.keepTitle);
  await sleep(800);
  await press(t, option);
  const asked = Boolean(await until(() => host.app.has(TEXT.shortenTitle), { timeout: 2_500 }));
  if (asked) await press(t, confirm ? TEXT.shortenConfirm : TEXT.cancel);
  await sleep(800);
  // A cancelled choice leaves the sheet open.
  if (exactly(await host.app.labels(), TEXT.close)) await press(t, TEXT.close);
  await sleep(500);
  return asked;
}

/** The retention the history tab's row shows. */
async function retentionShown(t) {
  await t.host.app.tab(TEXT.tabHistory);
  // Right after a choice the sheet is still closing and the row not yet back on screen.
  let shown;
  await until(
    async () => {
      const labels = await t.host.app.labels();
      shown = [TEXT.keepForever, TEXT.keepDay, TEXT.keepNone].find((text) => exactly(labels, text));
      return Boolean(shown);
    },
    { timeout: 8_000 },
  );
  return shown;
}

/** What the keyboard does when its voice key is tapped while nobody is signed in. */
async function signedOutKeyboard(t) {
  const { host } = t;
  await host.target.open();
  const before = await host.target.text();
  await host.speech.load((await host.speech.render('现在没有登录不应该开始录音')).file);
  await host.keyboard.tap(host.labels.START);
  await sleep(2500);
  const labels = await host.keyboard.labels();
  const recording = await host.keyboard.has(host.labels.STOP);
  if (recording) await host.keyboard.tap(host.labels.CANCEL);
  return {
    recording,
    hinted: TEXT.keyboardSignInHints.some((hint) => containing(labels, hint)),
    unchanged: (await host.target.text()) === before,
    labels,
  };
}

// --- cases ----------------------------------------------------------------------------------------------

const O2 = defineCase({
  id: 'O2',
  title: 'Privacy consent before onboarding',
  standalone: true,
  criteria: {
    shown: '用本机尚未同意数据发送的账户登录后停在前置同意页',
    held: '未同意时不进入权限或练习流程（停留并重开后仍在同意页）',
    continued: '同意后按当前账户的引导状态及设备权限继续',
  },
  async run(t, C) {
    const { host } = t;
    await restoring(t, async () => {
      await freshSecondary(t);
      t.check(C.shown, (await where(t)) === 'consent');
      await t.shot('consent');
      await sleep(5000);
      const stayed = (await where(t)) === 'consent';
      await host.app.kill();
      await host.app.open();
      const page = await settled(t);
      t.check(C.held, stayed && page === 'consent', `重开后页面：${page}`);
      await press(t, TEXT.consentAgree);
      const next = await until(
        async () => {
          const now = await where(t);
          return now !== 'consent' && now !== 'unknown' ? now : null;
        },
        { timeout: 15_000 },
      );
      await t.shot('after-consent');
      // A new account continues in onboarding: a permission page the device still lacks, or, with
      // microphone and keyboard already set up, the first page after the permission pages.
      t.check(C.continued, [...PERMISSION_PAGES, 'typing'].includes(next), `同意后页面：${next}`);
    });
  },
});

const O3 = defineCase({
  id: 'O3',
  title: 'Typing keyboards chosen in onboarding',
  standalone: true,
  criteria: {
    preselected: '简体中文系统上默认预选英文与简体中文键盘',
    enabled: '修改后实际启用的键盘与最终选择一致',
    removed: '切换条不残留已取消的键盘',
    voice: '跳过添加打字键盘后语音键盘仍可使用',
    later: '跳过后可在设置里补加打字键盘',
  },
  async run(t, C) {
    const { host } = t;
    requireDeletableSecondary(host);
    await host.target.open();
    const original = await switchBar(t);
    if (original.dutch) {
      throw new Unscriptable(`测试机切换条上已有 ${TEXT.keyboardDutch}，无法用它判定跳过与补加`);
    }
    await restoring(
      t,
      async () => {
        // Skipping: one more keyboard is picked so that the page offers "skip", then skipped.
        const email = await freshSecondary(t);
        await press(t, TEXT.consentAgree);
        await advanceTo(t, 'typing');
        await press(t, TEXT.typingAdd);
        await sleep(800);
        await press(t, TEXT.keyboardDutch);
        await sleep(800);
        await press(t, TEXT.skip);
        await advanceTo(t, 'practice');
        await practiceKeyboard(t);
        const skippedBar = await switchBar(t);
        const run = await practiceRun(t, { say: TEXT.practiceSample });
        t.check(
          C.voice,
          run.recording && run.after.length > 0 && !skippedBar.dutch,
          `切换条：${JSON.stringify(skippedBar)}；练习框：${brief(run.after)}`,
        );
        await advanceTo(t, 'home');
        await addKeyboardInSettings(t, TEXT.keyboardDutch);
        await host.target.open();
        const addedBar = await switchBar(t);
        t.check(C.later, addedBar.dutch, `切换条：${JSON.stringify(addedBar)}`);

        // Changing the preselection: English and the keyboard added above are unchecked.
        await host.app.open();
        await renewSecondary(t, email);
        await press(t, TEXT.consentAgree);
        await advanceTo(t, 'typing');
        const listed = await host.app.labels();
        await t.shot('typing-keyboards');
        t.check(
          C.preselected,
          containing(listed, TEXT.keyboardEnglish) && containing(listed, TEXT.keyboardChinese),
          '勾选状态读不到，按两项均列出判定',
        );
        await press(t, TEXT.keyboardEnglish);
        await press(t, TEXT.keyboardDutch);
        await press(t, TEXT.proceed);
        await advanceTo(t, 'practice');
        await practiceKeyboard(t);
        const bar = await switchBar(t);
        await t.shot('switch-bar');
        t.check(C.enabled, bar.voice && bar.chinese, `切换条：${JSON.stringify(bar)}`);
        t.check(C.removed, !bar.english && !bar.dutch, `切换条：${JSON.stringify(bar)}`);
      },
      async () => t.note('keyboards-before', original),
    );
    // The keyboard list belongs to the device, not the account: put English back when it was there.
    try {
      await host.target.open();
      const now = await switchBar(t);
      t.note('keyboards-after', now);
      await host.app.open();
      if (original.english && !now.english) {
        await addKeyboardInSettings(t, TEXT.keyboardEnglish);
        await host.app.tab(TEXT.tabHome);
      }
    } catch (error) {
      t.note('keyboards-restore', `未能加回 ${TEXT.keyboardEnglish}：${error.message}`);
    }
  },
});

/** The settings row that lists the account's spoken languages. */
async function spokenLanguagesInSettings(t) {
  const { host } = t;
  await host.app.tab(TEXT.tabAccount);
  await press(t, TEXT.settings);
  await until(() => host.app.has(TEXT.spokenRow), { timeout: 8_000 });
  const labels = await host.app.labels();
  await toTabs(t);
  // The translation targets carry a region in brackets; the spoken languages do not.
  return labels.filter(
    (label) =>
      !label.includes('（') &&
      [TEXT.chinese, TEXT.english, TEXT.japanese].some((name) => label.includes(name)),
  );
}

const O4 = defineCase({
  id: 'O4',
  title: 'Spoken languages chosen in onboarding',
  standalone: true,
  criteria: {
    defaults: '接受默认后常用语言为中文与英文',
    changed: '修改常用语言后保存的是最终选择',
    kept: '修改不会被下一页或重开引导覆盖',
    spoken: '按最终选择口述可识别并写入',
    request: '语音识别请求实际携带最终选择的语言',
  },
  async run(t, C) {
    const { host } = t;
    await restoring(t, async () => {
      const email = await freshSecondary(t);
      await press(t, TEXT.consentAgree);
      await advanceTo(t, 'spoken');
      const offered = await host.app.labels();
      await t.shot('spoken-defaults');
      await press(t, TEXT.confirmContinue);
      await advanceTo(t, 'home');
      const defaults = await spokenLanguagesInSettings(t);
      t.check(
        C.defaults,
        containing(offered, TEXT.chinese + TEXT.recommended) &&
          containing(offered, TEXT.english + TEXT.recommended) &&
          defaults.some((row) => row.includes(TEXT.chinese) && row.includes(TEXT.english)),
        `设置页：${brief(defaults.join(' ／ '))}`,
      );

      await renewSecondary(t, email);
      await press(t, TEXT.consentAgree);
      await advanceTo(t, 'spoken');
      await press(t, TEXT.spokenPick);
      await sleep(800);
      await host.app.fill(TEXT.spokenSearch, TEXT.japaneseQuery);
      await sleep(800);
      await press(t, TEXT.japanese);
      await press(t, TEXT.close);
      await sleep(800);
      // Japanese is chosen; Chinese and English stay as removable recommendations. English is removed.
      await press(t, TEXT.english + TEXT.recommended);
      await t.shot('spoken-changed');
      await press(t, TEXT.confirmContinue);
      await expectPage(t, 'practice');
      await host.app.kill();
      await host.app.open();
      const resumed = await settled(t);
      await practiceKeyboard(t);
      const run = await practiceRun(t, { say: TEXT.practiceSample });
      await advanceTo(t, 'home');
      const final = await spokenLanguagesInSettings(t);
      const row = final.find((item) => item.includes(TEXT.japanese)) ?? '';
      t.check(
        C.changed,
        row.includes(TEXT.chinese) && !row.includes(TEXT.english),
        `设置页：${brief(final.join(' ／ '))}`,
      );
      t.check(
        C.kept,
        resumed === 'practice' && row.includes(TEXT.japanese) && !row.includes(TEXT.english),
        `重开后页面：${resumed}`,
      );
      t.check(C.spoken, run.recording && /[一-鿿]/u.test(run.after), brief(run.after));
      t.skip(C.request, '脚本看不到客户端发给识别服务的语言参数，只能判定保存值与中文口述结果');
    });
  },
});

const O5 = defineCase({
  id: 'O5',
  title: 'Dictation practice completion',
  standalone: true,
  criteria: {
    onlySkip: '练习前进度条右侧只显示「跳过」',
    skipAdvances: '点击「跳过」后进入下一步',
    silent: '录音中不写字',
    written: '停止后 20 秒内写入邮件',
    paragraphs: '分段符合样例',
    correction: '最终改口符合样例',
    continueShown: '结果写入后「继续」取代「跳过」出现',
    continuePlace: '「继续」出现在「跳过」原来的位置',
    continueNeeded: '点击「继续」后才推进',
    sticky: '首次成功后再次口述失败或编辑结果，已完成状态不倒退，仍可继续',
  },
  async run(t, C) {
    const { host } = t;
    await restoring(t, async () => {
      const email = await freshSecondary(t);
      await press(t, TEXT.consentAgree);
      await advanceTo(t, 'practice');
      await practiceKeyboard(t);
      const sample = sampleOnScreen(await host.app.labels(), TEXT.practiceSample);
      t.note('sample', sample);
      const run = await practiceRun(t, { say: sample, wait: 20 });
      await t.shot('practice-result');
      t.check(C.silent, run.recording && run.during === run.before, brief(run.during));
      t.check(
        C.written,
        run.changedMs !== null && run.after.length > 0,
        run.changedMs === null ? '20 秒内练习框没有变化' : `停止后 ${run.changedMs} ms 内写入`,
      );
      if (run.after.includes('\n')) t.pass(C.paragraphs, brief(run.after));
      else if (run.after.length === 0) t.fail(C.paragraphs, '练习框为空');
      else
        t.skip(
          C.paragraphs,
          `屏幕读数里没有换行，分不清未分段还是读数丢了换行：${brief(run.after)}`,
        );
      t.check(
        C.correction,
        run.after.includes('黑巧克力') && !run.after.includes('白巧克力'),
        brief(run.after),
      );
      const labels = await host.app.labels();
      t.check(C.continueShown, exactly(labels, TEXT.proceed) && !exactly(labels, TEXT.skip));
      t.skip(C.continuePlace, '契约不提供控件位置，位置由截图 practice-result 人工核对');
      await sleep(3000);
      const waited = await where(t);

      // A failed second attempt (silence) and, where the keyboard can type, an edit of the result.
      const again = await practiceRun(t, { silence: 2, wait: 6 });
      let edited = '未编辑';
      if (!lacks(host, 'keyboard.surface', 'keyboard.keys') && (await hasTypingKeyboard(t))) {
        await host.keyboard.surface('typing');
        await host.keyboard.keys(['a', 'space']);
        await host.keyboard.surface('voice');
        edited = '已用打字面编辑';
      }
      const stillDone = await unlocked(t);
      await press(t, TEXT.proceed);
      const moved = await until(async () => (await where(t)) === 'translationLanguage', {
        timeout: 8_000,
      });
      t.check(
        C.continueNeeded,
        waited === 'practice' && Boolean(moved),
        `等待 3 秒后页面：${waited}`,
      );
      t.check(
        C.sticky,
        stillDone && Boolean(moved),
        `静音重录后练习框${again.after === again.during ? '未变' : '变化'}；${edited}`,
      );

      // Skipping needs the page untouched again, which only a new account gives.
      await renewSecondary(t, email);
      await press(t, TEXT.consentAgree);
      await advanceTo(t, 'practice');
      const fresh = await host.app.labels();
      await t.shot('practice-before');
      t.check(C.onlySkip, exactly(fresh, TEXT.skip) && !exactly(fresh, TEXT.proceed));
      await press(t, TEXT.skip);
      const next = await until(async () => (await where(t)) === 'translationLanguage', {
        timeout: 8_000,
      });
      t.check(C.skipAdvances, Boolean(next), `跳过后页面：${await where(t)}`);
    });
  },
});

const O6 = defineCase({
  id: 'O6',
  title: 'Onboarding resumes after a kill',
  standalone: true,
  criteria: {
    resumed: '强杀并重开后恢复到未完成的指令练习',
    signedIn: '不要求重登',
    notSkipped: '不跳过未完成引导',
  },
  async run(t, C) {
    const { host } = t;
    await restoring(t, async () => {
      await freshSecondary(t);
      await press(t, TEXT.consentAgree);
      await advanceTo(t, 'commandPractice');
      await host.app.kill();
      await host.app.open();
      const page = await settled(t);
      const labels = await host.app.labels();
      await t.shot('after-restart');
      t.check(C.resumed, page === 'commandPractice', `重开后页面：${page}`);
      t.check(C.signedIn, page !== 'auth', `重开后页面：${page}`);
      t.check(
        C.notSkipped,
        page === 'commandPractice' && exactly(labels, TEXT.skip) && !exactly(labels, TEXT.proceed),
        `重开后页面：${page}`,
      );
    });
  },
});

const O7 = defineCase({
  id: 'O7',
  title: 'Translation and command practice',
  standalone: true,
  criteria: {
    target: '引导中配置了不同于练习样例语言的翻译目标',
    picked: '按住麦克风胶囊上滑可选中目标语言',
    translated: '对应语言的译文写入练习框',
    faithful: '译文保留样例的数字与含义',
    translationUnlocked: '译文写入后解锁继续',
    typedOnly: '单纯输入文字不能完成指令练习',
    composed: '用「帮我写」口述写作要求后生成的正文写入空白练习框',
    commandUnlocked: '正文写入后解锁继续',
  },
  async run(t, C) {
    const { host } = t;
    const holdLimit = lacks(host, 'keyboard.hold');
    await restoring(t, async () => {
      await freshSecondary(t);
      await press(t, TEXT.consentAgree);
      await advanceTo(t, 'translationLanguage');
      const targets = await confirmTranslationTargets(t);
      await expectPage(t, 'translationPractice');
      await practiceKeyboard(t);
      const translationSample = sampleOnScreen(await host.app.labels(), TEXT.translationSample);
      t.check(
        C.target,
        targets.length > 0 && /[\u4e00-\u9fff]/u.test(translationSample),
        `目标：${brief(targets.join(' ／ '))}；样例：${brief(translationSample)}`,
      );
      if (holdLimit) {
        for (const name of [C.picked, C.translated, C.faithful, C.translationUnlocked]) {
          t.skip(name, holdLimit);
        }
      } else {
        const run = await practiceRun(t, {
          mode: 'translation',
          block: TEXT.englishBlock,
          say: translationSample,
        });
        await t.shot('translation-result');
        t.check(
          C.picked,
          run.recording && containing(run.seen, TEXT.englishBlock),
          `按住期间键盘上：${brief(run.seen.join(' ／ '))}`,
        );
        t.check(
          C.translated,
          /[a-z]{3}/iu.test(run.after) && !/[一-鿿]/u.test(run.after),
          brief(run.after),
        );
        t.check(
          C.faithful,
          /10|ten/iu.test(run.after) && /minute/iu.test(run.after),
          brief(run.after),
        );
        t.check(C.translationUnlocked, await unlocked(t));
      }
      await forward(t, 'translationPractice');
      await expectPage(t, 'commandPractice');
      await practiceKeyboard(t);

      const typingLimit =
        lacks(host, 'keyboard.surface', 'keyboard.keys') ??
        ((await hasTypingKeyboard(t)) ? null : '键盘上没有打字键盘，无法只输入文字');
      if (typingLimit) {
        t.skip(C.typedOnly, typingLimit);
      } else {
        const baseline = await host.app.labels();
        await host.keyboard.surface('typing');
        await host.keyboard.keys(['h', 'i', 'space']);
        await sleep(1500);
        const typed = (await practiceText(t, baseline)) ?? '';
        t.check(C.typedOnly, typed.length > 0 && !(await unlocked(t)), `输入：${brief(typed)}`);
        // Restarting the application resumes this page with an empty field again.
        await host.app.kill();
        await host.app.open();
        await expectPage(t, 'commandPractice');
        await practiceKeyboard(t);
        await host.keyboard.surface('voice');
      }

      if (host.limits?.command) {
        t.skip(C.composed, host.limits.command);
        t.skip(C.commandUnlocked, host.limits.command);
        return;
      }
      const instruction = sampleOnScreen(await host.app.labels(), TEXT.commandInstruction);
      const run = await practiceRun(t, { mode: 'command', say: instruction, wait: 45 });
      await t.shot('command-result');
      t.check(
        C.composed,
        run.recording &&
          run.before === '' &&
          run.after.length > 0 &&
          condensed(run.after) !== condensed(instruction),
        brief(run.after),
      );
      t.check(C.commandUnlocked, await unlocked(t));
    });
  },
});

const O8 = defineCase({
  id: 'O8',
  title: 'Completed onboarding persists',
  standalone: true,
  criteria: {
    completed: '选择翻译目标并完成三种模式的练习及引导',
    home: '强杀并重开后直接进入首页',
    history: '口述、翻译和指令练习各保留一条历史',
    once: '历史不重复创建',
  },
  async run(t, C) {
    const { host } = t;
    await restoring(t, async () => {
      await freshSecondary(t);
      await press(t, TEXT.consentAgree);
      await advanceTo(t, 'practice');
      const done = await completePractices(t);
      await expectPage(t, 'finish');
      await press(t, TEXT.finishStart);
      const home = await until(async () => (await where(t)) === 'home', { timeout: 15_000 });
      const results = [done.dictation.after, done.translation.after, done.command.after];
      t.check(
        C.completed,
        done.unlocked && Boolean(home) && results.every((text) => text.length > 0),
        results.map((text) => brief(text, 40)).join(' ／ '),
      );
      await host.app.kill();
      await host.app.open();
      const page = await settled(t);
      await t.shot('after-restart');
      t.check(C.home, page === 'home', `重开后页面：${page}`);
      const history = await host.app.history(10);
      const count = (text) =>
        history.filter((entry) => condensed(entry) === condensed(text)).length;
      t.check(
        C.history,
        results.every((text) => text.length > 0 && count(text) === 1),
        `历史 ${history.length} 条：${brief(history.join(' ／ '))}`,
      );
      t.check(C.once, history.length === 3, `历史 ${history.length} 条`);
    });
  },
});

const O9 = defineCase({
  id: 'O9',
  title: 'Android permissions and input method in onboarding',
  platforms: ['android'],
  standalone: true,
  criteria: {
    microphoneHeld: '未授予麦克风权限时停在麦克风页，不自动继续',
    microphoneRefused: '在系统弹窗里拒绝麦克风权限后仍停在麦克风页',
    microphoneGranted: '允许麦克风权限后自动继续',
    settingsOnly: '只访问输入法设置而未启用时不继续',
    selectedHeld: 'Pressay 未被选中为当前输入法时停在切换页',
    selected: '实际启用并选中 Pressay 后自动继续',
    single: '系统只有一个对应输入法',
    noFullAccess: '没有完全访问步骤',
  },
  async run(t, C) {
    const { host } = t;
    requireDeletableSecondary(host);
    demand(host, 'device.permission', 'device.inputMethod', 'device.home');
    await restoring(
      t,
      async () => {
        await freshSecondary(t);
        // Revoking a runtime permission stops the application; the consent has not been given yet.
        await host.device.permission('microphone', 'revoked');
        await host.device.inputMethod('system');
        await host.app.open();
        await expectPage(t, 'consent');
        await press(t, TEXT.consentAgree);
        const seen = [];
        await expectPage(t, 'microphone');
        seen.push('microphone');
        await sleep(4000);
        await t.shot('microphone');
        t.check(C.microphoneHeld, (await where(t)) === 'microphone');
        t.skip(C.microphoneRefused, '契约不能点系统权限弹窗里的「不允许」');
        await host.device.permission('microphone', 'granted');
        // The page reads the permission again when the application returns to the foreground.
        await host.device.home();
        await host.app.open();
        const afterMicrophone = await until(
          async () => {
            const page = await where(t);
            return page !== 'microphone' && page !== 'unknown' ? page : null;
          },
          { timeout: 10_000 },
        );
        seen.push(afterMicrophone ?? 'microphone');
        t.check(C.microphoneGranted, Boolean(afterMicrophone), `授权后页面：${afterMicrophone}`);
        t.skip(
          C.settingsOnly,
          '契约不能停用系统里已启用的 Pressay 输入法，也不能操作系统设置页，造不出「只访问未启用」',
        );
        await sleep(3000);
        const held = await where(t);
        await t.shot('switch');
        t.check(C.selectedHeld, held === 'switch', `系统输入法为当前输入法时页面：${held}`);
        await host.device.inputMethod('pressay');
        const afterSwitch = await until(
          async () => {
            const page = await where(t);
            return page !== 'switch' && page !== 'unknown' ? page : null;
          },
          { timeout: 10_000 },
        );
        seen.push(afterSwitch ?? 'switch');
        t.check(C.selected, afterSwitch === 'typing', `选中后页面：${afterSwitch}`);
        t.skip(C.single, '契约没有读取系统输入法列表的方法');
        t.check(C.noFullAccess, !seen.includes('fullAccess'), `经过：${seen.join(' → ')}`);
      },
      async () => {
        await host.device.permission('microphone', 'granted');
        await host.device.inputMethod('pressay');
      },
    );
  },
});

const A2 = defineCase({
  id: 'A2',
  title: 'Sign out, sign in again, data kept',
  criteria: {
    signedOut: '退出登录并重启 App 后保持未登录',
    noRecording: '未登录时键盘语音不录音',
    hint: '键盘提示打开 Pressay 登录',
    home: '用原账户重新登录后直接进入首页，不重复引导',
    data: '退出前的历史与词典完整保留',
    lateBody: '退出重登后释放的旧任务结果不写入正文',
    lateHistory: '退出重登后释放的旧任务结果不写入历史或用量',
    lateState: '旧任务不覆盖重登后的状态',
  },
  async run(t, C) {
    const { host } = t;
    demand(host, 'app.fill', 'app.tab', 'app.kill', 'app.dictionary');
    const { primary } = accountsOf(host);
    verificationCode(primary);
    await restoring(t, async () => {
      await host.app.open();
      // The run may leave Pressay on a detail page; go back to the tabs first.
      await toTabs(t);
      // Words another device of the account added arrive at the next sync; take the baseline
      // only once the list has stopped changing.
      const words = await syncedDictionary(t);
      const history = await host.app.history(10);
      await signOut(t);
      await host.app.kill();
      await host.app.open();
      const page = await settled(t);
      await t.shot('signed-out');
      t.check(C.signedOut, page === 'auth', `重启后页面：${page}`);
      const keyboard = await signedOutKeyboard(t);
      await t.shot('keyboard-signed-out');
      t.check(C.noRecording, !keyboard.recording && keyboard.unchanged);
      t.check(C.hint, keyboard.hinted, `键盘上：${brief(keyboard.labels.join(' ／ '))}`);

      await host.app.open();
      await signIn(t, primary);
      const seen = [];
      const landed = await until(
        async () => {
          const now = await where(t);
          if (now !== 'unknown') seen.push(now);
          return now === 'home' || now === 'consent' || now === 'finish' ? now : null;
        },
        { timeout: 20_000 },
      );
      t.check(
        C.home,
        landed === 'home' && seen.every((item) => item === 'home' || item === 'auth'),
        `登录后经过：${[...new Set(seen)].join(' → ')}`,
      );
      const wordsAfter = await host.app.dictionary();
      const historyAfter = await host.app.history(10);
      t.check(
        C.data,
        sameList(wordsAfter, words) && sameList(historyAfter, history),
        `词典 ${words.length} → ${wordsAfter.length} 条，历史前 10 条${sameList(historyAfter, history) ? '一致' : '不一致'}`,
      );
      for (const name of [C.lateBody, C.lateHistory, C.lateState]) t.skip(name, REASON.hold);
    });
  },
});

const A3 = defineCase({
  id: 'A3',
  title: 'Switching accounts keeps data apart',
  standalone: true,
  criteria: {
    consent: '从未完成引导的账号 B 登录后先完成该账户的数据发送同意',
    permissionsSkipped: '设备权限已满足时跳过相应权限页',
    practices: '配置翻译目标并完成口述、翻译和指令练习后可继续',
    appClean: '切到 B 后主 App 不暴露 A 的历史与词典',
    keyboardWorks: '键盘进程存活时切号，重新打开键盘可完成一次语音',
    keyboardClean: '键盘不暴露 A 的内容',
    usage: '切号后的语音计入 B 的用量，A 的用量不变',
    plan: '套餐使用 B 的状态',
    desktopWord: 'B 在桌面端添加的词可同步到移动端',
    restored: '换回 A 后 A 的本机历史与词典完整保留',
    lateWrite: '切号后释放的 A 的结果不写入 B 的正文、历史、词典或用量',
    lateIdentity: '不以 B 的身份继续 A 的请求',
  },
  async run(t, C) {
    const { host } = t;
    demand(host, 'app.fill', 'app.tab', 'app.dictionary', 'target.focus');
    const accounts = accountsOf(host);
    verificationCode(accounts.primary);
    verificationCode(accounts.secondary);
    const usageLimit = lacks(host, 'app.usage');
    await restoring(t, async () => {
      // Account A has history and at least one word of its own.
      await host.app.open();
      // The run may leave Pressay on a detail page; go back to the tabs first.
      await toTabs(t);
      if ((await host.app.dictionary()).length === 0) await addWord(t, `Zyq${letters(5)}Lab`);
      await dictateInTarget(t, '这是账号甲切换之前说的一句话');
      const wordsA = await host.app.dictionary();
      const historyA = await host.app.history(10);
      const usageA = usageLimit ? null : await host.app.usage();
      // The keyboard stays up in the target while the application changes accounts.
      await host.target.open();
      await host.app.open();
      await signOut(t);

      if (accounts.deleteSecondary) {
        await freshSecondary(t);
        t.check(C.consent, (await where(t)) === 'consent');
        await press(t, TEXT.consentAgree);
        const seen = await advanceTo(t, 'practice');
        t.check(
          C.permissionsSkipped,
          !seen.some((page) => PERMISSION_PAGES.includes(page)),
          `同意后经过：${seen.join(' → ')}`,
        );
        const done = await completePractices(t);
        await expectPage(t, 'finish');
        await press(t, TEXT.finishStart);
        const home = await until(async () => (await where(t)) === 'home', { timeout: 15_000 });
        t.check(C.practices, done.unlocked && Boolean(home));
      } else {
        const reason =
          '未允许删除第二测试账户（options.accounts.deleteSecondary），得不到从未完成引导的账号';
        for (const name of [C.consent, C.permissionsSkipped, C.practices]) t.skip(name, reason);
        await signIn(t, accounts.secondary);
        await advanceTo(t, 'home');
      }

      const wordsB = await host.app.dictionary();
      const historyB = await host.app.history(10);
      await t.shot('account-b');
      t.check(
        C.appClean,
        !wordsB.some((word) => wordsA.includes(word)) &&
          !historyB.some((entry) => historyA.includes(entry)),
        `B 的词典 ${wordsB.length} 条、历史 ${historyB.length} 条`,
      );
      const usageB = usageLimit ? null : await host.app.usage();
      await host.target.focus();
      const run = await t.voice({ say: '这是切换到账号乙以后说的一句话' });
      const added = delivered(run);
      const keyboardLabels = await host.keyboard.labels();
      t.check(C.keyboardWorks, run.recording && added.length > 0, brief(added));
      t.check(
        C.keyboardClean,
        !keyboardLabels.some((label) =>
          [...wordsA, ...historyA].some((text) => text.length > 1 && label.includes(text)),
        ),
        `键盘上：${brief(keyboardLabels.join(' ／ '))}`,
      );
      let usageBAfter = null;
      if (!usageLimit && Number.isFinite(usageB?.used)) {
        usageBAfter = await until(
          async () => {
            const now = await host.app.usage();
            return now.used > usageB.used ? now : null;
          },
          { timeout: 30_000, every: 3_000 },
        );
      }
      t.skip(C.plan, '脚本没有独立于 App 的 B 套餐真值，两个开发账户套餐相同时显示无法区分');
      t.skip(C.desktopWord, '需要另一台桌面端以 B 登录并加词，本脚本只驱动一台移动设备');

      await host.app.open();
      await signOut(t);
      await signIn(t, accounts.primary);
      await expectPage(t, 'home');
      const wordsBack = await host.app.dictionary();
      const historyBack = await host.app.history(10);
      t.check(
        C.restored,
        sameList(wordsBack, wordsA) && sameList(historyBack, historyA),
        `词典 ${wordsA.length} → ${wordsBack.length} 条，历史前 10 条${sameList(historyBack, historyA) ? '一致' : '不一致'}`,
      );
      if (usageLimit || !Number.isFinite(usageA?.used) || !Number.isFinite(usageB?.used)) {
        t.skip(C.usage, usageLimit ?? '首页与账户页没有可读的已用字数');
      } else {
        const usageABack = await host.app.usage();
        t.check(
          C.usage,
          Boolean(usageBAfter) && usageABack.used === usageA.used,
          `B 已用 ${usageB.used} → ${usageBAfter?.used ?? '未变'}，A 已用 ${usageA.used} → ${usageABack.used}`,
        );
      }
      t.skip(C.lateWrite, REASON.hold);
      t.skip(C.lateIdentity, REASON.hold);
    });
  },
});

const A4 = defineCase({
  id: 'A4',
  title: 'Account deletion and local cleanup',
  standalone: true,
  criteria: {
    cancelled: '取消删除不退出登录，原数据仍可使用',
    wrongCode: '提交错误验证码不删除、不退出登录，原数据仍可使用',
    failed: '删除请求失败时不清除本机数据、不退出登录',
    deleted: '完成邮箱与验证码验证后账户被永久删除并回到未登录',
    staysOut: '删除后重启 App 保持未登录，旧账户历史与词典不可访问',
    keyboardHint: '删除后键盘语音不录音并提示打开 Pressay 登录',
    reborn: '用原邮箱重新登录后作为新账户重新走引导',
    empty: '新账户的历史与词典为空',
    free: '新账户额度回到 Free',
    other: '设备上另一账号的历史、词典与权益不受影响',
  },
  async run(t, C) {
    const { host } = t;
    const accounts = requireDeletableSecondary(host);
    demand(host, 'app.fill', 'app.tab', 'app.kill', 'app.dictionary');
    const code = verificationCode(accounts.secondary);
    const intact = async (word, entry) => {
      const page = await where(t);
      if (page !== 'auth') await toTabs(t);
      const words = await host.app.dictionary();
      const [latest = ''] = await host.app.history(1);
      return {
        ok: page !== 'auth' && words.includes(word) && latest === entry,
        detail: `页面：${page}；词典含测试词：${words.includes(word)}；历史最新一条：${brief(latest)}`,
      };
    };
    const planOf = async () => {
      await host.app.tab(TEXT.tabAccount);
      const labels = await host.app.labels();
      return exactly(labels, TEXT.planPro)
        ? TEXT.planPro
        : exactly(labels, TEXT.planFree)
          ? TEXT.planFree
          : null;
    };
    await restoring(t, async () => {
      // The other account on this device, to compare at the end.
      await host.app.open();
      // The run may leave Pressay on a detail page; go back to the tabs first.
      await toTabs(t);
      const otherWords = await host.app.dictionary();
      const otherHistory = await host.app.history(10);
      const otherPlan = await planOf();
      await signOut(t);

      // The account to delete, with a word and a history entry of its own.
      await signIn(t, accounts.secondary);
      await advanceTo(t, 'home');
      const word = `Zyq${letters(5)}Lab`;
      await addWord(t, word);
      const spoken = await dictateInTarget(t, '这句话属于马上要删除的账户');
      await host.app.open();

      await openDeleteAccount(t);
      await press(t, TEXT.cancel);
      const afterCancel = await intact(word, spoken.added);
      t.check(C.cancelled, afterCancel.ok, afterCancel.detail);

      await openDeleteAccount(t);
      await requestDeletionCode(t, accounts.secondary);
      await submitDeletionCode(t, wrongCode(code));
      await sleep(4000);
      const stayed = (await where(t)) !== 'auth' && (await host.app.has(TEXT.deleteAccount));
      const networkLimit = lacks(host, 'device.network');
      let offline = null;
      if (!networkLimit) {
        await host.device.network('offline');
        try {
          await submitDeletionCode(t, code);
          await sleep(6000);
          offline = (await where(t)) !== 'auth' && (await host.app.has(TEXT.deleteAccount));
        } finally {
          await host.device.network('online');
        }
      }
      await press(t, TEXT.cancel);
      const afterFailures = await intact(word, spoken.added);
      t.check(C.wrongCode, stayed && afterFailures.ok, afterFailures.detail);
      if (networkLimit) t.skip(C.failed, networkLimit);
      else t.check(C.failed, offline === true && afterFailures.ok, afterFailures.detail);

      await deleteAccount(t, accounts.secondary);
      await t.shot('deleted');
      t.check(C.deleted, (await where(t)) === 'auth');
      await host.app.kill();
      await host.app.open();
      const page = await settled(t);
      const labels = await host.app.labels();
      t.check(
        C.staysOut,
        page === 'auth' &&
          !exactly(labels, TEXT.tabHistory) &&
          !exactly(labels, TEXT.tabDictionary),
        `重启后页面：${page}`,
      );
      const keyboard = await signedOutKeyboard(t);
      t.check(
        C.keyboardHint,
        !keyboard.recording && keyboard.unchanged && keyboard.hinted,
        `键盘上：${brief(keyboard.labels.join(' ／ '))}`,
      );

      await host.app.open();
      await signIn(t, accounts.secondary);
      const first = await settled(t);
      await t.shot('signed-in-again');
      const seen = await advanceTo(t, 'home');
      t.check(
        C.reborn,
        first === 'consent' && seen.some((item) => PRACTICE_PAGES.includes(item)),
        `登录后经过：${seen.join(' → ')}`,
      );
      const newWords = await host.app.dictionary();
      const newHistory = await host.app.history(5);
      t.check(
        C.empty,
        newWords.length === 0 && newHistory.length === 0,
        `词典 ${newWords.length} 条，历史 ${newHistory.length} 条`,
      );
      const plan = await planOf();
      if (lacks(host, 'app.usage')) {
        t.skip(C.free, lacks(host, 'app.usage'));
      } else {
        const usage = await host.app.usage();
        t.check(
          C.free,
          plan === TEXT.planFree && usage.used === 0,
          `套餐：${plan}；已用 ${usage.used}／${usage.limit}`,
        );
      }

      await signOut(t);
      await signIn(t, accounts.primary);
      await expectPage(t, 'home');
      const wordsBack = await host.app.dictionary();
      const historyBack = await host.app.history(10);
      const planBack = await planOf();
      t.check(
        C.other,
        sameList(wordsBack, otherWords) &&
          sameList(historyBack, otherHistory) &&
          planBack === otherPlan,
        `词典 ${otherWords.length} → ${wordsBack.length} 条，套餐 ${otherPlan} → ${planBack}`,
      );
    });
  },
});

const A9 = defineCase({
  id: 'A9',
  title: 'Current session revoked (mobile part)',
  criteria: {
    stopped: '当前会话被吊销且受保护请求收到 401 后，客户端停止该会话的任务并要求重登',
    recovered: '同账户重登后本机历史与词典恢复',
    keyboardHint: '移动键盘的语音或改写入口收到当前会话的 401 时提示打开主 App 重新登录',
    silent: '产品事件和词典候选等后台请求收到 401 时保持静默',
  },
  async run() {
    // The development server revokes a session only for the holder of its token
    // (DELETE /v1/auth/sessions/current); there is no endpoint or development script that revokes
    // another client's session, and the device's token cannot be read through the host.
    throw new Unscriptable(
      '开发服务端只提供持令牌者吊销自己会话的接口，脚本拿不到设备上的会话令牌；吊销设备当前会话只能直接改数据库',
    );
  },
});

const H1 = defineCase({
  id: 'H1',
  title: 'Dictionary entries persist verbatim',
  criteria: {
    kept: '添加三个词条并强杀重开后词典仍列出这三条',
    verbatim: '写法与大小写和输入时逐字一致',
    duplicate: '仅大小写不同的重复词被拒绝',
    single: '单字符词被拒绝',
    unchanged: '被拒绝的添加不改变现有词典',
  },
  async run(t, C) {
    const { host } = t;
    demand(host, 'app.fill', 'app.tab', 'app.kill', 'app.dictionary');
    await host.app.open();
    // The run may leave Pressay on a detail page; go back to the tabs first.
    await toTabs(t);
    // New words on every run: the contract has no row action to delete earlier ones.
    const suffix = letters(5);
    const words = [`ZyPhra${suffix}Lab`, `quorvia${suffix}`, `VKX${suffix.toUpperCase()}`];
    const added = [];
    for (const word of words) added.push(await addWord(t, word));
    await host.app.kill();
    await host.app.open();
    await expectPage(t, 'home');
    const listed = await host.app.dictionary();
    await t.shot('dictionary');
    t.check(
      C.kept,
      added.every((item) => item.accepted) &&
        words.every((word) => listed.some((item) => item.toLowerCase() === word.toLowerCase())),
      `词典 ${listed.length} 条`,
    );
    t.check(
      C.verbatim,
      words.every((word) => listed.includes(word)),
      `输入：${words.join('、')}`,
    );
    const duplicate = await addWord(t, words[0].toUpperCase());
    t.check(
      C.duplicate,
      !duplicate.accepted && duplicate.rejected === TEXT.dictionaryDuplicate,
      `提示：${duplicate.rejected ?? '无'}`,
    );
    const single = await addWord(t, 'Q');
    t.check(
      C.single,
      !single.accepted && single.rejected === TEXT.dictionaryInvalid,
      `提示：${single.rejected ?? '无'}`,
    );
    const after = await host.app.dictionary();
    t.check(C.unchanged, sameList(after, listed), `词典 ${listed.length} → ${after.length} 条`);
    await host.app.tab(TEXT.tabHome);
  },
});

const H3 = defineCase({
  id: 'H3',
  title: 'History retention changes',
  // The retention is an account preference: shortening it deletes the local history of every
  // device signed in to the same account, and this case ends with the device's history emptied.
  standalone: true,
  criteria: {
    cancel: '缩短为 24 小时时取消不删数据',
    confirmKeeps: '确认后未超期的本机历史保留，不新增也不改动其余记录',
    confirmDeletes: '确认后超期的本机历史被永久删除',
    offDelivered: '切到不保留后口述正常交付',
    offNoHistory: '不保留期间的口述不新增历史',
    onDelivered: '恢复永久保留后再次口述正常交付',
    onHistory: '仅恢复后的那次口述新增历史',
    noRevival: '已删除的历史不复活',
  },
  async run(t, C) {
    const { host } = t;
    demand(host, 'app.tab');
    await host.app.open();
    // The run may leave Pressay on a detail page; go back to the tabs first.
    await toTabs(t);
    try {
      if ((await retentionShown(t)) !== TEXT.keepForever)
        await chooseRetention(t, TEXT.keepForever);
      const first = await dictateInTarget(t, '这是缩短保存时长之前说的一句话');
      await host.app.open();
      const before = await historyIds(host, 200);

      const asked = await chooseRetention(t, TEXT.keepDay, { confirm: false });
      const afterCancel = await historyIds(host, 200);
      t.check(
        C.cancel,
        asked && (await retentionShown(t)) === TEXT.keepForever && sameList(afterCancel, before),
        `历史 ${before.length} → ${afterCancel.length} 条`,
      );

      await chooseRetention(t, TEXT.keepDay);
      const shown = await retentionShown(t);
      const afterConfirm = await historyIds(host, 200);
      await t.shot('retention-day');
      t.evidence('history-rows.json', { first: first.added, before, afterCancel, afterConfirm });
      t.check(
        C.confirmKeeps,
        shown === TEXT.keepDay &&
          first.added.length > 0 &&
          idText(afterConfirm[0] ?? '') === first.added &&
          afterConfirm.every((entry) => before.includes(entry)),
        `保存时长：${shown}；历史 ${before.length} → ${afterConfirm.length} 条`,
      );
      t.skip(
        C.confirmDeletes,
        `历史列表读不到每条记录的时间，脚本也造不出 24 小时前的记录（本次 ${before.length} → ${afterConfirm.length} 条）`,
      );

      await chooseRetention(t, TEXT.keepNone);
      const second = await dictateInTarget(t, '这是关闭保存历史以后说的一句话');
      await host.app.open();
      const whileOff = await historyIds(host, 10);
      t.check(C.offDelivered, second.recording && second.added.length > 0, brief(second.added));
      t.check(
        C.offNoHistory,
        whileOff.length === 0 && (await retentionShown(t)) === TEXT.keepNone,
        `历史 ${whileOff.length} 条`,
      );

      await chooseRetention(t, TEXT.keepForever);
      const third = await dictateInTarget(t, '这是恢复永久保存以后说的一句话');
      await host.app.open();
      const restored = await historyIds(host, 200);
      await t.shot('retention-forever');
      t.check(C.onDelivered, third.recording && third.added.length > 0, brief(third.added));
      t.check(
        C.onHistory,
        restored.length === 1 && idText(restored[0]) === third.added,
        `历史 ${restored.length} 条：${brief(idText(restored[0] ?? ''))}`,
      );
      t.check(
        C.noRevival,
        !restored.some((entry) => before.includes(entry) || idText(entry) === second.added),
        `历史 ${restored.length} 条`,
      );
    } finally {
      await host.app.open();
      if ((await retentionShown(t)) !== TEXT.keepForever) {
        await chooseRetention(t, TEXT.keepForever).catch((error) =>
          t.note('restore', `未能恢复永久保存：${error.message}`),
        );
      }
      await host.app.tab(TEXT.tabHome);
    }
  },
});

const K4 = defineCase({
  id: 'K4',
  title: 'Default input method changes',
  platforms: ['android'],
  criteria: {
    prompt: '默认输入法改为系统键盘后打开 Pressay，约 1 秒内提示实际未选中状态',
    pages: '未选中时其他页面可访问',
    recover: '切回 Pressay 后自动恢复首页',
  },
  async run(t, C) {
    const { host } = t;
    demand(host, 'device.inputMethod', 'device.home', 'app.tab');
    try {
      await host.app.open();
      // The run may leave Pressay on a detail page; go back to the tabs first.
      await toTabs(t);
      await host.app.tab(TEXT.tabHome);
      await host.device.home();
      await host.device.inputMethod('system');
      const openedAt = Date.now();
      await host.app.open();
      // One read through the driver takes several hundred milliseconds, so the prompt is only
      // known to appear between the last read without it and the first read with it.
      let unseenMs = 0;
      let seenMs = null;
      while (Date.now() - openedAt < 10_000) {
        const readAt = Date.now() - openedAt;
        if (await host.app.has(TEXT.switchTitleAndroid)) {
          seenMs = Date.now() - openedAt;
          break;
        }
        unseenMs = readAt;
      }
      await t.shot('not-selected');
      const window = `提示出现在打开后 ${unseenMs}～${seenMs ?? '—'} ms 之间`;
      if (seenMs !== null && seenMs <= 1000) t.pass(C.prompt, window);
      else if (seenMs === null || unseenMs > 2000) t.fail(C.prompt, window);
      else t.skip(C.prompt, `${window}，读取间隔跨在 1 秒附近，需看录屏`);

      const reachable = [];
      for (const [tab, marker] of [
        [TEXT.tabHistory, TEXT.keepTitle],
        [TEXT.tabDictionary, TEXT.dictionaryAdd],
        [TEXT.tabAccount, TEXT.settings],
      ]) {
        await host.app.tab(tab);
        reachable.push(Boolean(await until(() => host.app.has(marker), { timeout: 5_000 })));
      }
      t.check(C.pages, reachable.every(Boolean), `历史、词典、账户：${reachable.join('、')}`);

      await host.app.tab(TEXT.tabHome);
      const gated = await host.app.has(TEXT.switchTitleAndroid);
      await host.device.inputMethod('pressay');
      const recovered = await until(
        async () =>
          !(await host.app.has(TEXT.switchTitleAndroid)) && (await host.app.has(TEXT.homeStat)),
        { timeout: 8_000 },
      );
      await t.shot('recovered');
      t.check(C.recover, gated && Boolean(recovered) && (await host.app.foreground()));
    } finally {
      await host.device.inputMethod('pressay');
    }
  },
});

function packagesOf(host) {
  const packages = host.options?.packages ?? {};
  return {
    candidate: packages.candidate ?? null,
    previous: packages.previous ?? null,
    candidateVersion: packages.candidateVersion ?? null,
  };
}

const I3 = defineCase({
  id: 'I3',
  title: 'Android first install of the release package',
  platforms: ['android'],
  // Installs over a cleaned device: the Debug build's sign-in and data are gone afterwards.
  standalone: true,
  criteria: {
    official: '系统识别为正式 Pressay',
    version: '安装后版本正确',
    signedOut: '清理后安装并首次打开进入未登录状态',
    noPrompt: '首次打开不提前申请麦克风或通知权限',
  },
  async run(t, C) {
    const { host } = t;
    const packages = packagesOf(host);
    if (!packages.candidate) throw new Unscriptable(REASON.packages);
    demand(host, 'device.install', 'device.version', 'app.foreground');
    // UNVERIFIED: `replace: false` is taken to mean a clean installation (nothing of an earlier
    // installation survives), and `host.app` to drive the package that was just installed.
    await host.device.install(packages.candidate, { replace: false });
    const version = await host.device.version();
    t.note('version', version);
    t.skip(C.official, '契约的 device.version() 只返回版本名与构建号，读不到包名、签名与应用名称');
    if (packages.candidateVersion) {
      t.check(
        C.version,
        version?.name === packages.candidateVersion,
        `已装 ${version?.name}（${version?.build}），应为 ${packages.candidateVersion}`,
      );
    } else {
      t.skip(
        C.version,
        `未提供候选版本号（options.packages.candidateVersion）；已装 ${version?.name}（${version?.build}）`,
      );
    }
    await host.app.open();
    const page = await settled(t);
    await sleep(3000);
    const front = await host.app.foreground();
    await t.shot('first-open');
    t.check(C.signedOut, page === 'auth', `首次打开页面：${page}`);
    // A system permission prompt belongs to another application and would take the foreground.
    t.check(C.noPrompt, front && (await where(t)) === 'auth', `Pressay 在前台：${front}`);
  },
});

const I4 = defineCase({
  id: 'I4',
  title: 'Android upgrade keeps data and input method',
  platforms: ['android'],
  standalone: true,
  criteria: {
    prepared: '在上一版本验证口述与改写并准备历史、词典',
    order: '自定义键盘顺序保留',
    upgraded: '覆盖升级无需卸载',
    version: '升级后版本一致',
    signedIn: '升级后无需重登',
    data: '历史与词典保留',
    inputMethod: '默认输入法保留',
    microphone: '麦克风权限保留，口述继续可用',
    rewrite: '改写继续可用',
  },
  async run(t, C) {
    const { host } = t;
    const packages = packagesOf(host);
    if (!packages.candidate || !packages.previous) throw new Unscriptable(REASON.packages);
    demand(host, 'device.install', 'device.version', 'device.permission', 'device.inputMethod');
    const { primary } = accountsOf(host);
    const rewriteLimit = host.limits?.command ?? lacks(host, 'target.select', 'target.type');
    const rewrite = async () => {
      await host.target.open();
      await host.target.type('Please send me the report before Friday.');
      await host.target.select('all');
      const run = await t.voice({ mode: 'command', say: '翻译成中文', wait: 45 });
      return run.recording && run.after !== run.before && /[一-鿿]/u.test(run.after);
    };

    await host.device.install(packages.previous, { replace: false });
    const previous = await host.device.version();
    await host.device.permission('microphone', 'granted');
    await host.device.inputMethod('pressay');
    await host.app.open();
    let prepared = null;
    try {
      // Sign-in needs a build that talks to the development backend; a store build does not.
      await signIn(t, primary);
      await advanceTo(t, 'home');
      const word = `Zyq${letters(5)}Lab`;
      await addWord(t, word);
      const spoken = await dictateInTarget(t, '这是升级之前说的一句话');
      const rewritten = rewriteLimit ? null : await rewrite();
      await host.app.open();
      prepared = {
        words: await host.app.dictionary(),
        history: await host.app.history(10),
        dictated: spoken.recording && spoken.added.length > 0,
        rewritten,
      };
      t.check(
        C.prepared,
        prepared.dictated && prepared.rewritten !== false && prepared.words.includes(word),
        `口述：${prepared.dictated}；改写：${prepared.rewritten ?? '未判'}；词典 ${prepared.words.length} 条`,
      );
    } catch (error) {
      if (!(error instanceof Unscriptable)) throw error;
      t.skip(C.prepared, error.reason);
    }
    t.skip(C.order, '契约没有拖动排序键盘的手段，无法准备自定义顺序');

    let installed = true;
    try {
      await host.device.install(packages.candidate, { replace: true });
    } catch (error) {
      installed = false;
      t.note('install', error instanceof Error ? error.message : String(error));
    }
    const version = await host.device.version();
    t.check(C.upgraded, installed, `上一版本 ${previous?.name}（${previous?.build}）`);
    if (packages.candidateVersion) {
      t.check(
        C.version,
        version?.name === packages.candidateVersion,
        `已装 ${version?.name}（${version?.build}），应为 ${packages.candidateVersion}`,
      );
    } else {
      t.skip(
        C.version,
        `未提供候选版本号（options.packages.candidateVersion）；已装 ${version?.name}（${version?.build}）`,
      );
    }
    if (!prepared) {
      const reason = '上一版本未能登录并准备数据，升级后的保全无从比较';
      for (const name of [C.signedIn, C.data, C.inputMethod, C.microphone, C.rewrite]) {
        t.skip(name, reason);
      }
      return;
    }
    await host.app.open();
    const page = await settled(t);
    await t.shot('after-upgrade');
    t.check(C.signedIn, page === 'home', `升级后页面：${page}`);
    const words = await host.app.dictionary();
    const history = await host.app.history(10);
    t.check(
      C.data,
      sameList(words, prepared.words) && sameList(history, prepared.history),
      `词典 ${prepared.words.length} → ${words.length} 条，历史前 10 条${sameList(history, prepared.history) ? '一致' : '不一致'}`,
    );
    // Nothing selects the input method or grants the microphone again before these two.
    let keyboardUp = true;
    try {
      await host.target.open();
    } catch {
      keyboardUp = false;
    }
    t.check(C.inputMethod, keyboardUp && (await host.keyboard.has(host.labels.START)));
    const spoken = keyboardUp ? await t.voice({ say: '这是升级之后说的一句话' }) : null;
    t.check(
      C.microphone,
      Boolean(spoken?.recording) && delivered(spoken).length > 0,
      spoken ? brief(delivered(spoken)) : '键盘未出现',
    );
    if (rewriteLimit) t.skip(C.rewrite, rewriteLimit);
    else t.check(C.rewrite, keyboardUp && (await rewrite()));
  },
});

export const CASES = [O2, O3, O4, O5, O6, O7, O8, O9, A2, A3, A4, A9, H1, H3, K4, I3, I4];
