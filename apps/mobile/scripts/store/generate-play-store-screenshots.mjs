// Google Play Multilingual Screenshot: productionQa packaged on the host's Android emulator.
// The entire device is disconnected from the network, and demonstration data is written through the root; the scenario and copywriting follow the same approach as the App Store. The final product is output at 1440×2560 resolution, without alpha rendering.
// Generate three multilingual promotional images and the 512 store icon.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { androidEnv } from '../android-toolchain.mjs';
import { androidQaApk as apk } from '../mobile-artifacts.mjs';
import {
  appRoot,
  artifacts,
  copy,
  createComposer,
  keptText,
  seedFiles,
  staleSeedFiles,
  writeFeatureGraphic,
  writeStoreIcon,
} from './store-screenshots.mjs';

const outputRoot =
  process.env.PLAY_STORE_SCREENSHOT_ROOT ?? path.join(artifacts, 'play-store/screenshots');
const rawRoot =
  process.env.PRESSAY_PLAY_SCREENSHOT_RAW_ROOT ?? path.join(artifacts, 'play-store/screenshot-raw');
const packageName = 'com.deepflywheel.pressay.qa';
const keyboard = `${packageName}/com.deepflywheel.pressay.PressayKeyboardService`;
const messages = 'com.google.android.apps.messaging';
const filesRoot = `/data/data/${packageName}/files`;

// The only source of machine specifications: Rootable Google APIs images (with Google information and simulated SIM) and Pixel 7 screens.
// The "Information" input box can display up to four lines. When the system is set to "Display Size" at a lower level (360), the rewritten and translated text can be fully displayed within the box, with the selected area completely visible.
const SYSTEM_IMAGE = 'system-images/android-36/google_apis/arm64-v8a';
const SCREEN = { width: 1080, height: 2400, density: 360 };
// The Play Store catalog corresponds to the system language as specified by the App Store language setting; the system language determines the host app's copywriting and time format.
const LOCALES = {
  'en-US': { play: 'en-US', system: 'en-US', number: '+12025550143' },
  'zh-Hans': { play: 'zh-CN', system: 'zh-Hans-CN', number: '+12025550144' },
  'zh-Hant': { play: 'zh-TW', system: 'zh-Hant-TW', number: '+12025550145' },
};
// Pressay Keyboard Light Background (src/keyboard/theme.ts androidBackground): The slogan is recognizable from the top edge of the keyboard.
const KEYBOARD_BACKGROUND = [0xf1, 0xf1, 0xf1];

// The layout scales up proportionally with the canvas like the iOS version: the mobile screen is 840 wide, with a border and projection around it; the original text cards are wider than the mobile screen, placed in the blank area of the interface.
const composer = createComposer({
  canvas: { width: 1440, height: 2560 },
  raw: { width: SCREEN.width, height: SCREEN.height, unit: 1, probeX: 24 },
  title: { center: 340, maxWidth: 1300, size: 148, minSize: 112, spacing: 16, slogan: 160 },
  phone: { width: 840, top: 640, radius: 72 },
  card: { margin: 110, padding: [52, 60], radius: 48, text: 66, spacing: 36 },
  wave: { bars: [8, 15, 23, 30, 21, 14, 7], width: 8.4, gap: 6.2, scale: 2.9 },
  slogan: { icon: 270, iconTop: 400, gap: 100, keyboardWidth: 1320, radius: 72 },
  scale: 1.12,
});

const { androidSdk, env } = androidEnv();
const adbPath = path.join(androidSdk, 'platform-tools/adb');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let serial = null;

function run(
  command,
  args,
  { capture = false, allowFailure = false, timeout = 120_000, input } = {},
) {
  // The entire screen in PNG format often exceeds the default 1 MB output limit of spawnSync, and any output exceeding this limit will be truncated, resulting in a failure.
  const result = spawnSync(command, args, {
    env,
    timeout,
    input,
    maxBuffer: 64 * 1024 * 1024,
    encoding: capture ? 'buffer' : 'utf8',
    stdio: [input ? 'pipe' : 'ignore', capture ? 'pipe' : 'ignore', 'pipe'],
  });
  if (!allowFailure && result.status !== 0) {
    throw new Error(
      `${path.basename(command)} ${args.join(' ').slice(0, 200)} 执行失败：${String(
        result.stderr ?? '',
      )
        .trim()
        .slice(-400)}`,
    );
  }
  return capture ? result.stdout : null;
}
const adb = (args, options) => run(adbPath, ['-s', serial, ...args], options);
const shell = (command, options) =>
  adb(['shell', command], { capture: true, ...options })
    .toString('utf8')
    .trim();
const quote = (text) => `'${text.replaceAll("'", `'\\''`)}'`;

/** If it fails, save the on-site screenshots and interface trees in the local artifacts directory, and the simulator will be deleted later. */
const failure = path.join(artifacts, 'play-store/screenshot-failure');
function failWith(reason) {
  let message = reason;
  mkdirSync(path.dirname(failure), { recursive: true });
  try {
    writeFileSync(`${failure}.png`, adb(['exec-out', 'screencap', '-p'], { capture: true }));
    writeFileSync(
      `${failure}.xml`,
      `${dump()}\n<!-- ${shell(`ls -R ${filesRoot}/pressay`, { allowFailure: true })} -->\n`,
    );
  } catch (error) {
    // Even if the original error cannot be retrieved on-site, it must be reported.
    message += `；现场没取到：${error.message}`;
  }
  throw new Error(`${message}（现场见 ${failure}.png 与 .xml）`);
}

/** Interface tree: uiautomator fails during the transition between interfaces. Treat it as an empty tree and have the caller retry. */
function dump() {
  shell('uiautomator dump /sdcard/window.xml >/dev/null 2>&1', { allowFailure: true });
  return shell('cat /sdcard/window.xml', { allowFailure: true });
}
function nodes() {
  return [...dump().matchAll(/<node [^>]*>/gu)].map(([tag]) => {
    const attribute = (name) => new RegExp(`${name}="([^"]*)"`, 'u').exec(tag)?.[1] ?? '';
    const [left, top, right, bottom] = attribute('bounds').match(/\d+/gu)?.map(Number) ?? [
      0, 0, 0, 0,
    ];
    const text = attribute('text')
      .replaceAll('&#10;', '\n')
      .replaceAll('&amp;', '&')
      .replaceAll('&lt;', '<')
      .replaceAll('&gt;', '>')
      .replaceAll('&quot;', '"');
    return {
      id: attribute('resource-id'),
      text,
      hint: attribute('hint'),
      desc: attribute('content-desc'),
      clickable: attribute('clickable') === 'true',
      left,
      top,
      right,
      bottom,
    };
  });
}
async function find(predicate, what, tries = 30) {
  for (let attempt = 0; attempt < tries; attempt += 1) {
    const visible = nodes();
    const hit = visible.find(predicate);
    if (hit) return hit;
    // When the simulator for software rendering is under high load, the host app occasionally displays an "unresponsive" message. Click "Wait" to continue, and do not consider it a failure.
    const wait = visible.find((node) => node.id === 'android:id/aerr_wait');
    if (wait) tap(wait);
    await sleep(800);
  }
  return failWith(`模拟器界面上找不到${what}`);
}
const tap = (node) =>
  shell(
    `input tap ${Math.round((node.left + node.right) / 2)} ${Math.round((node.top + node.bottom) / 2)}`,
  );

function freePort() {
  const used = new Set(
    run(adbPath, ['devices'], { capture: true })
      .toString('utf8')
      .match(/emulator-(\d+)/gu)
      ?.map((name) => Number(name.slice(9))) ?? [],
  );
  for (let port = 5600; port < 5680; port += 2)
    if (!used.has(port) && !used.has(port + 1)) return port;
  throw new Error('找不到空闲的模拟器端口');
}

/** Create a new temporary AVD for each round, perform a cold start and clear the data, then delete the entire device; do not touch any existing AVDs on the local machine. */
function createAvd(home) {
  const avd = path.join(home, 'play.avd');
  mkdirSync(avd, { recursive: true });
  writeFileSync(
    path.join(home, 'play.ini'),
    `avd.ini.encoding=UTF-8\npath=${avd}\ntarget=android-36\n`,
  );
  writeFileSync(
    path.join(avd, 'config.ini'),
    Object.entries({
      'avd.ini.encoding': 'UTF-8',
      AvdId: 'play',
      'avd.ini.displayname': 'Pressay Play Screenshots',
      'abi.type': 'arm64-v8a',
      'hw.cpu.arch': 'arm64',
      'hw.cpu.ncore': 4,
      'image.sysdir.1': `${SYSTEM_IMAGE}/`,
      'tag.id': 'google_apis',
      'tag.display': 'Google APIs',
      target: 'android-36',
      'hw.device.name': 'pixel_7',
      'hw.device.manufacturer': 'Google',
      'hw.lcd.width': SCREEN.width,
      'hw.lcd.height': SCREEN.height,
      'hw.lcd.density': SCREEN.density,
      // When there is a hardware keyboard, the soft keyboard does not pop up, and the Pressay keyboard will not appear on the screen.
      'hw.keyboard': 'no',
      'hw.mainKeys': 'no',
      'hw.gpu.enabled': 'yes',
      'hw.gpu.mode': 'swiftshader_indirect',
      'hw.ramSize': 4096,
      'disk.dataPartition.size': '6G',
      'hw.sdCard': 'no',
      'hw.audioInput': 'no',
      'hw.audioOutput': 'no',
      'PlayStore.enabled': 'false',
      showDeviceFrame: 'no',
    })
      .map(([key, value]) => `${key}=${value}`)
      .join('\n') + '\n',
  );
}

/**
 * Store materials must maintain a real UI, but the network connection must be completely disconnected: Once the token of the demo account is disconnected from the network, a 401 error will be generated and cleared, and the screenshots will be quietly returned to the login page.
 * Even if only a single app is blocked, it won't work (actual testing shows tokens still reach production); disabling mobile data will also be restored by the system after the framework restarts or the SIM card is re-enabled.
 * (Meanwhile, the status bar shows 5G and token has reached production again.) Therefore, when the simulator starts, DNS points to an unreachable address, and no domain names can be resolved.
 * Please turn off Wi-Fi and mobile data before launching Pressay again, and ensure there is no default network selected.
 */
const BLACKHOLE_DNS = '192.0.2.1';
async function ensureOffline() {
  for (let attempt = 0; ; attempt += 1) {
    // The network disconnection takes several seconds when the load is high, and it is resent every 10 seconds.
    if (attempt % 10 === 0)
      shell('svc wifi disable; svc data disable; settings put global mobile_data 0');
    if (shell('dumpsys connectivity').includes('Active default network: none')) return;
    if (attempt === 60) failWith('模拟器断不了网');
    await sleep(1_000);
  }
}

/** Framework ready: Information can parse SMS intent, Pressay keyboard is registered. */
async function waitForFramework() {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const ready = shell(
      `cmd package resolve-activity -a android.intent.action.SENDTO -d smsto:1 2>/dev/null | grep -q ${messages} && ime list -a -s 2>/dev/null | grep -q ${packageName} && echo ready`,
      { allowFailure: true },
    );
    if (ready === 'ready') return;
    await sleep(2_000);
  }
  failWith('模拟器框架没有就绪');
}

/**
 * The system language can only be effective after the root modifies the attributes and restarts the framework. Restarting will synchronize the clock to the host, clear the status bar demonstration mode, and the keyboard selection.
 * So, reset the clock every time (the session timestamp falls before 9:41 in the status bar), re-enter the demonstration mode, and reselect the Pressay keyboard.
 */
async function switchSystemLocale(locale) {
  shell(
    `setprop persist.sys.locale ${locale}; settings put system system_locales ${locale}; setprop ctl.restart zygote`,
  );
  await sleep(8_000);
  await waitForFramework();
  await ensureOffline();
  shell('settings put global auto_time 0; date $(date +%m%d)0940$(date +%Y).00 >/dev/null');
  shell('settings put global sysui_demo_allowed 1');
  selectKeyboard();
}

/** Status Bar Demonstration Mode: SystemUI will discard earlier commands when restarted, so it needs to be re-sent before each screenshot. */
function demoStatusBar() {
  shell(
    [
      'enter',
      'clock -e hhmm 0941',
      'battery -e level 100 -e plugged false',
      'network -e wifi show -e level 4 -e fully true',
      'network -e mobile show -e datatype none -e level 4 -e fully true',
      'notifications -e visible false',
    ]
      .map((extras) => `am broadcast -a com.android.systemui.demo -e command ${extras} >/dev/null`)
      .join('; '),
  );
}

/** Ending the Pressay process will return the system to the default keyboard, and you need to reselect it after each termination. */
function selectKeyboard() {
  shell(`ime enable ${keyboard} >/dev/null; ime set ${keyboard} >/dev/null`);
}

/** The demonstration account, history, and interface language are written to the private directory according to the App file schema. The ownership and SELinux labels are restored to the App's own values. */
function seed(locale, scratch, options) {
  shell(`am force-stop ${packageName}`);
  const existing = shell(`cat ${filesRoot}/pressay/device.json 2>/dev/null`, {
    allowFailure: true,
  });
  const local = path.join(scratch, 'pressay');
  rmSync(local, { recursive: true, force: true });
  for (const [relative, content] of Object.entries(
    seedFiles(locale, existing ? JSON.parse(existing) : undefined, options),
  )) {
    mkdirSync(path.dirname(path.join(local, relative)), { recursive: true });
    writeFileSync(path.join(local, relative), content);
  }
  shell(`mkdir -p ${filesRoot}/pressay`);
  shell(
    `rm -f ${staleSeedFiles()
      .map((relative) => `${filesRoot}/pressay/${relative}`)
      .join(' ')}`,
  );
  adb(['push', `${local}/.`, `${filesRoot}/pressay/`]);
  shell(
    `chown -R $(stat -c %u:%g ${filesRoot}) ${filesRoot}/pressay && restorecon -R ${filesRoot}/pressay >/dev/null 2>&1`,
  );
  selectKeyboard();
}

/** Fictional contacts are only created in the simulator: the information conversation title displays the name and the first letter of the avatar, with no number shown in the interface. */
function addContact(name, number) {
  shell(
    'content insert --uri content://com.android.contacts/raw_contacts --bind account_type:n: --bind account_name:n:',
  );
  const id = /_id=(\d+)/u.exec(
    shell(
      'content query --uri content://com.android.contacts/raw_contacts --projection _id --sort "_id DESC"',
    ),
  )?.[1];
  if (!id) failWith('虚构联系人没有建成');
  shell(
    `content insert --uri content://com.android.contacts/data --bind raw_contact_id:i:${id} --bind mimetype:s:vnd.android.cursor.item/name --bind data1:s:${quote(name)}`,
  );
  shell(
    `content insert --uri content://com.android.contacts/data --bind raw_contact_id:i:${id} --bind mimetype:s:vnd.android.cursor.item/phone_v2 --bind data1:s:${number} --bind data2:i:2`,
  );
}

async function screencap(destination) {
  demoStatusBar();
  await sleep(800);
  const png = adb(['exec-out', 'screencap', '-p'], { capture: true });
  writeFileSync(destination, png);
  return png;
}

/**
 * In the center of the Pressay keyboard are dark-colored microphone buttons, while the lower half of the system keyboard features light-colored keycaps: the vertical bar on the left side of the buttons (avoiding the white microphone icon)
 * There should be more than 20 consecutive lines of dark color; the position changes with the display density, so it scans the entire area without fixing a single point.
 */
async function showsPressayKeyboard(png) {
  const top = Math.round(SCREEN.height * 0.55);
  const { data, info } = await sharp(png)
    .extract({ left: 400, top, width: 30, height: SCREEN.height - top })
    .raw()
    .toBuffer({ resolveWithObject: true });
  let run = 0;
  for (let y = 0; y < info.height && run < 20; y += 1) {
    let sum = 0;
    for (let x = 0; x < info.width; x += 1)
      for (let channel = 0; channel < 3; channel += 1)
        sum += data[(y * info.width + x) * info.channels + channel];
    run = sum / (info.width * 3) < 80 ? run + 1 : 0;
  }
  return run >= 20 && shell('dumpsys input_method').includes(`mCurId=${keyboard}`);
}

/** Top of keyboard (image pixel): From the lower edge of the input area, down to the left, the first three consecutive lines are the keyboard background color. */
async function keyboardTop(png, below) {
  const { data, info } = await sharp(png)
    .extract({ left: 24, top: 0, width: 1, height: SCREEN.height })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const matches = (y) =>
    KEYBOARD_BACKGROUND.every(
      (value, channel) => Math.abs(data[y * info.channels + channel] - value) <= 2,
    );
  for (let y = below; y < SCREEN.height - 3; y += 1)
    if (matches(y) && matches(y + 1) && matches(y + 2)) return y;
  return failWith('截图里找不到 Pressay 键盘顶边');
}

const isCompose = (node) => node.id === `${messages}:id/compose_message_text`;

/**
 * "The Information" starts by displaying a login welcome page; it does not synchronize new lines from the system SMS library into the session until this step is completed (observed during testing; bubbles are never displayed).
 * So, first start the launcher once and choose to use it without logging in, then wait until the session list is displayed.
 */
async function finishMessagesWelcome() {
  shell(`pm grant ${messages} android.permission.POST_NOTIFICATIONS`, { allowFailure: true });
  // In this image, the exit code of monkey is always non-zero. The component is resolved based on the launcher entry, and then it is re-launched.
  const launcher = shell(
    `cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER ${messages} | tail -n 1`,
  );
  if (!launcher.startsWith(`${messages}/`)) failWith(`找不到「信息」的启动入口：${launcher}`);
  shell(`am start -n ${launcher} >/dev/null`);
  for (let attempt = 0; ; attempt += 1) {
    const visible = nodes();
    if (
      visible.some(
        (node) => node.id === `${messages}:id/start_chat_fab` || /^Start chat$/iu.test(node.text),
      )
    )
      break;
    const skip = visible.find(
      (node) => node.clickable && /without (an )?account|without signing in/iu.test(node.text),
    );
    if (skip) tap(skip);
    if (attempt === 30) failWith('「信息」首启没有进入会话列表');
    await sleep(1_500);
  }
  shell(`am force-stop ${messages}`);
}

/** Click on the "Information" input box until the Pressay keyboard actually pops up; then use the shortcut keys and take the screenshot on the focused input box. */
async function focusCompose() {
  for (let attempt = 0; ; attempt += 1) {
    tap(await find(isCompose, '输入框'));
    await sleep(2_500);
    if (await showsPressayKeyboard(adb(['exec-out', 'screencap', '-p'], { capture: true }))) return;
    if (attempt === 3) failWith('输入框没有弹出 Pressay 键盘');
    selectKeyboard();
    shell('input keyevent KEYCODE_BACK');
    await sleep(1_500);
  }
}

/**
 * Open a conversation with a fictional contact in "Information": The draft is pre-filled with the SMS intent (the draft will be replaced in the same conversation). Click the input box to summon the Pressay keyboard.
 * Move the cursor to the end; use the keyboard shortcut to select all when selecting, leaving only the selected area highlighted without popping up the editing menu; move the cursor to the start.
 * Long drafts exceeding four lines are displayed from the first sentence. Return the blank area where the card can be placed.
 */
/**
 * When the keyboard for translating a text is ready to select the target language for translation: Hold the capsule button pressed, then slide up to the target language section and click on the desired language.
 * Slide back to the cancel area and release—release outside the language block to cancel, no run. The coordinates are converted from the top edge of the keyboard to the geometry defined in src/keyboard/geometry.ts.
 */
async function captureTranslateChoice(shot, keyboard, destination) {
  const scale = SCREEN.density / 160;
  const count = shot.languages.length;
  const width = (SCREEN.width / scale - 24 - 8 * (count - 1)) / count;
  const sink = count > 1 ? (Math.abs(shot.target - (count - 1) / 2) / ((count - 1) / 2)) * 10 : 0;
  const pill = {
    left: (12 + shot.target * (width + 8)) * scale,
    top: keyboard + (60 + sink) * scale,
    width: width * scale,
    height: 56 * scale,
  };
  const point = (x, y) => `${Math.round(x)} ${Math.round(y)}`;
  // The capsule center is located 152 units below the top of the keyboard (centered slightly above the height below the top bar). The cancel button is located below the language block.
  const capsule = point(SCREEN.width / 2, keyboard + 152 * scale);
  const target = point(pill.left + pill.width / 2, pill.top + pill.height / 2);
  shell(`input motionevent DOWN ${capsule}`);
  try {
    await sleep(2_000);
    shell(`input motionevent MOVE ${point(SCREEN.width / 2, keyboard + 120 * scale)}`);
    shell(`input motionevent MOVE ${target}`);
    await sleep(1_000);
    const png = await screencap(destination);
    const { data, info } = await sharp(png)
      .extract({
        left: Math.round(pill.left + 10 * scale),
        top: Math.round(pill.top + pill.height / 2 - 12),
        width: 24,
        height: 24,
      })
      .raw()
      .toBuffer({ resolveWithObject: true });
    let sum = 0;
    for (let index = 0; index < info.width * info.height; index += 1)
      for (let channel = 0; channel < 3; channel += 1) sum += data[index * info.channels + channel];
    if (sum / (info.width * info.height * 3) > 80)
      failWith('截图里目标语言块没有选中（键盘没有进入翻译目标选择）');
  } finally {
    shell(`input motionevent MOVE ${point(SCREEN.width / 2, keyboard + 220 * scale)}`, {
      allowFailure: true,
    });
    shell(`input motionevent UP ${point(SCREEN.width / 2, keyboard + 220 * scale)}`, {
      allowFailure: true,
    });
  }
  await sleep(1_000);
}

async function captureMessages(
  number,
  text,
  destination,
  { choose = null, fromStart = false } = {},
) {
  shell(`am force-stop ${messages}`);
  shell(
    `am start -a android.intent.action.SENDTO -d smsto:${number} --es sms_body ${quote(text)} >/dev/null`,
  );
  const field = await find((node) => isCompose(node) && node.text === text, '预填了成稿的输入框');
  await focusCompose();
  shell(
    `input keycombination KEYCODE_CTRL_LEFT ${fromStart ? 'KEYCODE_MOVE_HOME' : 'KEYCODE_MOVE_END'}`,
  );
  await sleep(1_500);
  const visible = nodes();
  const filled = visible.find((node) => node.id === `${messages}:id/compose_message_text`) ?? field;
  const band = conversationBand(visible, filled.top);
  const png = await screencap(destination);
  if (!(await showsPressayKeyboard(png))) failWith('截图里不是 Pressay 键盘');
  const keyboard = await keyboardTop(png, filled.bottom + 3);
  if (choose) await captureTranslateChoice(choose, keyboard, destination);
  return { ...band, below: filled.bottom + 3, keyboard };
}

/** The card should be placed under the conversation title, between the first piece of content below the title (timestamp, message notification, or bubble). */
function conversationBand(visible, fieldTop) {
  const header = visible
    .filter((node) => node.text && node.top < 400 && node.bottom > 100)
    .reduce((lowest, node) => Math.max(lowest, node.bottom), 0);
  if (!header) failWith('「信息」会话标题没有出现');
  const below = visible
    .filter((node) => node.text && node.top > header + 24 && node.top < fieldTop)
    .map((node) => node.top);
  return { top: header + 48, bottom: Math.min(fieldTop, ...below) - 48 };
}

/**
 * The completed "Automatic Typesetting" is written in a dictation mode, with blank lines before and after the list for a total of five lines.
 * The "Information" input box displays up to four lines, and the title is pushed to the top, so this is presented as a bubble that has already been sent.
 * The line "Information" in the system SMS library is not synchronized into the conversation (observed that the bubble never appears), so it is sent by "Information" itself:
 * The simulator's SMS messages only reach the simulated modem, without going through any real network; the bubbles indicate that they are invalidated if not sent.
 */
async function captureSentMessage(number, text, destination) {
  shell(`am force-stop ${messages}`);
  shell(
    `am start -a android.intent.action.SENDTO -d smsto:${number} --es sms_body ${quote(text)} >/dev/null`,
  );
  await find((node) => isCompose(node) && node.text === text, '预填了成稿的输入框');
  tap(
    await find(
      (node) => node.clickable && (/send/iu.test(node.desc) || /:Send$/u.test(node.id)),
      '发送按钮',
    ),
  );
  await find((node) => node.text === text && !isCompose(node), '已发出的成稿气泡');
  await focusCompose();
  await sleep(2_000);
  const visible = nodes();
  if (
    visible.some((node) =>
      /not sent|failed|未发送|發送失敗|无法发送/iu.test(`${node.text} ${node.desc}`),
    )
  )
    failWith('成稿气泡标成了未发出');
  const sent = visible.find((node) => node.text === text && !isCompose(node));
  if (!sent) failWith('键盘弹出后看不到成稿气泡');
  // The card is only placed in the space between the conversation title and the timestamp, without covering the timestamp, message notifications, or bubbles.
  const band = conversationBand(visible, sent.top);
  const png = await screencap(destination);
  if (!(await showsPressayKeyboard(png))) failWith('截图里不是 Pressay 键盘');
  return band;
}

/**
 * Privacy consent page for data transmission: Three privacy commitments are displayed on the real package interface, with the banner card placed in the blank space between the commitments and the consent checkbox.
 * The demo account this time does not include a consent record, and when entering the App, the screen stops on this page.
 */
async function captureConsent(destination) {
  await ensureOffline();
  shell(`am start -W -n ${packageName}/com.deepflywheel.pressay.MainActivity >/dev/null`);
  // Bottom of the page pinned with a checkbox to agree with the main button: Check the box with a line of authorization description below the main button.
  const consent = await find(
    (node) => node.top > SCREEN.height / 2 && /Soniox/u.test(`${node.text} ${node.desc}`),
    '同意页的同意勾选',
  );
  await sleep(2_500);
  const visible = nodes();
  const top = Math.min(
    ...visible
      .filter((node) => node.top > SCREEN.height / 2 && /Soniox/u.test(`${node.text} ${node.desc}`))
      .map((node) => node.top),
  );
  const promises = visible.filter((node) => node.text && node.bottom < top);
  if (promises.length < 6) failWith('同意页上三条隐私承诺没有全部出现');
  await screencap(destination);
  shell(`am force-stop ${packageName}`);
  return {
    top: Math.max(...promises.map((node) => node.bottom)) + 48,
    bottom: Math.min(top, consent.top) - 48,
  };
}

async function captureHistory(locale, destination) {
  await ensureOffline();
  shell(`am start -W -n ${packageName}/com.deepflywheel.pressay.MainActivity >/dev/null`);
  // The four labels in the bottom bar are located at the very bottom of the screen; the login page and guidance page do not have a bottom bar.
  let tabs = [];
  for (let attempt = 0; attempt < 30 && tabs.length < 4; attempt += 1) {
    tabs = nodes()
      .filter(
        (node) => node.clickable && node.top > SCREEN.height - 320 && node.bottom < SCREEN.height,
      )
      .sort((left, right) => left.left - right.left);
    if (tabs.length < 4) await sleep(800);
  }
  if (tabs.length < 4) failWith('Pressay 没有进入首页（仍停在登录或引导页）');
  tap(tabs[1]);
  await find((node) => node.text.includes(locale.history[0].text.slice(0, 12)), '演示历史');
  await sleep(1_500);
  await screencap(destination);
  // The demonstration session will only be cleared when a 401 response is generated; if it continues after the session ends, it proves that no requests were made during this round.
  if (
    shell(`test -f ${filesRoot}/pressay/auth.json && echo kept`, { allowFailure: true }) !== 'kept'
  ) {
    failWith('演示会话被清掉了：有请求出了网，截图作废');
  }
  shell(`am force-stop ${packageName}`);
  selectKeyboard();
}

/** Screenshots of the interface and blank areas where cards can be placed are saved. During redesign, use PRESSAY_SCREENSHOT_COMPOSE_ONLY=1 to only rearrange the layout, without taking new screenshots. */
async function capture(store, locale, scratch) {
  const { system, number } = LOCALES[store];
  const shots = Object.fromEntries(locale.shots.map((shot) => [shot.scene, shot]));
  const directory = path.join(rawRoot, store);
  mkdirSync(directory, { recursive: true });
  const file = (name) => path.join(directory, `${name}.png`);
  await switchSystemLocale(system);
  addContact(locale.contact.name, number);
  const bands = {};
  seed(locale, scratch, { consent: false });
  bands.privacy = await captureConsent(file('privacy'));
  seed(locale, scratch);
  // Historical pages do not appear in the final product: Confirm that the demo account can access the homepage, and assert that the demo session is still active after the capture (without requesting network access).
  await captureHistory(locale, path.join(scratch, 'history-check.png'));
  bands.speed = await captureMessages(number, locale.messageDraft, file('speed'), {
    fromStart: true,
  });
  bands.filler = await captureMessages(number, keptText(shots.filler), file('filler'));
  bands.write = await captureMessages(number, shots.write.draft, file('write'));
  bands.translate = await captureMessages(number, shots.translate.draft, file('translate'), {
    choose: shots.translate,
  });
  bands.anyApp = await captureMessages(number, shots.anyApp.draft, file('anyApp'));
  // Bubbles will remain in the session, placed after the draft scenario of the same session.
  bands.format = await captureSentMessage(number, shots.format.draft, file('format'));
  writeFileSync(path.join(directory, 'bands.json'), JSON.stringify(bands, null, 1));
}

async function captureAll() {
  if (!existsSync(path.join(androidSdk, SYSTEM_IMAGE, 'system.img'))) {
    throw new Error(
      `缺少模拟器镜像 ${SYSTEM_IMAGE}；用 sdkmanager "${SYSTEM_IMAGE.replaceAll('/', ';')}" 安装`,
    );
  }
  if (process.env.PRESSAY_SCREENSHOT_SKIP_BUILD !== '1') {
    const build = spawnSync(
      process.execPath,
      [path.join(appRoot, 'scripts/build-android-production-qa.mjs')],
      { cwd: appRoot, stdio: 'inherit' },
    );
    if (build.status !== 0) throw new Error('productionQa 构建失败');
  }
  if (!existsSync(apk)) throw new Error(`找不到 productionQa APK：${apk}`);
  rmSync(rawRoot, { recursive: true, force: true });
  for (const extension of ['png', 'xml']) rmSync(`${failure}.${extension}`, { force: true });
  const scratch = mkdtempSync(path.join(tmpdir(), 'pressay-play-screenshots-'));
  const avdHome = path.join(scratch, 'avd');
  createAvd(avdHome);
  const port = freePort();
  serial = `emulator-${port}`;
  const emulator = spawnSync(
    '/bin/sh',
    [
      '-c',
      `"${path.join(androidSdk, 'emulator/emulator')}" -avd play -port ${port} -dns-server ${BLACKHOLE_DNS} -no-window -no-audio -no-boot-anim -no-snapshot -wipe-data >"${path.join(scratch, 'emulator.log')}" 2>&1 & echo $!`,
    ],
    {
      env: { ...env, ANDROID_AVD_HOME: avdHome },
      encoding: 'utf8',
    },
  );
  const emulatorPid = Number(emulator.stdout.trim());
  const stop = () => {
    run(adbPath, ['-s', serial, 'emu', 'kill'], { allowFailure: true, timeout: 20_000 });
    try {
      process.kill(emulatorPid, 'SIGKILL');
    } catch {
      // Exited.
    }
    rmSync(scratch, { recursive: true, force: true });
  };
  // When interrupted by a signal, the finally block will not be executed. Turn off the simulator for this round and exit, ensuring that no machine remains running.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(signal, () => {
      stop();
      process.exit(130);
    });
  }

  try {
    run(adbPath, ['-s', serial, 'wait-for-device'], { timeout: 300_000 });
    for (
      let attempt = 0;
      shell('getprop sys.boot_completed', { allowFailure: true }) !== '1';
      attempt += 1
    ) {
      if (attempt === 150) failWith('模拟器没有启动完成');
      await sleep(2_000);
    }
    // The just-started adbd occasionally refuses to connect for root (unable to connect for root: closed). Try a few times and then check again.
    for (let attempt = 0; shell('id -u', { allowFailure: true }) !== '0'; attempt += 1) {
      if (attempt === 5) failWith('模拟器拿不到 root，镜像必须是 Google APIs 而不是 Google Play');
      adb(['root'], { allowFailure: true });
      await sleep(3_000);
      run(adbPath, ['-s', serial, 'wait-for-device'], { timeout: 60_000 });
    }
    await ensureOffline();
    // During the screenshot capture, the system must not crash, and no dialog boxes with no response should cover the screen.
    shell('settings put global hide_error_dialogs 1');
    adb(['install', '-r', '-g', apk], { timeout: 300_000 });
    await finishMessagesWelcome();
    // First, create device.json. The demonstration data only changes the language and banner on top of it.
    shell(`am start -W -n ${packageName}/com.deepflywheel.pressay.MainActivity >/dev/null`);
    await sleep(5_000);
    selectKeyboard();
    for (const [store, locale] of Object.entries(copy)) await capture(store, locale, scratch);
  } finally {
    stop();
  }
}

async function compose(store, locale) {
  const directory = path.join(rawRoot, store);
  const bands = JSON.parse(readFileSync(path.join(directory, 'bands.json'), 'utf8'));
  const raw = Object.fromEntries(
    ['speed', 'filler', 'format', 'write', 'translate', 'anyApp', 'privacy'].map((name) => [
      name,
      { file: path.join(directory, `${name}.png`), band: bands[name] },
    ]),
  );
  const destination = path.join(outputRoot, LOCALES[store].play);
  mkdirSync(destination, { recursive: true });
  await composer.compose(store, locale, raw, destination);
  const slogan = locale.shots.find((shot) => shot.scene === 'slogan').title;
  await writeFeatureGraphic(store, slogan, path.join(destination, 'feature-graphic.png'));
}

if (process.env.PRESSAY_SCREENSHOT_COMPOSE_ONLY !== '1') await captureAll();
rmSync(outputRoot, { recursive: true, force: true });
for (const [store, locale] of Object.entries(copy)) await compose(store, locale);
await writeStoreIcon(path.join(outputRoot, 'icon-512.png'));
