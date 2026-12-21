/**
 * Desktop acceptance cases about the account: A6 (sign out and back in), A7 (switch accounts),
 * A8 (account deletion), A9 (session no longer accepted) and the desktop side of U5 (upgrade).
 *
 * Accounts. The development backend accepts a fixed sign-in code only for the two development
 * test addresses declared in `packages/dev-account`; every other address gets a random code that
 * goes to an in-process mail sink and a local notification, which a script cannot read. So:
 *   - the "home" account is whichever of the two the candidate is signed in to when a case starts;
 *     the other one is account B;
 *   - there is no throw-away account, and the criteria that really delete an account are reported
 *     as not judged (the home account must survive for the cases that follow);
 *   - the fixed code is read from the project's own source at run time and never written to a
 *     report, a note or an evidence file.
 *
 * Signing in uses the same requests as the e-mail form of the sign-in window
 * (`auth.requestLoginCode` / `auth.verifyLoginCode`), sent from that window. The browser hand-over
 * (Google / Apple, and A5) has no interception point in the development profile and is not driven.
 *
 * Every case restores the home account, signed in with onboarding completed, in `finally`.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { brief } from '../report.mjs';
import { ALERT, watchAlerts } from './cases-network.mjs';
import { devSql } from './dev-api.mjs';
import { sleep } from './host-shared.mjs';

/** A6: the main window must be gone and the sign-in window up within this long. */
const SIGN_OUT_LIMIT_MS = 2_000;
/** Longest wait for a window after a sign-in, a sign-out or a restart. */
const WINDOW_WAIT_SECONDS = 20;
/** A9: longest wait for the client to drop the session after protected requests start to get 401. */
const UNAUTHORIZED_WAIT_MS = 40_000;

const DEV_ACCOUNT_SOURCE = 'packages/dev-account/releases/0.2.0/source/src/index.ts';
const CONFIRM_DIALOG = '[role="dialog"]:not([data-testid="settings-dialog"])';
const DELETE_DIALOG = '[data-testid="delete-account-dialog"]';

const JIA = '今天下午三点在二号会议室开项目周会';
const LONG =
  '这周的产品评审安排在周四上午十点。第一项是新版引导流程，请设计同学带上最新的原型。第二项是口述接续的测试结果，重点看断网五秒以内的表现。第三项是下个月的发布计划，市场部需要确认宣传时间。最后请每个人在周三晚上之前把问题清单发到群里，会上逐条过一遍。';

// --- helpers -------------------------------------------------------------------------------------

/** The two development test addresses and the fixed code, read from the project source. */
function readDevAccounts(host) {
  const source = readFileSync(path.join(host.options.appRoot, DEV_ACCOUNT_SOURCE), 'utf8');
  const constant = (name) => source.match(new RegExp(`${name} = '([^']+)'`, 'u'))?.[1] ?? null;
  const emails = [
    constant('DF_DEV_TEST_ACCOUNT_EMAIL'),
    constant('DF_DEV_BILLING_TEST_ACCOUNT_EMAIL'),
  ];
  const code = constant('DF_DEV_TEST_ACCOUNT_OTP');
  if (emails.includes(null) || !/^\d{6}$/u.test(code ?? '')) {
    throw new Error(`development test accounts not found in ${DEV_ACCOUNT_SOURCE}`);
  }
  // A code that is certainly not the fixed one: used wherever a request must be rejected.
  const wrongCode = `${(Number(code[0]) + 1) % 10}${code.slice(1)}`;
  return { emails, code, wrongCode };
}

// `host.bridge` falls back to the first open page when the named one is missing; the account
// state is readable from every window.
const authState = (host) => host.bridge('window.pressay.auth.getState()', 'capsule.html');
const dictionary = (host) => host.bridge('window.pressay.dictionary.list()', 'capsule.html');
const historyIds = async (t) => (await t.history(200)).map((entry) => entry.id);
const includesAll = (all, part) => part.every((item) => all.includes(item));

/** Resolves the home account and account B; throws when the candidate is not on a usable account. */
async function resolveAccounts(host) {
  const accounts = readDevAccounts(host);
  const state = await authState(host);
  const home = state?.user?.email ?? null;
  if (!state?.signedIn || !accounts.emails.includes(home)) {
    throw new Error(
      'the candidate must be signed in to one of the development test accounts before account cases run',
    );
  }
  if (!state.preferences?.onboardingCompleted) {
    throw new Error('the home account must have onboarding completed before account cases run');
  }
  return { ...accounts, home, other: accounts.emails.find((email) => email !== home) };
}

/** Signs in through the sign-in window; returns the window the application routed to. */
async function signIn(host, email, code) {
  if (!(await host.ui.waitWindow('login.html', WINDOW_WAIT_SECONDS))) {
    throw new Error('the sign-in window is not open');
  }
  const requested = await host.bridge(
    `window.pressay.auth.requestLoginCode(${JSON.stringify(email)})`,
    'login.html',
  );
  if (!requested?.ok) throw new Error(`sign-in code request failed for ${email}`);
  // The sign-in window closes as soon as the code is accepted, which can take the pending
  // evaluation with it: a lost answer is settled by the account state instead.
  const verified = await host
    .bridge(`window.pressay.auth.verifyLoginCode(${JSON.stringify(code)})`, 'login.html')
    .catch(() => null);
  if (
    verified
      ? !verified.ok
      : !(await host.ui.wait(
          async () => (await authState(host))?.signedIn === true,
          WINDOW_WAIT_SECONDS,
        ))
  ) {
    throw new Error(`sign-in was rejected for ${email}`);
  }
  return host.ui.wait(async () => {
    const windows = await host.ui.windows();
    return ['hub.html', 'onboarding.html'].find((page) => windows.includes(page)) ?? null;
  }, WINDOW_WAIT_SECONDS);
}

/**
 * Signs a signed-out candidate in to the first development test account, so a run does not
 * depend on a session left by an earlier one. Returns the signed-in address.
 */
/**
 * Signs the candidate in to `email` (a development test account; the first one by default) and
 * returns the account it was signed in to before, so the run can put it back.
 */
export async function ensureSignedIn(host, email) {
  const accounts = readDevAccounts(host);
  const wanted = email ?? accounts.emails[0];
  if (email && !accounts.emails.includes(email)) {
    throw new Error(`${email} is not a development test account`);
  }
  let state = await host.ui.wait(() => authState(host), WINDOW_WAIT_SECONDS);
  const previous = state?.signedIn ? (state.user?.email ?? null) : null;
  if (state?.signedIn && email && previous !== email) {
    await signOutDirect(host);
    state = await authState(host);
  }
  if (!state?.signedIn) {
    await signIn(host, wanted, accounts.code);
    state = await authState(host);
  }
  if (!state?.signedIn) throw new Error('the candidate could not be signed in');
  return { email: state.user?.email ?? null, previous };
}

/** Signs out the way the account pane's own button does, without going through the pane. */
async function signOutDirect(host) {
  await host.bridge('window.pressay.auth.signOut()', 'capsule.html').catch(() => null);
  await host.ui.wait(async () => (await authState(host))?.signedIn === false, WINDOW_WAIT_SECONDS);
  await host.ui.waitWindow('login.html', WINDOW_WAIT_SECONDS);
}

async function openAccountPane(host) {
  await host.bridge("window.pressay.windows.openHub('/settings/account')", 'capsule.html');
  if (!(await host.ui.waitText('hub.html', '退出登录', WINDOW_WAIT_SECONDS))) {
    throw new Error('the account pane did not open');
  }
}

/** Puts the candidate back on the home account with the main window available. */
async function restoreHome(t, accounts) {
  const { host } = t;
  await t.network.set('pass');
  host.keys.release();
  if (!host.running()) await host.launch();
  let state = await host.ui.wait(() => authState(host), WINDOW_WAIT_SECONDS);
  if (state?.signedIn && state.user?.email !== accounts.home) {
    await signOutDirect(host);
    state = await authState(host);
  }
  if (!state?.signedIn) await signIn(host, accounts.home, accounts.code);
  state = await authState(host);
  if (
    !state?.signedIn ||
    state.user?.email !== accounts.home ||
    !state.preferences?.onboardingCompleted
  ) {
    throw new Error('could not restore the home account with onboarding completed');
  }
  await host.bridge("window.pressay.windows.openHub('/home')", 'capsule.html');
  await host.ui.waitWindow('hub.html', WINDOW_WAIT_SECONDS);
}

/** One dictation and one dictionary word, so the account has content that can be told apart. */
async function seedContent(t, label) {
  const { host } = t;
  await host.editor.open();
  const run = await t.voice({ say: JIA, expectFrontmost: host.editorName, timeout: 30 });
  if (run.outcome !== 'inserted') {
    throw new Error(`seeding dictation was not delivered (${run.terminal})`);
  }
  const word = `验收${label}${Date.now().toString(36)}`;
  await host.bridge(`window.pressay.dictionary.add(${JSON.stringify(word)})`, 'hub.html');
  await sleep(500);
  return { word, history: await historyIds(t) };
}

// UNVERIFIED: dictionary entries are assumed to carry the word in `word` (or `text`).
const hasWord = (entries, word) =>
  (entries ?? []).some((entry) => (entry.word ?? entry.text) === word);

async function removeWord(host, word) {
  const entry = ((await dictionary(host).catch(() => [])) ?? []).find(
    (item) => (item.word ?? item.text) === word,
  );
  if (entry) {
    await host
      .bridge(`window.pressay.dictionary.remove(${JSON.stringify(entry.id)})`, 'hub.html')
      .catch(() => null);
  }
}

const quotaOf = (state) => ({
  used: state?.quota?.wordsUsedThisPeriod ?? null,
  limit: state?.quota?.wordsLimitPerPeriod ?? null,
  entitlement: state?.entitlement?.source ?? null,
});

// --- cases ---------------------------------------------------------------------------------------

export const CASES = [
  {
    id: 'A6',
    title: 'Sign out and sign back in to the same account',
    async run(t) {
      const { host } = t;
      const accounts = await resolveAccounts(host);
      let seed = null;
      try {
        seed = await seedContent(t, '退出');

        // First criterion: sign out with the account pane's own controls.
        await openAccountPane(host);
        await host.ui.click('hub.html', '退出登录');
        if (!(await host.ui.waitText('hub.html', '要退出 Pressay 吗？', 5))) {
          throw new Error('the sign-out confirmation did not open');
        }
        const pressedAt = Date.now();
        // UNVERIFIED: the confirmation is the only dialog besides the settings dialog.
        await host.ui.click('hub.html', { text: '退出登录', within: CONFIRM_DIALOG });
        let settledMs = null;
        while (Date.now() - pressedAt < 10_000) {
          const windows = await host.ui.windows();
          if (!windows.includes('hub.html') && windows.includes('login.html')) {
            settledMs = Date.now() - pressedAt;
            break;
          }
          await sleep(100);
        }
        await sleep(3_000);
        const afterSignOut = await host.ui.windows();
        const loginWindows = afterSignOut.filter((page) => page === 'login.html').length;
        t.check(
          '退出登录：2 秒内关闭主窗口且只出现一个登录窗',
          // `ui.click` itself waits 400 ms after the press; that time is inside the measurement.
          settledMs !== null &&
            settledMs <= SIGN_OUT_LIMIT_MS &&
            loginWindows === 1 &&
            !afterSignOut.includes('hub.html') &&
            !afterSignOut.includes('onboarding.html'),
          `${settledMs === null ? '10 秒内未完成' : `${settledMs} ms`}；窗口：${afterSignOut.join('、')}`,
        );
        await host.relaunch();
        await host.ui.waitWindow('login.html', WINDOW_WAIT_SECONDS);
        await sleep(2_000);
        const afterRestart = await host.ui.windows();
        const signedOut = await authState(host);
        const leakedWords = await dictionary(host).catch(() => []);
        t.check(
          '重启后保持未登录，不恢复旧账户内容',
          signedOut?.signedIn === false &&
            signedOut.user === null &&
            afterRestart.includes('login.html') &&
            !afterRestart.includes('hub.html') &&
            !hasWord(leakedWords, seed.word),
          `signedIn ${signedOut?.signedIn}；窗口：${afterRestart.join('、')}；未登录时读到词典 ${leakedWords?.length ?? 0} 条`,
        );

        // Second criterion: same account again.
        const landed = await signIn(host, accounts.home, accounts.code);
        await sleep(1_500);
        const windows = await host.ui.windows();
        t.check(
          '用原账户重新登录：直接进入主界面，不重复引导',
          landed === 'hub.html' && !windows.includes('onboarding.html'),
          `登录后窗口：${windows.join('、')}（登录请求与登录窗邮箱表单相同，由脚本从登录窗发出）`,
        );
        const history = await historyIds(t);
        const words = await dictionary(host);
        t.check(
          '退出前的历史与词典完整保留',
          includesAll(history, seed.history) && hasWord(words, seed.word),
          `退出前历史 ${seed.history.length} 条，现有 ${history.length} 条；词典标记词${hasWord(words, seed.word) ? '仍在' : '丢失'}`,
        );

        // Third criterion: sign out while a voice task is still running, then sign back in.
        const original = '退出重登用例的原文';
        await host.editor.open(original);
        host.keys.caretToEnd();
        const before = host.editor.get();
        const usedBefore = quotaOf(await authState(host)).used;
        const startedAt = Date.now();
        const mark = host.log.mark();
        const long = host.speech.render(LONG);
        host.speech.load(long.file);
        host.keys.voice();
        await sleep(6_000);
        const phaseAtSignOut = (
          await host.bridge('window.pressay.voice.getState()', 'capsule.html')
        )?.phase;
        await signOutDirect(host);
        host.keys.release();
        await signIn(host, accounts.home, accounts.code);
        // Anything the old task still had in flight gets this long to surface.
        await sleep(12_000);
        const events = host.log.since(mark);
        const delivered = events.filter((event) => event.name === 'voice.delivery.completed');
        const added = (await t.history(50)).filter(
          (entry) => Date.parse(entry.createdAt) >= startedAt,
        );
        const after = await authState(host);
        const phaseAfter = (await host.bridge('window.pressay.voice.getState()', 'capsule.html'))
          ?.phase;
        t.check(
          '在语音任务尚未结束时退出并用同一账户重登：旧任务不继续写入正文、历史或用量',
          phaseAtSignOut === 'sustained' &&
            host.editor.get() === before &&
            delivered.length === 0 &&
            added.length === 0 &&
            quotaOf(after).used === usedBefore,
          `退出时阶段 ${phaseAtSignOut}；正文${host.editor.get() === before ? '未变' : `变为：${brief(host.editor.get())}`}；交付事件 ${delivered.length} 次；新增历史 ${added.length} 条；已用字数 ${usedBefore} → ${quotaOf(after).used}`,
        );
        t.check(
          '也不覆盖重登后的状态',
          after?.signedIn === true && after.user?.email === accounts.home && phaseAfter === 'idle',
          `重登后账户 ${after?.signedIn ? '已登录' : '未登录'}，任务阶段 ${phaseAfter}`,
        );
        t.skip(
          '重登后再放行旧任务已在途的服务端结果',
          '旧任务的文字通道在退出时即被客户端关闭；故障代理只能扣住或销毁连接，无法把一条已关闭连接上的结果在重登后再送达，本项只判定了退出后 12 秒内无任何旧任务产物',
        );
        t.evidence('events-sign-out-during-task.json', events);
      } finally {
        await restoreHome(t, accounts);
        if (seed) await removeWord(host, seed.word);
      }
    },
  },
  {
    id: 'A7',
    title: 'Switch from account A to account B and back',
    async run(t) {
      const { host } = t;
      const accounts = await resolveAccounts(host);
      let seed = null;
      try {
        seed = await seedContent(t, '切换');
        const stateA = await authState(host);
        const textsA = (await t.history(200)).map((entry) => entry.text).filter(Boolean);
        await signOutDirect(host);
        const landed = await signIn(host, accounts.other, accounts.code);
        await sleep(2_000);
        const stateB = await authState(host);
        const wordsB = await dictionary(host);
        t.check(
          '从有历史与词典的账号 A 切换到 B：账户邮箱属于 B',
          stateB?.signedIn === true && stateB.user?.email === accounts.other,
          `当前账户${stateB?.user?.email === accounts.other ? '为 B' : '不是 B'}`,
        );
        t.check(
          '词典属于 B，不残留 A 的内容',
          !hasWord(wordsB, seed.word),
          `B 的词典 ${wordsB?.length ?? 0} 条，A 的标记词${hasWord(wordsB, seed.word) ? '仍在' : '不在'}`,
        );
        if (landed === 'hub.html') {
          const historyB = await t.history(200);
          const leaked = historyB.filter(
            (entry) => seed.history.includes(entry.id) || textsA.includes(entry.text),
          );
          t.check(
            '历史窗口不残留 A 的内容',
            leaked.length === 0,
            `B 的历史 ${historyB.length} 条，其中与 A 相同 ${leaked.length} 条`,
          );
          await openAccountPane(host);
          const pane = await host.ui.text('hub.html');
          t.check(
            '账户窗口显示 B 的邮箱',
            pane.includes(accounts.other) && !pane.includes(accounts.home),
            brief(pane, 80),
          );
        } else {
          // Completing onboarding on B would change a shared development account for good.
          const reason =
            'B 在本机尚未完成引导，登录后进入引导而非主界面，历史与账户窗口不可读；请先人工让 B 在本机完成一次引导后重跑';
          t.skip('历史窗口不残留 A 的内容', reason);
          t.skip('账户窗口显示 B 的邮箱', reason);
        }
        const a = quotaOf(stateA);
        const b = quotaOf(stateB);
        if (stateB?.quota && JSON.stringify(a) !== JSON.stringify(b)) {
          t.pass(
            '套餐与已用字数均属于 B',
            `A：${JSON.stringify(a)}；B：${JSON.stringify(b)}（登录后由服务端重新下发，且与 A 不同）`,
          );
        } else {
          t.skip(
            '套餐与已用字数均属于 B',
            stateB?.quota
              ? `A 与 B 的权益来源、额度和已用字数完全相同（${JSON.stringify(b)}），仅凭客户端无法区分归属；需让两个账户的用量不同后重跑`
              : '切换到 B 后客户端没有额度数据',
          );
        }

        // Second criterion: back to A.
        await signOutDirect(host);
        const back = await signIn(host, accounts.home, accounts.code);
        await sleep(1_500);
        const history = await historyIds(t);
        const words = await dictionary(host);
        t.check(
          '退出 B 并换回 A：A 的本机历史与词典完整保留',
          back === 'hub.html' && includesAll(history, seed.history) && hasWord(words, seed.word),
          `切换前历史 ${seed.history.length} 条，现有 ${history.length} 条；词典标记词${hasWord(words, seed.word) ? '仍在' : '丢失'}`,
        );
      } finally {
        await restoreHome(t, accounts);
        if (seed) await removeWord(host, seed.word);
      }
    },
  },
  {
    id: 'A8',
    title: 'Account deletion: cancelled, rejected and failed requests keep everything',
    async run(t) {
      const { host } = t;
      const accounts = await resolveAccounts(host);
      let seed = null;
      try {
        seed = await seedContent(t, '删除');
        const intact = async () => {
          const state = await authState(host);
          const history = await historyIds(t);
          const words = await dictionary(host);
          return {
            ok:
              state?.signedIn === true &&
              state.user?.email === accounts.home &&
              (await host.ui.isOpen('hub.html')) &&
              includesAll(history, seed.history) &&
              hasWord(words, seed.word),
            detail: `${state?.signedIn ? '仍登录' : '已退出'}；历史 ${history.length} 条（原 ${seed.history.length}）；词典标记词${hasWord(words, seed.word) ? '仍在' : '丢失'}`,
          };
        };

        // Cancel in the dialog.
        await openAccountPane(host);
        // UNVERIFIED: "删除" in the danger zone is the only control with exactly this name in the pane.
        await host.ui.click('hub.html', '删除');
        const opened = await host.ui.wait(
          () => host.ui.exists('hub.html', { selector: DELETE_DIALOG }),
          5,
        );
        if (!opened) throw new Error('the delete-account dialog did not open');
        await host.ui.click('hub.html', { text: '取消', within: DELETE_DIALOG });
        await sleep(1_000);
        const cancelled = await intact();
        t.check(
          '取消删除：不清除本机数据、不退出登录，原数据仍可使用',
          cancelled.ok && !(await host.ui.exists('hub.html', { selector: DELETE_DIALOG })),
          cancelled.detail,
        );

        // A wrong code. The request is the dialog's own, sent from the main window; the code is
        // derived to differ from the fixed one, so the server can never accept it.
        const requested = await host.bridge('window.pressay.auth.requestDeletionCode()');
        if (!requested?.ok) throw new Error('the deletion code request failed');
        const rejected = await host.bridge(
          `window.pressay.auth.deleteAccount(${JSON.stringify(accounts.wrongCode)})`,
        );
        await sleep(1_000);
        const afterWrong = await intact();
        t.check(
          '提交错误验证码：不清除本机数据、不退出登录，原数据仍可使用',
          rejected?.ok === false && rejected.message?.key === 'error.otp_invalid' && afterWrong.ok,
          `请求结果 ${rejected?.ok ? '成功' : rejected?.message?.key}；${afterWrong.detail}`,
        );

        // The deletion request cannot reach the backend at all.
        await t.network.set('refuse');
        const failed = await host.bridge(
          `window.pressay.auth.deleteAccount(${JSON.stringify(accounts.wrongCode)})`,
        );
        await t.network.set('pass');
        await sleep(1_500);
        const afterFailure = await intact();
        t.check(
          '制造删除请求失败：未确认服务端删除成功前不清除本机数据，不退出登录，原数据仍可使用',
          failed?.ok === false && afterFailure.ok,
          `请求结果 ${failed?.ok ? '成功' : failed?.message?.key}；${afterFailure.detail}`,
        );
        t.note('deletion-attempts', { requested, rejected, failed });

        const destructive =
          '开发后端只对两个固定测试地址接受固定验证码，其余地址的验证码只进进程内邮件槽与本机通知，脚本读不到，无法为每轮生成可删除的一次性账户；共用测试账户不能删除（后续用例依赖它）。需人工用新邮箱执行';
        t.skip(
          '完成邮箱与验证码验证并永久删除账户：主窗口关闭并出现登录窗，不误报会话失效',
          destructive,
        );
        t.skip('重启后旧账户历史与词典不可访问', destructive);
        t.skip(
          '用原邮箱重新登录：作为新账户重新走引导，历史与词典为空，额度回到 Free',
          destructive,
        );
        t.skip(
          '在设备上另有账号 B 数据时删除 A，再登录 B：B 的历史、词典与权益不受影响',
          destructive,
        );
      } finally {
        await restoreHome(t, accounts);
        if (seed) await removeWord(host, seed.word);
      }
    },
  },
  {
    id: 'A9',
    title: 'Protected requests get 401 while a task is running',
    async run(t) {
      const { host } = t;
      const accounts = await resolveAccounts(host);
      let seed = null;
      try {
        seed = await seedContent(t, '失效');
        // With `--db-container` the server really revokes the session: the account's most recently
        // used session (the candidate's, which just asked for the running task's ticket) is
        // deleted from the development database, so the next protected request gets the server's
        // own 401. Other clients of the account keep their sessions.
        // Without it the fault proxy answers 401 in the server's place.
        const container = host.options.dbContainer;
        const revoke = () => {
          const email = accounts.home.replaceAll("'", "''");
          return Number(
            devSql(
              container,
              `with gone as (delete from sessions where id = (select s.id from sessions s join users u on u.id = s.user_id where u.email = '${email}' order by s.last_seen_at desc nulls last limit 1) returning 1) select count(*) from gone`,
            ),
          );
        };
        if (!container) {
          t.skip(
            '使当前会话到期或被吊销',
            '未带 --db-container：开发环境没有吊销指定会话的接口，本用例改由故障代理对受保护请求代答 401，服务端会话本身仍有效',
          );
        }
        const original = '会话失效用例的原文';
        await host.editor.open(original);
        host.keys.caretToEnd();
        const before = host.editor.get();
        const alerts = watchAlerts(host);
        const mark = host.log.mark();
        const long = host.speech.render(LONG);
        host.speech.load(long.file);
        host.keys.voice();
        await sleep(5_000);
        const phaseBefore = (await host.bridge('window.pressay.voice.getState()', 'capsule.html'))
          ?.phase;
        // New connections are answered with 401; dropping the open ones makes the running task
        // ask for a new ticket, which is a protected request.
        let revoked = null;
        if (container) {
          revoked = revoke();
          t.check(
            '使当前会话到期或被吊销',
            revoked > 0,
            `开发库删除该账户最近使用的会话 ${revoked} 条（服务端吊销）`,
          );
        } else {
          await t.network.set('unauthorized');
        }
        t.network.drop();
        const cutAt = Date.now();
        const dropped = await host.ui.wait(
          async () => (await authState(host))?.signedIn === false,
          UNAUTHORIZED_WAIT_MS / 1000,
        );
        const droppedMs = Date.now() - cutAt;
        await t.network.set('pass');
        host.keys.release();
        await host.ui.waitWindow('login.html', WINDOW_WAIT_SECONDS);
        await sleep(3_000);
        const shown = await alerts.stop();
        const events = host.log.since(mark);
        const windows = await host.ui.windows();
        const phaseAfter = (await host.bridge('window.pressay.voice.getState()', 'capsule.html'))
          ?.phase;
        const delivered = events.filter((event) => event.name === 'voice.delivery.completed');
        t.check(
          `有任务进行时受保护请求收到 401（${container ? '服务端吊销' : '由故障代理代答'}）：客户端停止该会话的任务`,
          phaseBefore === 'sustained' &&
            Boolean(dropped) &&
            phaseAfter === 'idle' &&
            delivered.length === 0 &&
            host.editor.get() === before,
          `401 前阶段 ${phaseBefore}；${dropped ? `${droppedMs} ms 后会话被清除` : `${UNAUTHORIZED_WAIT_MS / 1000} 秒内会话未被清除`}；其后阶段 ${phaseAfter}，交付 ${delivered.length} 次，正文${host.editor.get() === before ? '未变' : '被改写'}`,
        );
        const notice = shown.find((entry) => entry.id === ALERT.signedOut);
        t.check(
          '并要求重登',
          Boolean(notice) &&
            windows.includes('login.html') &&
            !windows.includes('hub.html') &&
            windows.filter((page) => page === 'login.html').length === 1,
          `通知：${notice ? brief(notice.text, 60) : '无'}；窗口：${windows.join('、')}`,
        );
        const landed = await signIn(host, accounts.home, accounts.code);
        await sleep(1_500);
        const history = await historyIds(t);
        const words = await dictionary(host);
        t.check(
          '本机历史与词典在同账户重登后恢复',
          landed === 'hub.html' && includesAll(history, seed.history) && hasWord(words, seed.word),
          `失效前历史 ${seed.history.length} 条，现有 ${history.length} 条；词典标记词${hasWord(words, seed.word) ? '仍在' : '丢失'}`,
        );
        t.skip(
          '后台请求收到 401 时静默处理（无任务进行时）',
          '本判据与移动键盘入口写在同一条，桌面上「后台请求 401 保持静默」与账户文档「任何受保护请求 401 即终止会话并要求重登」的期望未区分，桌面应有的表现待人工裁定后再脚本化',
        );
        t.note('unauthorized', { droppedMs, alerts: shown, windows });
        t.evidence('events.json', events);
        t.evidence('proxy.json', t.network.history);
      } finally {
        await restoreHome(t, accounts);
        if (seed) await removeWord(host, seed.word);
      }
    },
  },
  {
    id: 'U5',
    title: 'Upgrade entry of the desktop points at the development website',
    async run(t) {
      const { host } = t;
      const webRunner =
        '需要真实浏览器与 Stripe Sandbox，由官网验收脚本（Playwright）执行，桌面脚本不驱动浏览器';
      const state = await authState(host);
      await host.bridge("window.pressay.windows.openHub('/home')", 'capsule.html');
      await host.ui.waitWindow('hub.html', WINDOW_WAIT_SECONDS);
      // The upgrade button is the card's own child; the realtime usage line has an info button.
      const button = { selector: '[data-testid="sidebar-quota"] > button' };
      const name =
        '由桌面升级进入官网：升级入口指向开发官网订阅页（拦截主窗口的 window.open，未真正打开浏览器）';
      if (!(await host.ui.wait(() => host.ui.exists('hub.html', button), 5))) {
        t.skip(
          name,
          `主窗口侧栏没有升级入口（权益来源 ${state?.entitlement?.source ?? '未知'}，周期额度 ${state?.quota?.wordsLimitPerPeriod ?? '无'}）；需用 Free 且有周期额度的账户重跑`,
        );
      } else {
        // The development profile has no hook that records instead of opening the browser, so
        // the page's own `window.open` is replaced for the duration of one click.
        await host.bridge(
          `(() => { window.__acceptanceOpened = []; window.__acceptanceOpen = window.open;
            window.open = (url) => { window.__acceptanceOpened.push(String(url)); return null; }; return true; })()`,
        );
        let opened = [];
        try {
          await host.ui.click('hub.html', button);
          await sleep(500);
          opened = await host.bridge('window.__acceptanceOpened');
        } finally {
          await host.bridge(
            '(() => { if (window.__acceptanceOpen) window.open = window.__acceptanceOpen; delete window.__acceptanceOpen; delete window.__acceptanceOpened; return true; })()',
          );
        }
        const target = opened.length === 1 ? new URL(opened[0]) : null;
        const expected = new URL(host.options.webUrl ?? 'http://127.0.0.1:10041');
        t.check(
          name,
          target !== null &&
            target.origin === expected.origin &&
            /\/pricing\/?$/u.test(target.pathname) &&
            !target.hostname.endsWith('pressay.ai'),
          `请求打开 ${opened.length} 个地址：${opened.join('、') || '无'}`,
        );
      }
      // The upgrade button again, this time without interception: the page must open in the
      // default browser. Hosts that can read browser tabs look for it there and close that tab;
      // the subscription flow on the page itself is the website runner's (its U5 part).
      const browserName = '通过默认浏览器进入订阅流程';
      if (!host.apps || !(await host.ui.exists('hub.html', button))) {
        t.skip(browserName, `该宿主读不到浏览器标签页或没有升级入口；${webRunner}`);
      } else {
        const tabsScript = (browser) =>
          browser === 'Safari'
            ? 'tell application "Safari" to get URL of every tab of every window'
            : 'tell application "Google Chrome" to get URL of every tab of every window';
        const openedTabs = () =>
          ['Google Chrome', 'Safari']
            .filter((browser) => host.apps.running(browser))
            .flatMap((browser) =>
              spawnSync('osascript', ['-e', tabsScript(browser)], { encoding: 'utf8' })
                .stdout.split(', ')
                .map((url) => ({ browser, url: url.trim() })),
            )
            .filter((tab) => /:10041\/[^ ]*pricing/u.test(tab.url));
        const before = openedTabs().length;
        await host.ui.click('hub.html', button);
        let found = [];
        for (let attempt = 0; attempt < 20 && found.length <= before; attempt += 1) {
          await sleep(500);
          found = openedTabs();
        }
        t.check(
          browserName,
          found.length > before,
          found.length > before
            ? `默认浏览器打开 ${found.at(-1).browser}：${found.at(-1).url}`
            : '10 秒内浏览器里没有出现开发官网订阅页',
        );
        for (const browser of new Set(found.map((tab) => tab.browser))) {
          const quote = (text) => `"${text.replaceAll('"', '\\"')}"`;
          spawnSync('osascript', [
            '-e',
            `tell application ${quote(browser)} to close (every tab of every window whose URL contains ":10041/" and URL contains "pricing")`,
          ]);
        }
      }
      t.skip('未同意条款时尝试支付：不能进入 Stripe', webRunner);
      t.skip('在收银台放弃付款后切回桌面再次升级：未完成订单可继续支付且不另建订单', webRunner);
      t.skip('访问旧公测领取页：明确公测已结束，不唤起 App、不授予 Pro', webRunner);
    },
  },
];
