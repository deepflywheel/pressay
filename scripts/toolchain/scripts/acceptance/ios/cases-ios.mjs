/**
 * Acceptance cases that only exist on iOS: onboarding gates against the real system state (O1),
 * revoking and restoring permissions (R2), picture in picture (R3), a lost and a slow network (R4),
 * the TestFlight install and the upgrade (I1, I2), and the mobile side of the account language
 * sync (L3) and of the dictionary sync recovery (H6), where the other device is a session of the
 * development backend on the same account (desktop/dev-api.mjs). Recording across the lock screen
 * is the shared D5 (mobile/cases-more.mjs).
 *
 * They drive the Settings application through the device driver (Pressay's own page: microphone,
 * the keyboard and its full access), Safari for a video page this module serves, and the LAN
 * forward of the host for network conditions. Content quality is not judged.
 */
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brief } from '../report.mjs';
import { sleep } from '../mobile/util.mjs';
import { openDevSession } from '../desktop/dev-api.mjs';

const PRODUCT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../..');
const DEV_ACCOUNT_SOURCE = 'packages/dev-account/code/src/test-accounts.ts';

const SAY_A = '今天下午三点在二号会议室开项目周会';
const SAY_B = '请大家提前准备好本周的进度和风险';
const SAY_LONG =
  '这周的项目进展整体顺利，前端页面已经完成联调，后端接口也都通过了测试。下周一我们安排一次完整的回归，' +
  '重点看支付和登录两条主路径，同时请设计同学把新版图标发到群里，周三之前定稿。';

// apps/mobile/src/app/screens/PermissionPages.tsx, OnboardingScreen.tsx, AuthScreen.tsx
const TEXT = {
  microphone: ['开启麦克风权限', '允许麦克风访问'],
  addKeyboard: ['设置 Pressay 键盘', '设置未完成'],
  fullAccess: ['允许完全访问'],
  switch: ['切换键盘以激活 Pressay'],
  typing: ['添加打字键盘'],
  authTitle: '登录 Pressay',
  authEmail: '邮箱',
  authSend: '获取验证码',
  authCodeTitle: '输入验证码',
  authCode: '6 位验证码',
  authVerify: '登录',
  authChangeEmail: '更换邮箱',
  consentAgree: '同意并继续',
  tabHistory: '历史记录',
  tabDictionary: '词典',
  tabAccount: '账户',
  signOut: '退出登录',
  signOutTitle: '退出登录',
  // apps/mobile/src/keyboard: shown on the voice surface when full access is off
  needsFullAccess: '需要完全访问',
  openSettings: '打开设置',
};

async function until(probe, { timeout = 15_000, every = 700 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() >= deadline) return null;
    await sleep(every);
  }
}

const has = (labels, texts) =>
  [texts].flat().some((text) => labels.some((label) => label.includes(text)));

/** The page the application shows, by its title. */
function pageOf(labels) {
  if (has(labels, [TEXT.authTitle, TEXT.authChangeEmail])) return 'auth';
  if (has(labels, TEXT.consentAgree)) return 'consent';
  if (has(labels, TEXT.microphone)) return 'microphone';
  if (has(labels, TEXT.typing)) return 'typing';
  if (has(labels, TEXT.addKeyboard)) return 'addKeyboard';
  if (has(labels, TEXT.switch)) return 'switch';
  if (has(labels, TEXT.fullAccess)) return 'fullAccess';
  if (labels.includes(TEXT.tabHistory) && labels.includes(TEXT.tabDictionary)) return 'home';
  return 'unknown';
}

async function page(host) {
  return pageOf(await host.app.labels());
}

/** Labels once the app shows something more than its shell (it may be reloading its JavaScript). */
async function settledLabels(host, timeout = 20_000) {
  const content = (labels) =>
    labels.filter((label) => label !== 'Pressay' && label !== '视频' && !label.startsWith('!,'));
  return (
    (await until(
      async () => {
        const labels = await host.app.labels();
        return content(labels).length > 2 ? labels : null;
      },
      { timeout },
    )) ?? (await host.app.labels())
  );
}

async function settledPage(host) {
  return pageOf(await settledLabels(host));
}

function lack(host, ...capabilities) {
  for (const capability of capabilities) {
    const [group, method] = capability.split('.');
    const reason = host.limits?.[method] ?? host.limits?.[capability];
    if (reason) return reason;
    if (typeof host[group]?.[method] !== 'function') return `宿主没有 ${capability}`;
  }
  return null;
}

function skipAll(t, names, reason) {
  for (const name of names) t.skip(name, reason);
}

// --- accounts ----------------------------------------------------------------------------------

let devAccountCache = null;
function devAccounts() {
  if (devAccountCache) return devAccountCache;
  const source = readFileSync(path.join(PRODUCT_ROOT, DEV_ACCOUNT_SOURCE), 'utf8');
  const pick = (name) => new RegExp(`${name}\\s*=\\s*'([^']+)'`, 'u').exec(source)?.[1] ?? null;
  devAccountCache = {
    emails: [pick('DF_DEV_TEST_ACCOUNT_EMAIL'), pick('DF_DEV_BILLING_TEST_ACCOUNT_EMAIL')],
    code: pick('DF_DEV_TEST_ACCOUNT_OTP'),
  };
  return devAccountCache;
}

/** The fixed development code; never logged, never put into check details. */
function codeFor(email) {
  const { emails, code } = devAccounts();
  if (!code || !emails.includes(email)) throw new Error(`${email} has no fixed development code`);
  return code;
}

async function signOut(host) {
  await host.app.tab(TEXT.tabAccount);
  const email = (
    await until(async () => (await host.app.labels()).find((label) => label.includes('@')), {
      timeout: 15_000,
    })
  )?.trim();
  if (!email) throw new Error('the account page shows no e-mail row');
  await host.app.tap(email);
  await sleep(1500);
  const pressed = await host.app.tap(TEXT.signOut);
  if (!pressed.ok) throw new Error('no sign-out button');
  await sleep(1500);
  await host.app.tap(TEXT.signOut);
  const out = await until(async () => (await page(host)) === 'auth', { timeout: 20_000 });
  if (!out) throw new Error('still signed in after confirming sign-out');
}

async function signIn(host, email) {
  if (await host.app.has(TEXT.authChangeEmail)) await host.app.tap(TEXT.authChangeEmail);
  // Signing in is set-up here, not the behaviour under test. With the system keyboard up, a tap on
  // the send button sometimes only dismissed the keyboard and no request reached the backend
  // (12-13: three fill-and-tap rounds, none in the server log), so the address is submitted with the
  // keyboard's Go key, which runs the same request; the button is the fallback.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await host.app.fill(TEXT.authEmail, `${email}\n`);
    if (await until(() => host.app.has(TEXT.authCodeTitle), { timeout: 6_000 })) break;
    if (await host.app.has(TEXT.authSend)) await host.app.tap(TEXT.authSend);
    if (await until(() => host.app.has(TEXT.authCodeTitle), { timeout: 8_000 })) break;
    if (!(await host.app.has(TEXT.authSend))) break;
  }
  if (!(await until(() => host.app.has(TEXT.authCodeTitle), { timeout: 20_000 }))) {
    const shown = (await host.app.labels()).filter((label) => !label.includes('@')).join('、');
    throw new Error(
      `no code page after asking for a code; the screen shows: ${shown.slice(0, 200)}`,
    );
  }
  await host.app.fill(TEXT.authCode, codeFor(email));
  await host.app.tap(TEXT.authVerify);
  const left = await until(async () => (await page(host)) !== 'auth', { timeout: 30_000 });
  if (!left) throw new Error('still on the sign-in page after the code');
  if ((await page(host)) === 'consent') {
    await host.app.tap(TEXT.consentAgree);
    await sleep(2000);
  }
}

// --- development database (onboarding flag) --------------------------------------------------

/**
 * Sets the account's iOS onboarding flag in the development database. The development stack has no
 * interface for it; the flag lives in user_preferences.onboarding_completed_ios. The container is
 * named by --dev-db; only a local development database is ever touched.
 */
function setOnboarded(container, email, value) {
  const sql =
    `update user_preferences set onboarding_completed_ios=${value ? 'true' : 'false'} ` +
    `where user_id=(select id from users where email='${email.replace(/'/gu, '')}') returning 1`;
  const out = execFileSync(
    'docker',
    ['exec', container, 'psql', '-U', 'pressay', '-d', 'pressay', '-Atc', sql],
    { encoding: 'utf8' },
  );
  if (!out.includes('1')) throw new Error(`no preferences row for ${email} in ${container}`);
}

// --- O1 ------------------------------------------------------------------------------------------

const O1 = {
  id: 'O1',
  title: 'Onboarding follows the real system state',
  platforms: ['ios'],
  standalone: true,
  async run(t) {
    const { host } = t;
    const gates = [
      ['microphone', '麦克风'],
      ['addKeyboard', '键盘启用'],
      ['fullAccess', '完全访问'],
    ];
    const names = [
      ...gates.flatMap(([, name]) => [
        `${name}：未完成就返回 App 时停留在该页`,
        `${name}：在系统里完成后返回 App 无需重启即继续`,
      ]),
      '键盘切换：未切到 Pressay 时停留，切换后继续',
    ];
    const container = host.options.devDb;
    const reason =
      lack(
        host,
        'device.permission',
        'device.keyboardEnabled',
        'device.settingsVisit',
        'app.fill',
      ) ??
      (container
        ? null
        : '未给 --dev-db：引导只对从未完成 iOS 引导的账户出现，开发环境没有重置引导的接口，脚本要改开发库的引导标记');
    if (reason) return skipAll(t, names, reason);
    const { primary, secondary } = host.options.accounts;
    if (!secondary)
      return skipAll(
        t,
        names,
        '未给第二测试账户：设备上的引导进度按账户保留，要换一个账户才能从第一步走',
      );

    // The device keeps the onboarding progress of the account that last ran it; signing in with the
    // other account starts from the first page. Its server flag is reset so that it gets onboarding.
    setOnboarded(container, secondary, false);
    try {
      await host.device.permission('microphone', 'revoked');
      await host.device.permission('fullAccess', 'revoked');
      await host.device.keyboardEnabled(false);
      await host.app.open();
      if ((await page(host)) !== 'auth') await signOut(host);
      await signIn(host, secondary);
      await t.shot('onboarding-start');

      // A page this host cannot distinguish from a later one would turn into a false pass, so every
      // step checks the page title itself.
      const runGate = async (gate, name, complete) => {
        const reached = await until(async () => (await page(host)) === gate, { timeout: 20_000 });
        if (!reached) {
          t.fail(
            `${name}：未完成就返回 App 时停留在该页`,
            `应在「${gate}」页，实为 ${await page(host)}`,
          );
          t.skip(`${name}：在系统里完成后返回 App 无需重启即继续`, '前一步未到达该页');
          return false;
        }
        // Looked in Settings, changed nothing, came back.
        await host.device.settingsVisit();
        await host.app.open();
        await sleep(2500);
        const stayed = await page(host);
        t.check(`${name}：未完成就返回 App 时停留在该页`, stayed === gate, `返回后在 ${stayed}`);
        await complete();
        // 1 = not running: iOS ends an application whose privacy permission changes.
        const ended = (await host.op({ op: 'state', app: host.options.bundle })).state === 1;
        await host.app.open();
        const moved = await until(
          async () => {
            const now = await page(host);
            return now !== gate && now !== 'unknown' ? now : null;
          },
          { timeout: 15_000 },
        );
        await t.shot(`after-${gate}`);
        t.check(
          `${name}：在系统里完成后返回 App 无需重启即继续`,
          Boolean(moved),
          `返回后到 ${moved ?? (await page(host))}${ended ? '（系统改权限时结束了 App，返回即冷启动，这不是产品要求的重启）' : ''}`,
        );
        return Boolean(moved);
      };

      if (
        await runGate('microphone', '麦克风', () => host.device.permission('microphone', 'granted'))
      ) {
        if (await runGate('addKeyboard', '键盘启用', () => host.device.keyboardEnabled(true))) {
          await runGate('fullAccess', '完全访问', () =>
            host.device.permission('fullAccess', 'granted'),
          );
        } else {
          t.skip('完全访问：未完成就返回 App 时停留在该页', '前一步未通过');
          t.skip('完全访问：在系统里完成后返回 App 无需重启即继续', '前一步未通过');
        }
      }

      const switchName = '键盘切换：未切到 Pressay 时停留，切换后继续';
      if ((await page(host)) === 'switch') {
        const labels = await host.app.labels();
        await t.shot('switch');
        // The page's own field takes the keyboard; the system keyboard comes up first on iOS.
        const field = labels.find((label) => /输入|点这里|试一试/u.test(label));
        if (field) await host.app.tap(field);
        await sleep(1500);
        const stayed = (await page(host)) === 'switch';
        let advanced = false;
        try {
          await host.device.inputMethod('pressay');
          advanced = Boolean(
            await until(async () => !['switch', 'unknown'].includes(await page(host)), {
              timeout: 15_000,
            }),
          );
        } catch (error) {
          t.note('切换键盘失败', error.message);
        }
        t.check(
          switchName,
          stayed && advanced,
          `切换前停留：${stayed}；切换后到 ${await page(host)}`,
        );
      } else {
        t.skip(switchName, `完全访问之后没有出现切换键盘页（现在是 ${await page(host)}）`);
      }
    } finally {
      // Back to the state the other cases need: every permission on, the primary account, onboarding done.
      // Settings sometimes misses a step on the first try; a later case needs all three back, so
      // each is tried twice and a failure is written down instead of passing silently.
      const restore = async (what, step) => {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            await step();
            return;
          } catch (error) {
            if (attempt === 1) t.note(`${what}未还原`, error.message);
          }
        }
      };
      await restore('键盘', () => host.device.keyboardEnabled(true));
      await restore('完全访问', () => host.device.permission('fullAccess', 'granted'));
      await restore('麦克风', () => host.device.permission('microphone', 'granted'));
      setOnboarded(container, secondary, true);
      await host.app.kill().catch(() => {});
      await host.app.open().catch(() => {});
      if ((await page(host).catch(() => 'unknown')) !== 'auth') await signOut(host).catch(() => {});
      await signIn(host, primary).catch(() => {});
    }
  },
};

// --- R2 ------------------------------------------------------------------------------------------

const R2 = {
  id: 'R2',
  title: 'Revoking and restoring permissions',
  platforms: ['ios'],
  async run(t) {
    const { host } = t;
    const { START, STOP } = host.labels;
    const names = {
      blocked: '撤销完全访问后语音被阻止且给出恢复入口',
      typing: '撤销完全访问后本地英文打字仍可用',
      pages: '撤销完全访问后主 App 其他页面仍可使用',
      fullAccessHint: '撤销完全访问：App 按真实权限状态提示',
      fullAccessBack: '重新开启完全访问后无需重启即可正常口述',
      micHint: '撤销麦克风：App 按真实权限状态提示',
      micBack: '重新开启麦克风后无需重启即可正常口述',
    };
    const reason = lack(host, 'device.permission', 'keyboard.keys', 'keyboard.surface');
    if (reason) return skipAll(t, Object.values(names), reason);

    try {
      await host.device.permission('fullAccess', 'revoked');
      await host.target.open();
      await host.keyboard.tap(START);
      await sleep(3000);
      const keyboard = await host.keyboard.labels();
      await t.shot('voice-without-full-access');
      t.check(
        names.blocked,
        has(keyboard, TEXT.needsFullAccess) &&
          has(keyboard, TEXT.openSettings) &&
          !has(keyboard, STOP),
        brief(keyboard.filter((label) => /访问|设置|录音|完成/u.test(label)).join('、')),
      );
      const before = await host.target.text();
      // English typing specifically: the pinyin layout would compose 'ok' into a candidate.
      if (!(await host.keyboard.surface('EN')).ok) await host.keyboard.surface('typing');
      await host.keyboard.keys(['o', 'k']);
      const typed = await host.target.text();
      // The field capitalises a sentence's first letter on its own ("Ok"); the keys reached it
      // either way.
      t.check(names.typing, typed.toLowerCase() === `${before}ok`.toLowerCase(), brief(typed));
      await host.keyboard.surface('voice').catch(() => {});

      await host.app.open();
      const gate = await settledLabels(host);
      await t.shot('app-without-full-access');
      t.check(names.fullAccessHint, has(gate, TEXT.fullAccess), brief(gate.slice(0, 6).join('、')));
      await host.app.tab(TEXT.tabHistory);
      const history = await host.app.history(1).catch(() => null);
      t.check(
        names.pages,
        Array.isArray(history) && history.length > 0,
        brief(history?.[0] ?? '读不到历史'),
      );

      await host.device.permission('fullAccess', 'granted');
      await host.app.open();
      const restoredPage = await settledPage(host);
      await host.target.open();
      const back = await t.voice({ say: SAY_A });
      t.check(
        names.fullAccessBack,
        restoredPage === 'home' && back.recording && back.changedMs !== null,
        `恢复后主 App：${restoredPage}；口述${back.recording ? '已开始' : '未开始'}，${back.changedMs !== null ? '已写入' : '未写入'}`,
      );

      await host.device.permission('microphone', 'revoked');
      // iOS ends an application whose privacy permission is withdrawn; this opening is a cold start.
      await host.app.open();
      const micGate = await settledLabels(host);
      await t.shot('app-without-microphone');
      t.check(names.micHint, has(micGate, TEXT.microphone), brief(micGate.slice(0, 6).join('、')));
      // Observation only: what the keyboard shows when asked to record without the permission.
      await host.target.open();
      await host.keyboard.tap(START);
      await sleep(4000);
      t.evidence(
        'keyboard-without-microphone.json',
        JSON.stringify(await host.keyboard.labels(), null, 2),
      );
      await host.settle();

      await host.device.permission('microphone', 'granted');
      await host.app.open();
      const micPage = await settledPage(host);
      await host.target.open();
      const mic = await t.voice({ say: SAY_B });
      t.check(
        names.micBack,
        micPage === 'home' && mic.recording && mic.changedMs !== null,
        `恢复后主 App：${micPage}；口述${mic.recording ? '已开始' : '未开始'}，${mic.changedMs !== null ? '已写入' : '未写入'}`,
      );
    } finally {
      await host.device.permission('fullAccess', 'granted').catch(() => {});
      await host.device.permission('microphone', 'granted').catch(() => {});
    }
  },
};

// --- R3 ------------------------------------------------------------------------------------------

/** A looping test video and a page that starts picture in picture and reports playback to this Mac. */
async function servePipPage(host, workDir) {
  const video = path.join(workDir, 'pip.mp4');
  if (!existsSync(video) || statSync(video).size < 1000) {
    execFileSync('ffmpeg', [
      ...['-loglevel', 'error', '-y'],
      ...['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=25:duration=300'],
      ...['-f', 'lavfi', '-i', 'sine=frequency=440:duration=300,volume=0.02'],
      ...['-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '48k'],
      ...['-movflags', '+faststart', video],
    ]);
  }
  const ticks = [];
  const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>pip</title>
<body style="margin:0;padding:16px;font:20px sans-serif">
<video id="v" src="/pip.mp4" playsinline autoplay muted loop controls style="width:100%"></video>
<button aria-label="Start picture in picture" style="font-size:24px;padding:16px;margin-top:16px" onclick="go()">Start picture in picture</button>
<script>
const v=document.getElementById('v');
function go(){if(v.webkitSetPresentationMode){v.webkitSetPresentationMode('picture-in-picture');}else{v.requestPictureInPicture();}v.play();}
setInterval(()=>{navigator.sendBeacon('/tick?t='+v.currentTime.toFixed(2)+'&p='+(v.paused?1:0)+'&m='+(v.webkitPresentationMode||''));},1000);
</script>`;
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://x');
    if (url.pathname === '/tick') {
      ticks.push({
        at: Date.now(),
        time: Number(url.searchParams.get('t')),
        paused: url.searchParams.get('p') === '1',
        mode: url.searchParams.get('m'),
      });
      response.end();
      return;
    }
    if (url.pathname === '/pip.mp4') {
      const size = statSync(video).size;
      const range = /bytes=(\d+)-(\d*)/u.exec(request.headers.range ?? '');
      const start = range ? Number(range[1]) : 0;
      const end = range && range[2] ? Number(range[2]) : size - 1;
      response.writeHead(range ? 206 : 200, {
        'content-type': 'video/mp4',
        'accept-ranges': 'bytes',
        'content-length': end - start + 1,
        ...(range ? { 'content-range': `bytes ${start}-${end}/${size}` } : {}),
      });
      createReadStream(video, { start, end }).pipe(response);
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host.browser.lan, resolve);
  });
  return {
    url: `http://${host.browser.lan}:${server.address().port}/`,
    ticks,
    close: () => server.close(),
  };
}

/** Whether the video time advanced across a window, from the page's own reports. */
function playedThrough(ticks, from, to) {
  const inside = ticks.filter((tick) => tick.at >= from && tick.at <= to);
  if (inside.length < 2)
    return { known: false, detail: `窗口内只收到 ${inside.length} 次播放回报` };
  const advanced = inside.at(-1).time - inside[0].time;
  const seconds = (inside.at(-1).at - inside[0].at) / 1000;
  const paused = inside.some((tick) => tick.paused);
  return {
    known: true,
    ok: !paused && advanced > seconds * 0.8,
    detail: `${seconds.toFixed(1)} 秒内视频前进 ${advanced.toFixed(1)} 秒${paused ? '，其间出现暂停' : ''}（画中画状态：${[...new Set(inside.map((tick) => tick.mode))].join('/')}）`,
  };
}

const R3 = {
  id: 'R3',
  title: 'Picture in picture coexistence',
  platforms: ['ios'],
  async run(t) {
    const { host } = t;
    const names = {
      first: '先开视频画中画再口述：正常交付',
      firstVideo: '先开视频画中画再口述：视频持续播放',
      second: '先重启 Pressay 再开视频画中画并口述：正常交付',
      secondVideo: '先重启 Pressay 再开视频画中画并口述：视频持续播放',
      visible: '宿主界面不出现 Pressay 的可见画中画',
    };
    if (!host.browser?.lan)
      return skipAll(t, Object.values(names), '没有这台 Mac 的局域网地址，测试视频页架不起来');
    const page = await servePipPage(host, path.join(PRODUCT_ROOT, 'artifacts/acceptance/ios/work'));
    const startPip = async () => {
      await host.browser.open(page.url);
      await sleep(3000);
      const tapped = await host.browser.tap('Start picture in picture', 8);
      await sleep(3000);
      const live = () => page.ticks.slice(-3).some((tick) => tick.mode === 'picture-in-picture');
      if (tapped.ok && live()) return true;
      // Fallback: the player's own picture-in-picture control, shown after a tap on the video.
      for (const label of [
        '画中画',
        'Picture in Picture',
        '开始画中画',
        'Start Picture in Picture',
      ]) {
        if ((await host.browser.tap(label, 2)).ok) {
          await sleep(3000);
          if (live()) return true;
        }
      }
      return false;
    };
    const round = async (label, nameDelivered, nameVideo) => {
      if (!(await startPip())) {
        t.skip(nameDelivered, '视频画中画没有开起来（页面未回报画中画状态）');
        t.skip(nameVideo, '视频画中画没有开起来');
        return;
      }
      const from = Date.now();
      await host.target.open();
      const run = await t.voice({ say: SAY_A });
      await t.shot(`${label}-delivered`);
      await sleep(2000);
      const to = Date.now();
      t.check(
        nameDelivered,
        run.recording && run.changedMs !== null && run.after.length > run.before.length,
        brief(run.after),
      );
      const played = playedThrough(page.ticks, from, to);
      if (played.known) t.check(nameVideo, played.ok, played.detail);
      else t.skip(nameVideo, `${played.detail}：Safari 在后台不回报时判不了`);
      // Ends the video's picture in picture before the next round: back to the page and pause it.
      await host.browser.open(page.url).catch(() => {});
    };
    try {
      await round('pip-first', names.first, names.firstVideo);
      await host.app.kill();
      await host.app.open();
      await round('restart-first', names.second, names.secondVideo);
      t.skip(names.visible, '驱动读不到系统画中画浮层归属哪个应用；两轮交付时的截图留作人工核对');
    } finally {
      page.close();
      t.evidence('playback.json', JSON.stringify(page.ticks, null, 1));
      await host.device.home().catch(() => {});
    }
  },
};

// --- R4 ------------------------------------------------------------------------------------------

const R4 = {
  id: 'R4',
  title: 'Lost packets and a weak network',
  platforms: ['ios'],
  async run(t) {
    const { host } = t;
    const { START, STOP } = host.labels;
    const names = {
      lossDelivered: '录音中丢包 3 秒后恢复：20 秒内完成交付或明确保存到历史',
      lossOnce: '丢包恢复后结果与历史一致、不重复写入',
      weakDelivered: '极弱网络下长段口述：停止后 20 秒内完整交付',
      weakNoFalseError: '极弱网络下不误报失败',
    };
    const reason = lack(host, 'device.network');
    if (reason) return skipAll(t, Object.values(names), reason);
    t.skip('释放麦克风', '文件语料下采音由文件替换，麦克风指示由真实麦克风冒烟判定');
    try {
      // 3 s of loss in the middle of a recording: the connection stays, the bytes are held back.
      const audio = host.speech.render(SAY_B);
      host.speech.load(audio.file);
      await host.target.open();
      const before = await host.target.text();
      const [latestBefore = ''] = await host.app.history(1);
      await host.target.focus();
      if (!(await host.keyboard.tap(START)).ok) throw new Error('cannot start the recording');
      await sleep((audio.seconds / 2) * 1000);
      await host.device.network('stall');
      await sleep(3000);
      await host.device.network('online');
      await sleep((audio.seconds / 2 + 1) * 1000);
      const recording = await host.keyboard.has(STOP);
      await host.keyboard.tap(STOP);
      const stoppedAt = Date.now();
      let after = before;
      while (Date.now() - stoppedAt < 20_000) {
        after = await host.target.text();
        if (after !== before) break;
        await sleep(400);
      }
      const deliveredMs = after !== before ? Date.now() - stoppedAt : null;
      await t.shot('after-loss');
      const added = after.startsWith(before) ? after.slice(before.length) : after;
      const [latest = ''] = await host.app.history(1);
      // An entry that reports a failed or unfinished transcription is not "saved to history".
      const failedEntry = /尚未完成|已被取消|音频无声|重试/u.test(latest);
      const savedOnly =
        deliveredMs === null && latest !== latestBefore && latest.length > 0 && !failedEntry;
      t.check(
        names.lossDelivered,
        recording && (deliveredMs !== null || savedOnly),
        deliveredMs !== null
          ? `停止后 ${deliveredMs} ms 写入`
          : `未写入；历史最新：${brief(latest)}`,
      );
      await sleep(5000);
      const settled = await host.target.text();
      t.check(
        names.lossOnce,
        (deliveredMs !== null && latest === added && settled === after) ||
          (savedOnly && settled === before),
        `写入：${brief(added)}；历史：${brief(latest)}；5 秒后正文${settled === after ? '未再变化' : '又变化'}`,
      );

      // A weak link for a whole long dictation.
      await host.device.network('slow');
      await host.target.open();
      const long = await t.voice({ say: SAY_LONG, wait: 20 });
      await t.shot('after-weak');
      const keyboard = await host.keyboard.labels();
      t.check(
        names.weakDelivered,
        long.recording && long.changedMs !== null && long.after.length > long.before.length + 40,
        long.changedMs !== null
          ? `停止后 ${long.changedMs} ms 写入：${brief(long.after)}`
          : '20 秒内未写入',
      );
      // Without a delivery there is nothing for a false error to be false about.
      t.check(
        names.weakNoFalseError,
        long.changedMs !== null && !keyboard.some((label) => /失败|网络不可用|重试/u.test(label)),
        brief(
          keyboard.filter((label) => /失败|网络|重试/u.test(label)).join('、') || '键盘无错误提示',
        ),
      );
    } finally {
      await host.device.network('online').catch(() => {});
      t.evidence('network.json', JSON.stringify(host.device.networkHistory ?? [], null, 2));
    }
  },
};

// --- D5 ------------------------------------------------------------------------------------------

// --- L3, H6: another device on the same account ------------------------------------------------

/** The other device: a session of the development backend on the same account (desktop/dev-api.mjs). */
async function otherDevice(host, email) {
  return openDevSession({
    appRoot: PRODUCT_ROOT,
    backendPort: Number(host.options.backendPort ?? 10040),
    email,
  });
}

/** Language words of the main app and the keyboard's voice tab, per interface language. */
// apps/mobile/src/ui/generated-localizations.json, curated-localizations.json
// (mobile.language.follow_system), language-names.localized.ts, keyboard/strings.localized.ts
const LANGUAGES = {
  'zh-CN': {
    tabHome: '首页',
    tabAccount: '账户',
    settings: '设置',
    language: '界面语言',
    follow: '跟随系统',
    voice: '语音',
  },
  'zh-TW': {
    tabHome: '首頁',
    tabAccount: '帳戶',
    settings: '設定',
    language: '介面語言',
    follow: '跟隨系統',
    voice: '語音',
  },
  'en-US': {
    tabHome: 'Home',
    tabAccount: 'Account',
    settings: 'Settings',
    language: 'Interface language',
    follow: 'Follow system',
    voice: 'Voice',
  },
};
const LANGUAGE_NAMES = { 'zh-CN': '简体中文', 'zh-TW': '繁體中文', 'en-US': 'English' };

/** The interface language the app's bottom tabs are drawn in, or null. */
function appLanguage(labels) {
  for (const [locale, words] of Object.entries(LANGUAGES)) {
    if (labels.includes(words.tabHome) && labels.includes(words.tabAccount)) return locale;
  }
  return null;
}

/** The interface language of the Pressay keyboard, read from its voice tab, or null. */
function keyboardLanguage(labels) {
  for (const [locale, words] of Object.entries(LANGUAGES)) {
    if (labels.includes(words.voice)) return locale;
  }
  return null;
}

/** Closes sheets and pages until the bottom tabs show, in whatever language the app shows. */
async function backToTabs(host) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const labels = await host.app.labels();
    if (appLanguage(labels)) return;
    const control = ['Close', '关闭', '關閉', '返回', 'Back'].find((label) =>
      labels.includes(label),
    );
    if (control) await host.app.tap(control);
    else await host.app.back();
    await sleep(1200);
  }
}

/** Opens Account > Settings > Interface language in whatever language the app shows. */
async function openLanguagePicker(host) {
  await host.app.open();
  await backToTabs(host);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const locale = appLanguage(await host.app.labels());
    if (locale) {
      const words = LANGUAGES[locale];
      await host.app.tab(words.tabAccount);
      await sleep(800);
      if (!(await host.app.tap(words.settings)).ok) throw new Error('no settings row');
      await sleep(1000);
      if (!(await host.app.tap(words.language)).ok) throw new Error('no interface language row');
      await sleep(1000);
      return locale;
    }
    await host.app.back();
  }
  throw new Error('the app shows no bottom tabs to start from');
}

/** Picks an option of the interface language picker: a locale, or 'follow' for the system. */
async function chooseLanguage(host, option) {
  const shown = await openLanguagePicker(host);
  const label = option === 'follow' ? LANGUAGES[shown].follow : LANGUAGE_NAMES[option];
  const tapped = await host.app.tap(label);
  if (!tapped.ok) throw new Error(`no language option ${label}`);
  await sleep(2000);
  await backToTabs(host);
}

/** Cold start, then the language the tabs are drawn in. */
async function relaunchLanguage(host) {
  await host.app.kill();
  await host.app.open();
  await sleep(4000);
  return until(async () => appLanguage(await host.app.labels()), { timeout: 15_000 });
}

/** The language of the keyboard over the external draft. */
async function keyboardLanguageNow(host) {
  await host.target.open();
  return until(async () => keyboardLanguage(await host.keyboard.labels()), { timeout: 10_000 });
}

/** The device language normalised the way the product does (zh-Hans → zh-CN, zh-Hant → zh-TW). */
function systemLocale(device) {
  try {
    const out = execFileSync(
      'ideviceinfo',
      ['-u', device, '-q', 'com.apple.international', '-k', 'Language'],
      { encoding: 'utf8' },
    ).trim();
    if (/^zh-Hant/u.test(out) || /^zh-(TW|HK|MO)/u.test(out)) return 'zh-TW';
    if (/^zh/u.test(out)) return 'zh-CN';
    if (/^en/u.test(out)) return 'en-US';
    return null;
  } catch {
    return null;
  }
}

const L3 = {
  id: 'L3',
  title: 'Account language sync and local override',
  platforms: ['ios'],
  async run(t) {
    const { host } = t;
    const names = {
      adopted: '无本机覆盖时采用账户语言',
      consistent: '移动端主 App 与常驻键盘显示一致',
      explicit: '显式选择立即生效并同步到账户',
      follow: '切回跟随系统只清除本机覆盖，继续采用账户语言',
      plain: '账户无显式语言且无本机覆盖时采用归一化系统语言',
    };
    const email = host.options.accounts?.primary;
    if (!email) return skipAll(t, Object.values(names), '没有给出主测试账户');
    const other = await otherDevice(host, email);
    const original = (await other.preferences()).locale ?? null;
    try {
      // 1. This device follows the system; the other device chose Traditional Chinese.
      await chooseLanguage(host, 'follow');
      await other.setPreferences({ locale: 'zh-TW' });
      const adopted = await relaunchLanguage(host);
      await t.shot('adopted-app');
      t.check(names.adopted, adopted === 'zh-TW', `主 App：${adopted ?? '读不出'}，账户：zh-TW`);
      const keyboard = await keyboardLanguageNow(host);
      await t.shot('adopted-keyboard');
      t.check(
        names.consistent,
        adopted === 'zh-TW' && keyboard === 'zh-TW',
        `主 App：${adopted ?? '读不出'}，键盘：${keyboard ?? '读不出'}`,
      );

      // 2. An explicit choice here, then back to following the system.
      await chooseLanguage(host, 'en-US');
      const now = appLanguage(await host.app.labels());
      await sleep(2000);
      const synced = (await other.preferences()).locale;
      t.check(
        names.explicit,
        now === 'en-US' && synced === 'en-US',
        `主 App：${now ?? '读不出'}，账户：${synced}`,
      );
      await chooseLanguage(host, 'follow');
      const following = appLanguage(await host.app.labels());
      const accountAfter = (await other.preferences()).locale;
      const keyboardAfter = await keyboardLanguageNow(host);
      t.check(
        names.follow,
        following === 'en-US' && accountAfter === 'en-US' && keyboardAfter === 'en-US',
        `主 App：${following ?? '读不出'}，键盘：${keyboardAfter ?? '读不出'}，账户：${accountAfter}`,
      );

      // 3. No account language and no local override: the normalised system language.
      await other.setPreferences({ locale: null });
      const plain = await relaunchLanguage(host);
      const system = systemLocale(host.options.device);
      await t.shot('system-language');
      if (!system) {
        t.skip(names.plain, `读不到设备系统语言（ideviceinfo），主 App 为 ${plain ?? '读不出'}`);
      } else {
        t.check(names.plain, plain === system, `主 App：${plain ?? '读不出'}，系统：${system}`);
      }
    } finally {
      await other.setPreferences({ locale: original }).catch((error) => {
        t.note('账户语言未还原', error.message);
      });
      // The device ends on following the system, as the round expects (Simplified Chinese).
      await chooseLanguage(host, 'follow').catch((error) =>
        t.note('本机语言未还原', error.message),
      );
      await relaunchLanguage(host).catch(() => {});
      await other.close();
    }
  },
};

// The dictionary tab's add dialog (the same strings mobile/cases-app.mjs uses).
const DICTIONARY = {
  add: '添加到词典',
  field: '添加新单词',
  submit: '添加单词',
  cancel: '取消',
};

/** Adds a word on the dictionary tab; returns whether the dialog closed without a rejection. */
async function addDictionaryWord(host, word) {
  await host.app.open();
  await host.app.tab(TEXT.tabDictionary);
  await sleep(1000);
  if (!(await host.app.tap(DICTIONARY.add)).ok) throw new Error('no add-word button');
  if (!(await until(() => host.app.has(DICTIONARY.submit), { timeout: 8_000 }))) {
    throw new Error('the add-word dialog did not open');
  }
  await host.app.fill(DICTIONARY.field, word);
  await host.app.tap(DICTIONARY.submit);
  await sleep(1200);
  const open = await host.app.has(DICTIONARY.submit);
  if (open) await host.app.tap(DICTIONARY.cancel);
  return !open;
}

/** Deletes the account's entry `word` through the other device's session (a tombstone merge). */
async function deleteThroughOther(other, word) {
  const listing = await other.request('GET', '/v1/dictionary/entries');
  const entry = listing.entries.find((item) => item.word === word && !item.deletedAt);
  if (!entry) return false;
  const { revision: _revision, ...push } = entry;
  const now = new Date().toISOString();
  await other.request('PATCH', '/v1/dictionary/entries', {
    entries: [{ ...push, deletedAt: now, modifiedAt: now }],
  });
  return true;
}

const sameSet = (left, right) =>
  left.length === right.length && left.every((item) => right.includes(item));

const H6 = {
  id: 'H6',
  title: 'Dictionary sync recovers after a failure',
  platforms: ['ios'],
  async run(t) {
    const { host } = t;
    const names = {
      usable: '同步失败时 A 的原有词典与本地修改仍可使用',
      quiet: '同步失败不额外提示',
      converged: '恢复后两端词典收敛，离线修改保留',
    };
    const reason = lack(host, 'device.network');
    if (reason) return skipAll(t, Object.values(names), reason);
    const email = host.options.accounts?.primary;
    if (!email) return skipAll(t, Object.values(names), '没有给出主测试账户');
    const other = await otherDevice(host, email);
    // Letters only: dictionary words are matched case-insensitively and must be two characters or more.
    const word = `Syncw${Date.now().toString(36).replace(/\d/gu, '')}`;
    try {
      const before = await host.app.dictionary();
      const serverBefore = await other.words();
      t.note('开始时', `A ${before.length} 条，服务端 ${serverBefore.length} 条`);
      const cut = await host.device.network('offline');
      if (cut?.ok === false) throw new Error(`cannot cut the network: ${cut.error}`);
      const accepted = await addDictionaryWord(host, word);
      await sleep(3000);
      const offline = await host.app.dictionary();
      const labels = await host.app.labels();
      await t.shot('offline');
      t.check(
        names.usable,
        accepted && offline.includes(word) && before.every((item) => offline.includes(item)),
        `A 现有 ${offline.length} 条，离线新增${offline.includes(word) ? '在' : '不在'}；原有缺失：${before.filter((item) => !offline.includes(item)).join('、') || '无'}`,
      );
      const alert = labels.find((label) => /同步失败|网络不可用|连接失败|无法同步/u.test(label));
      t.check(names.quiet, !alert, alert ? `出现提示：${alert}` : '无提示');

      // Back online, then the app returns to the front.
      // UNVERIFIED: returning to the front is what triggers the mobile dictionary sync.
      await host.device.network('online');
      await host.device.home();
      await sleep(62_000);
      await host.app.open();
      let server = [];
      for (let attempt = 0; attempt < 15; attempt += 1) {
        await sleep(2000);
        server = await other.words();
        if (server.includes(word)) break;
      }
      const local = await host.app.dictionary();
      await t.shot('converged');
      t.check(
        names.converged,
        server.includes(word) && sameSet(server, local),
        `服务端 ${server.length} 条、A ${local.length} 条，离线新增${server.includes(word) ? '已' : '未'}到服务端`,
      );
    } finally {
      await host.device.network('online').catch(() => {});
      const removed = await deleteThroughOther(other, word).catch((error) => {
        t.note('测试词条未清理', error.message);
        return null;
      });
      if (removed === false) t.note('测试词条', `服务端没有 ${word}，无需清理`);
      await other.close();
    }
  },
};

// --- I1, I2 ------------------------------------------------------------------------------------

const PACKAGES_REASON =
  '未提供本轮候选安装包（--candidate-package，I2 另需 --previous-package）：TestFlight 安装要本人 Apple 账户确认，脚本不代点';

const I1 = {
  id: 'I1',
  title: 'First install of the candidate',
  platforms: ['ios'],
  standalone: true,
  async run(t) {
    const { host } = t;
    const names = [
      '版本与 build 对应本轮候选',
      '首次打开进入未登录状态',
      '不提前申请麦克风或通知权限',
      '不自动添加系统键盘',
    ];
    const { candidate, candidateVersion } = host.options.packages ?? {};
    if (!candidate) return skipAll(t, names, PACKAGES_REASON);
    host.device.install(candidate, { replace: false });
    const version = host.device.version();
    t.check(
      names[0],
      !candidateVersion || `${version.name} (${version.build})`.includes(candidateVersion),
      `${version.name} (${version.build})`,
    );
    await host.app.open();
    await sleep(4000);
    const labels = await host.app.labels();
    await t.shot('first-open');
    t.check(names[1], pageOf(labels) === 'auth', `首屏：${pageOf(labels)}`);
    const alert = await host.op({
      op: 'exists',
      app: 'com.apple.springboard',
      label: '麦克风',
      timeout: 2,
    });
    t.check(names[2], alert.exists !== true);
    await host.device.settingsVisit();
    const keyboardRow = await host.op({
      op: 'exists',
      app: 'com.apple.Preferences',
      label: '键盘',
      timeout: 2,
    });
    t.check(
      names[3],
      keyboardRow.exists !== true,
      keyboardRow.exists ? 'Pressay 设置页已有键盘项' : '',
    );
  },
};

/**
 * UNVERIFIED as a whole: no previous and candidate packages were at hand when this was written.
 * The previous build is installed clean, set up (sign-in, keyboard, full access) and given data; the
 * candidate is installed over it and everything is read back.
 */
const I2 = {
  id: 'I2',
  title: 'Upgrade keeps data and the keyboard',
  platforms: ['ios'],
  standalone: true,
  async run(t) {
    const { host } = t;
    const names = {
      version: '升级后版本正确',
      signedIn: '登录与引导状态保留',
      data: '历史、词典完整',
      keyboard: '无需重新添加键盘或授权',
      voice: '口述与改写继续可用',
      order: '自定义键盘顺序保留',
    };
    const { candidate, previous, candidateVersion } = host.options.packages ?? {};
    if (!candidate || !previous) return skipAll(t, Object.values(names), PACKAGES_REASON);
    t.skip(names.order, '驱动没有拖动排序键盘的手段');
    const { primary } = host.options.accounts;
    host.device.install(previous, { replace: false });
    await host.device.keyboardEnabled(true);
    await host.device.permission('fullAccess', 'granted');
    await host.device.permission('microphone', 'granted');
    await host.app.open();
    await signIn(host, primary);
    await host.target.open();
    const prepared = await t.voice({ say: SAY_A });
    if (!prepared.recording || prepared.changedMs === null)
      throw new Error('the previous build did not dictate');
    const historyBefore = await host.app.history(5);
    const dictionaryBefore = await host.app.dictionary();

    host.device.install(candidate, { replace: true });
    const version = host.device.version();
    t.check(
      names.version,
      !candidateVersion || `${version.name} (${version.build})`.includes(candidateVersion),
      `${version.name} (${version.build})`,
    );
    await host.app.open();
    const landed = await until(
      async () => {
        const now = await page(host);
        return now === 'unknown' ? null : now;
      },
      { timeout: 20_000 },
    );
    t.check(names.signedIn, landed === 'home', `升级后首屏：${landed}`);
    const historyAfter = await host.app.history(5);
    const dictionaryAfter = await host.app.dictionary();
    t.check(
      names.data,
      JSON.stringify(historyAfter) === JSON.stringify(historyBefore) &&
        JSON.stringify(dictionaryAfter) === JSON.stringify(dictionaryBefore),
      `历史 ${historyAfter.length}/${historyBefore.length} 条，词典 ${dictionaryAfter.length}/${dictionaryBefore.length} 条`,
    );
    await host.device.settingsVisit();
    const keyboardOn = await host.op({
      op: 'tap',
      app: 'com.apple.Preferences',
      label: '键盘',
      timeout: 3,
    });
    await sleep(1500);
    const switches = await host.op({
      op: 'scan',
      app: 'com.apple.Preferences',
      types: [40],
      max: 20,
    });
    const on = (label) => (switches.els ?? []).some((item) => item.l === label && item.v === '1');
    t.check(
      names.keyboard,
      keyboardOn.ok && on('Pressay') && on('允许完全访问'),
      `键盘 ${on('Pressay')}，完全访问 ${on('允许完全访问')}`,
    );
    await host.target.open();
    const run = await t.voice({ say: SAY_B });
    await host.target.select('all');
    const rewrite = await t.voice({ mode: 'command', say: '翻译成英文', wait: 45 });
    t.check(
      names.voice,
      run.changedMs !== null && rewrite.changedMs !== null && rewrite.after !== rewrite.before,
      `口述${run.changedMs !== null ? '写入' : '未写入'}，改写${rewrite.changedMs !== null ? '写入' : '未写入'}`,
    );
  },
};

export const CASES = [O1, R2, R3, R4, L3, H6, I1, I2];
