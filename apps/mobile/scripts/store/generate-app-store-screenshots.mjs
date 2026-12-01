// App Store Multilingual Screenshot: Realistic Release Simulator + Simulator Internet Disconnection Fixture
// Eight selling point diagrams for each language, with screenshots of the actual interface. The title and original text cards are only displayed outside the interface. The final product is 1284×2778 pixels, without alpha blending.
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { LOCAL_FILE } from '@pressay/local-storage';
import sharp from 'sharp';
import { assertSimulatorRemoved, watchOwnedSimulator } from '../ios-simulator-recovery.mjs';
import { ensureLibrime } from '../ensure-librime.mjs';
import { selectIOSSimulatorTarget } from '../ios-xctest-control.mjs';
import {
  appRoot,
  artifacts,
  copy,
  createComposer,
  escape,
  fonts,
  keptText,
  pango,
  seedFiles,
  staleSeedFiles,
  svg,
} from './store-screenshots.mjs';

const derivedData =
  process.env.PRESSAY_SCREENSHOT_DERIVED_DATA ??
  path.join(artifacts, 'ios-store-screenshots-derived');
const builtApp = path.join(derivedData, 'Build/Products/Release-iphonesimulator/Pressay.app');
const outputRoot =
  process.env.APP_STORE_SCREENSHOT_ROOT ?? path.join(artifacts, 'app-store/screenshots');
const rawRoot =
  process.env.PRESSAY_SCREENSHOT_RAW_ROOT ?? path.join(artifacts, 'app-store/screenshot-raw');
const idb = process.env.PRESSAY_IDB ?? path.join(homedir(), '.local/bin/idb');
const bundleId = 'com.deepflywheel.pressay';
const keyboardId = `${bundleId}.keyboard`;

// The sole source of the 6.5 inch specification: device model, finished product dimensions, and the idb's point coordinate system (3x).
const DEVICE_TYPE = 'com.apple.CoreSimulator.SimDeviceType.iPhone-13-Pro-Max';
const WIDTH = 1284;
const HEIGHT = 2778;
const POINT = 3;
// Radius of rounded corners on this model screen (pixels): The rounded corners at the bottom of the keyboard are concentric with the screen, and the finished product is cut according to these rounded corners, leaving no host background color in the lower left or right.
const SCREEN_CORNER = 160;
// Fixed-point on the audio surface (point coordinates, the keyboard is always attached to the bottom edge of the screen on this model): at the top edge of the keyboard, center of the microphone capsule.
// Geometric design for the src/keyboard/geometry.ts file: left and right indent 12, spacing 8, top 60, height 56.
const KEYBOARD_TOP = 569;
const CAPSULE = [214, 721];
const SCREEN_WIDTH = WIDTH / POINT;
function translatePill(index, count) {
  const width = (SCREEN_WIDTH - 24 - 8 * (count - 1)) / count;
  const sink = count > 1 ? (Math.abs(index - (count - 1) / 2) / ((count - 1) / 2)) * 10 : 0;
  return { left: 12 + index * (width + 8), top: KEYBOARD_TOP + 60 + sink, width, height: 56 };
}
// Layout: The title should be centered in at most two lines; the mobile screen should be scaled to 960 width and surrounded by a border with a projection; the original text card should be wider than the mobile screen and placed in the blank area of the interface.
const composer = createComposer({
  canvas: { width: WIDTH, height: HEIGHT },
  raw: { width: WIDTH, height: HEIGHT, unit: POINT, probeX: 24 * POINT },
  title: { center: 330, maxWidth: 1160, size: 136, minSize: 104, spacing: 14, slogan: 148 },
  phone: { width: 960, top: 620, radius: Math.round((SCREEN_CORNER * 960) / WIDTH) + 14 },
  card: { margin: 48, padding: [46, 54], radius: 44, text: 60, spacing: 32 },
  wave: { bars: [8, 15, 23, 30, 21, 14, 7], width: 7.5, gap: 5.5, scale: 2.6 },
  slogan: {
    icon: 240,
    iconTop: 360,
    gap: 90,
    keyboardWidth: 1180,
    radius: Math.round((SCREEN_CORNER * 1180) / WIDTH),
  },
});

function run(command, args, { capture = false, allowFailure = false, timeout } = {}) {
  const result = spawnSync(command, args, {
    cwd: appRoot,
    timeout,
    encoding: 'utf8',
    stdio: ['ignore', capture ? 'pipe' : 'ignore', 'pipe'],
  });
  if (!allowFailure && result.status !== 0) {
    throw new Error(
      `${command} ${args.join(' ')} 执行失败：${(result.stderr ?? '').trim().slice(-400)}`,
    );
  }
  return capture ? result.stdout.trim() : '';
}
const simctl = (args, options) => run('xcrun', ['simctl', ...args], options);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Support for the latest runtime for 6.5-inch screenshot models; runtime for only a single new model is not in the candidate list. */
function screenshotRuntime() {
  if (process.env.PRESSAY_SCREENSHOT_RUNTIME) return process.env.PRESSAY_SCREENSHOT_RUNTIME;
  const runtimes = JSON.parse(simctl(['list', 'runtimes', '--json'], { capture: true })).runtimes;
  return selectIOSSimulatorTarget(runtimes, { deviceTypeIdentifier: DEVICE_TYPE }).runtime
    .identifier;
}

/** If the build artifact is not signed (CODE_SIGNING_ALLOWED=NO), there is no App Group, and the host app cannot access `pressay/`. Re-sign locally to add the same group. */
function signedCopy(workdir) {
  const app = path.join(workdir, 'Pressay.app');
  cpSync(builtApp, app, { recursive: true, verbatimSymlinks: true });
  const group = run('plutil', ['-extract', 'DFAppGroup', 'raw', path.join(app, 'Info.plist')], {
    capture: true,
  });
  const entitlements = path.join(workdir, 'app-group.entitlements');
  // Do not write application-identifier: The Simulator verifies it as an ad-hoc identity. Writing it would cause launchd to refuse to launch the process.
  writeFileSync(
    entitlements,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.security.application-groups</key><array><string>${group}</string></array>
</dict></plist>
`,
  );
  run('codesign', [
    '--force',
    '--sign',
    '-',
    '--entitlements',
    entitlements,
    path.join(app, 'PlugIns/PressayKeyboard.appex'),
  ]);
  run('codesign', ['--force', '--sign', '-', '--entitlements', entitlements, app]);
  run('codesign', ['--verify', '--deep', '--strict', app]);
  return { app, group };
}

/**
 * There may be other sessions running on the same machine. Using idb: Only removing the companion of this device in this round—first deleting the record of this device in the idb client, then ending the process associated with `--udid`.
 * The next idb command will automatically initiate a new session. The global `idb kill` will also disconnect all other connections.
 */
function dropCompanion(udid) {
  run(idb, ['disconnect', udid], { allowFailure: true });
  run('pkill', ['-f', `idb_companion --udid ${udid}`], { allowFailure: true });
}

/** End: Remove the current device and terminate its companion, leaving no orphan processes. */
function removeDevice(udid) {
  simctl(['shutdown', udid], { allowFailure: true });
  simctl(['delete', udid], { allowFailure: true });
  dropCompanion(udid);
}

async function reboot(udid) {
  simctl(['shutdown', udid], { allowFailure: true });
  simctl(['boot', udid]);
  simctl(['bootstatus', udid, '-b'], { timeout: 300_000 });
  // After restarting, the old idb companion connection is invalidated, and touch events are silently discarded; only the one for this device is replaced.
  dropCompanion(udid);
  await sleep(3_000);
}

/** During the pause between app switches, the accessibility tree cannot be brought to the foreground. It is treated as an empty tree, and the caller should retry. */
function elements(udid) {
  const output = run(idb, ['ui', 'describe-all', '--udid', udid], {
    capture: true,
    allowFailure: true,
  });
  try {
    return JSON.parse(output);
  } catch {
    return [];
  }
}

async function lookFor(udid, predicate, tries) {
  for (let attempt = 0; attempt < tries; attempt += 1) {
    const hit = elements(udid).find(predicate);
    if (hit) return hit;
    await sleep(700);
  }
  return null;
}

/** If it fails, save the on-site screenshots and the accessibility tree in the local artifacts directory, and the simulator will be deleted later. */
const failure = path.join(artifacts, 'app-store/screenshot-failure');
function failWith(udid, message) {
  mkdirSync(path.dirname(failure), { recursive: true });
  simctl(['io', udid, 'screenshot', `${failure}.png`], { allowFailure: true });
  writeFileSync(`${failure}.json`, JSON.stringify(elements(udid), null, 1));
  throw new Error(`${message}（现场见 ${failure}.png 与 .json）`);
}

async function find(udid, predicate, what, tries = 30) {
  const hit = await lookFor(udid, predicate, tries);
  if (!hit) failWith(udid, `Simulator 界面上找不到${what}`);
  return hit;
}

function tap(udid, [x, y], duration) {
  run(idb, [
    'ui',
    'tap',
    '--udid',
    udid,
    `${Math.round(x)}`,
    `${Math.round(y)}`,
    ...(duration ? ['--duration', `${duration}`] : []),
  ]);
}
const center = (element) => [
  element.frame.x + element.frame.width / 2,
  element.frame.y + element.frame.height / 2,
];
const labelled = (label) => (element) => element.AXLabel === label;

/** Setting the homepage will insert a banner and scroll the page down after loading. You must confirm the next page after clicking, and if you click incorrectly, you will return to the previous page and start over. */
async function openRow(udid, row, landed, what) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await find(udid, row, what);
    await sleep(1_500);
    tap(udid, center(await find(udid, row, what)));
    if (await lookFor(udid, landed, 10)) return;
    const back = elements(udid).find(
      (element) => element.type === 'Button' && element.frame.y < 60 && element.frame.x < 60,
    );
    if (back) tap(udid, center(back));
    await sleep(1_500);
  }
  failWith(udid, `设置里进不了${what}`);
}

/** The "Allow Full Access" option for third-party keyboards can only be enabled in the settings; the system language is fixed to English, and labels can be found using English terminology. */
async function allowFullAccess(udid) {
  simctl(['launch', udid, 'com.apple.Preferences']);
  const keyboards = (element) => element.AXLabel?.startsWith('Keyboards,');
  const pressay = (element) => element.AXLabel === 'Pressay' && element.type === 'Button';
  await openRow(udid, labelled('General'), labelled('Keyboard'), '「通用」');
  await openRow(udid, labelled('Keyboard'), keyboards, '「键盘」');
  await openRow(udid, keyboards, pressay, '「键盘」列表');
  await openRow(udid, pressay, labelled('Allow Full Access'), 'Pressay 键盘');
  const toggle = await find(udid, labelled('Allow Full Access'), '「允许完全访问」');
  if (`${toggle.AXValue}` !== '1') {
    // The switch is at the end of the line; a regular click will be treated as a line click. You need to hold down the button for a short time to flip it and pop up a confirmation box.
    tap(udid, [toggle.frame.x + toggle.frame.width - 30, center(toggle)[1]], 0.15);
    tap(
      udid,
      center(
        await find(
          udid,
          (element) => element.AXLabel === 'Allow' && element.type === 'Button',
          '完全访问确认',
        ),
      ),
    );
    await find(
      udid,
      (element) => element.AXLabel === 'Allow Full Access' && `${element.AXValue}` === '1',
      '已开启的完全访问',
    );
  }
  simctl(['terminate', udid, 'com.apple.Preferences'], { allowFailure: true });
}

/** The App Group container is created by the system only when the host app is first used. If the cold start is slow, wait a few more rounds. */
async function groupDirectory(udid, group) {
  const device = Object.values(
    JSON.parse(simctl(['list', 'devices', '--json'], { capture: true })).devices,
  )
    .flat()
    .find((item) => item.udid === udid);
  const root = path.join(device.dataPath, 'Containers/Shared/AppGroup');
  for (let attempt = 0; attempt < 10; attempt += 1) {
    for (const name of existsSync(root) ? readdirSync(root) : []) {
      const metadata = path.join(root, name, '.com.apple.mobile_container_manager.metadata.plist');
      if (!existsSync(metadata)) continue;
      if (
        run('plutil', ['-extract', 'MCMMetadataIdentifier', 'raw', metadata], {
          capture: true,
          allowFailure: true,
        }) === group
      ) {
        return path.join(root, name, 'pressay');
      }
    }
    if (attempt === 3) {
      simctl(['launch', udid, bundleId]);
      await sleep(8_000);
      simctl(['terminate', udid, bundleId], { allowFailure: true });
    }
    await sleep(2_000);
  }
  throw new Error(`Simulator 里没有 ${group} 容器；确认重签带上了 App Group`);
}

/** The demonstration data is written into the App Group according to the real file schema. The interface language is only changed in device.json's localeOverride. */
function seed(store, locale, options) {
  const deviceFile = path.join(store, LOCAL_FILE.device);
  const device = existsSync(deviceFile) ? JSON.parse(readFileSync(deviceFile, 'utf8')) : undefined;
  for (const relative of staleSeedFiles()) rmSync(path.join(store, relative), { force: true });
  for (const [relative, content] of Object.entries(seedFiles(locale, device, options))) {
    mkdirSync(path.dirname(path.join(store, relative)), { recursive: true });
    writeFileSync(path.join(store, relative), content);
  }
}

async function launchFresh(udid, bundle) {
  // Directly launching from another app will leave a "◀ Return" marker in the status bar; return to the main screen first.
  run(idb, ['ui', 'button', '--udid', udid, 'HOME']);
  await sleep(1_500);
  // The system app may take several minutes to cold start on the new device.
  simctl(['launch', udid, bundle], { timeout: 300_000 });
}

/**
 * The text must be written into the clipboard in UTF-8 format, otherwise it will be corrupted into garbled characters when passed through the shell pipeline using the C locale.
 * pbcopy also decodes according to its own locale. When there is no UTF-8 locale in the environment, it reads in MacRoman, and curved quotes will be converted to «,Äô».
 */
async function writeClipboard(udid, text) {
  const env = { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' };
  for (let attempt = 0; ; attempt += 1) {
    const copied = spawnSync('xcrun', ['simctl', 'pbcopy', udid], {
      input: Buffer.from(text, 'utf8'),
      env,
      timeout: 60_000,
    });
    if (copied.status === 0) return;
    if (attempt === 5) throw new Error('写不进 Simulator 剪贴板');
    await sleep(5_000);
  }
}

/** The central part of the Pressay keyboard features a dark-colored microphone button; the same position on the system keyboard has a light-colored keycap. */
async function showsPressayKeyboard(file) {
  const crop = await sharp(file)
    .extract({ left: 500, top: 2140, width: 40, height: 40 })
    .png()
    .toBuffer();
  const { channels } = await sharp(crop).stats();
  return (channels[0].mean + channels[1].mean + channels[2].mean) / 3 < 80;
}

/**
 * Switch Teaching - Cover the keyboard on each device once. The keyboard content does not enter the accessibility tree and can only be recognized by location:
 * The dark button in the lower right corner first displays "Next" and then "Okay". Both buttons are aligned to the right, taking up a small space to the right of the text.
 */
const TUTORIAL_BUTTON = { left: 1195, top: 2375, width: 20, height: 20 };
async function showsSwitchTutorial(file) {
  const crop = await sharp(file).extract(TUTORIAL_BUTTON).png().toBuffer();
  const { channels } = await sharp(crop).stats();
  return (channels[0].mean + channels[1].mean + channels[2].mean) / 3 < 80;
}

/** Like a user, scroll through two pages and then hide the tutorial; the "seen" status is recorded in the extended sandbox, and the local instance will no longer appear. */
async function dismissSwitchTutorial(udid, probe) {
  for (let attempt = 0; await showsSwitchTutorial(probe); attempt += 1) {
    if (attempt === 4) failWith(udid, '键盘上的切换教学收不起来');
    tap(udid, [
      (TUTORIAL_BUTTON.left + TUTORIAL_BUTTON.width / 2) / POINT,
      (TUTORIAL_BUTTON.top + TUTORIAL_BUTTON.height / 2) / POINT,
    ]);
    await sleep(2_000);
    simctl(['io', udid, 'screenshot', probe]);
  }
}

async function ensurePressayKeyboard(udid, refocus, scratch) {
  const probe = path.join(scratch, 'keyboard-probe.png');
  for (let attempt = 0; ; attempt += 1) {
    simctl(['io', udid, 'screenshot', probe]);
    // The demonstration on the first page of the tutorial slides back and forth between the voice interface and the typing interface. The area around the microphone changes in depth; the buttons on the card remain stationary. Once you recognize both, it's just Pressay.
    if ((await showsSwitchTutorial(probe)) || (await showsPressayKeyboard(probe)))
      return dismissSwitchTutorial(udid, probe);
    if (attempt === 7) failWith(udid, '输入框没有切到 Pressay 键盘');
    // When the system keyboard first appears, a "glide input" prompt is displayed, blocking the Earth key; the system also remembers the keyboard used last time, and the Earth key is rotated in the order of activation.
    const visible = elements(udid);
    const tip = visible.find(
      (element) =>
        element.AXLabel === 'Continue' || element.AXLabel?.startsWith('Speed up your typing'),
    );
    const globe = visible.find(
      (element) => element.type === 'Button' && element.frame.y > 820 && element.frame.x < 10,
    );
    if (tip) tap(udid, center(visible.find(labelled('Continue')) ?? tip));
    else if (globe) tap(udid, center(globe));
    else await refocus();
    await sleep(4_000);
  }
}

/**
 * Gesture to select host: To open the edit menu for the "Information" empty input box, hold down the button. If there is already text, long-press to move the cursor, then click again on the cursor position (press, try both methods in turn).
 * Double-click on the focused text input box; double-click on the empty title of a reminder to open and close the menu, or click once to dismiss it.
 */
async function openEditMenu(udid, field, item, gesture = 'press') {
  for (let attempt = 0; ; attempt += 1) {
    if (gesture === 'tap') tap(udid, center(field));
    else if (gesture === 'press' && attempt % 2 === 0) tap(udid, center(field), 0.9);
    else {
      tap(udid, center(field));
      await sleep(1_000);
      tap(udid, center(field));
    }
    const hit = await lookFor(udid, labelled(item), 4);
    if (hit) return hit;
    if (attempt === 3) failWith(udid, `输入框没有弹出带「${item}」的编辑菜单`);
  }
}

/** In "Information", the Pressay keyboard appears, and the input box is already completed. When selecting, highlight all the completed entries. Return to the input box by specifying the coordinates of the point on the screen. */
/**
 * Select a target language: Hold the keyboard with fingers pressed and keep the screen open. Scroll up to the target language block.
 * The sliding of idb is a uniform straight line. Therefore, it starts from the capsule, passes through the center of the language block, and slides all the way to outside the keyboard before releasing. It will release outside any language block, and the operation is canceled.
 * Don’t run; the finger passes over the section of the language block and captures the image. The selected section has a foreground color with a solid background.
 */
async function captureTranslateChoice(udid, shot, destination) {
  const pill = translatePill(shot.target, shot.languages.length);
  const centre = [pill.left + pill.width / 2, pill.top + pill.height / 2];
  const [steps, seconds] = [5, 15];
  const end = CAPSULE.map((start, axis) => start + (centre[axis] - start) * steps);
  const swipe = spawn(
    idb,
    [
      'ui',
      'swipe',
      '--udid',
      udid,
      ...[...CAPSULE, ...end].map((value) => `${Math.round(value)}`),
      '--duration',
      `${seconds}`,
    ],
    { stdio: 'ignore' },
  );
  const finished = new Promise((resolve) => swipe.once('exit', resolve));
  // Finger reaches the center of the language block at seconds/steps; the screenshot itself takes a few hundred milliseconds, so start a little earlier.
  await sleep((seconds / steps) * 1_000 - 300);
  simctl(['io', udid, 'screenshot', destination]);
  await finished;
  const probe = {
    left: Math.round((pill.left + 10) * POINT),
    top: Math.round((pill.top + pill.height / 2 - 4) * POINT),
    width: 24,
    height: 24,
  };
  const { channels } = await sharp(
    await sharp(destination).extract(probe).png().toBuffer(),
  ).stats();
  if ((channels[0].mean + channels[1].mean + channels[2].mean) / 3 > 80)
    failWith(udid, '截图里目标语言块没有选中（键盘没有进入翻译目标选择）');
  await sleep(1_500);
}

async function captureMessages(udid, text, destination, scratch, { choose = null } = {}) {
  await writeClipboard(udid, text);
  await launchFresh(udid, 'com.apple.MobileSMS');
  // "Information" will restore the last session opened; when stopped in the list, the first session will be accessed (the list rows often do not include the accessibility tree, so press the first row when recognizing the list page).
  const message = (element) => element.type === 'TextField' && element.frame.x > 60;
  const listRow = (element) =>
    element.type === 'StaticText' && element.AXLabel?.includes('555-1212');
  const listPage = (element) =>
    (element.type === 'Heading' && element.AXLabel === 'Messages') || element.AXValue === 'Search';
  for (let attempt = 0; ; attempt += 1) {
    const visible = elements(udid);
    if (visible.find(message)) break;
    const row = visible.find(listRow);
    if (row) tap(udid, center(row));
    else if (visible.find(listPage)) tap(udid, [214, 196]);
    if (attempt === 40) failWith(udid, '「信息」进不了会话');
    await sleep(1_500);
  }
  tap(udid, center(await find(udid, message, '「信息」输入框')));
  await sleep(5_000);
  await ensurePressayKeyboard(
    udid,
    async () => tap(udid, center(await find(udid, message, '「信息」输入框'))),
    scratch,
  );
  const field = await find(udid, message, '「信息」输入框');
  await openEditMenu(udid, field, 'Paste');
  // The previous draft is still available: Select all first, and paste to replace, not append.
  const existing = elements(udid).find(labelled('Select All'));
  if (existing) {
    tap(udid, center(existing));
    await sleep(1_200);
  }
  tap(udid, center(await find(udid, labelled('Paste'), '「粘贴」')));
  await sleep(3_000);
  // After pasting, the input box grows in length by the number of lines, and the coordinates need to be re-allocated.
  const filled = await find(
    udid,
    (element) => message(element) && `${element.AXValue}`.startsWith(text.slice(0, 8)),
    '粘贴后的成稿',
  );
  // The number capsule in the conversation title should be replaced with a fictional contact when synthesized (see renameConversation).
  const header = elements(udid).find(
    (element) => element.type === 'Button' && element.AXValue === 'Show Conversation Details',
  );
  if (!header) failWith(udid, '「信息」会话标题里找不到号码胶囊');
  if (choose) await captureTranslateChoice(udid, choose, destination);
  else {
    simctl(['io', udid, 'screenshot', destination]);
    if (!(await showsPressayKeyboard(destination))) failWith(udid, '截图里不是 Pressay 键盘');
  }
  simctl(['terminate', udid, 'com.apple.MobileSMS'], { allowFailure: true });
  // The card is placed between the conversation title and the input box; there is blank space below the input box and up to the keyboard. The slogan graphic can be found at the top of the keyboard.
  return {
    top: 150,
    bottom: filled.frame.y - 12,
    below: filled.frame.y + filled.frame.height + 3,
    header: header.frame,
  };
}

/** "Reminders" - Create a new reminder with the title "Completed Draft"; unfinished edits will not be saved when exiting, ensuring no residual data in any of the three languages. */
async function captureReminders(udid, text, destination, scratch) {
  await writeClipboard(udid, text);
  await launchFresh(udid, 'com.apple.reminders');
  const title = (element) => element.type === 'TextField' && element.AXLabel === 'Title';
  // The first opening displays a welcome page and a prompt to sync with iCloud, which appears in the "Reminders" list; the second opening shows it in the overall list.
  // The new creation in the overview appears as a pop-up form, not as a line in the list. You need to click into the "Reminders" list first, and then click the new creation button in the lower right corner.
  const overviewList = (element) =>
    element.type === 'Button' && element.AXLabel?.startsWith('Reminders,');
  const insideList = (element) => element.AXLabel === 'Reminders List';
  for (let attempt = 0; ; attempt += 1) {
    const visible = elements(udid);
    if (visible.find(title)) break;
    const next =
      visible.find(labelled('Continue')) ??
      visible.find(labelled('Not Now')) ??
      visible.find(overviewList) ??
      (visible.find(insideList) && visible.find(labelled('New Reminder')));
    if (next) tap(udid, center(next));
    if (attempt === 30) failWith(udid, '「提醒事项」进不了新建提醒');
    await sleep(1_500);
  }
  await sleep(3_000);
  await ensurePressayKeyboard(
    udid,
    async () => tap(udid, center(await find(udid, title, '提醒标题'))),
    scratch,
  );
  // The pop-up that appears while holding the reminder row is an entire menu, not an edit menu.
  const field = await find(udid, title, '提醒标题');
  tap(udid, center(await openEditMenu(udid, field, 'Paste', 'tap')));
  await sleep(3_000);
  await find(
    udid,
    (element) => title(element) && `${element.AXValue}`.startsWith(text.slice(0, 8)),
    '粘贴后的提醒',
  );
  simctl(['io', udid, 'screenshot', destination]);
  if (!(await showsPressayKeyboard(destination))) failWith(udid, '截图里不是 Pressay 键盘');
  // A reminder is a white card, with the "Date/Location" button at the bottom row of the card; the card is placed between the gray background below it and the keyboard.
  const actions = elements(udid).filter(
    (element) => element.AXLabel === 'Date' || element.AXLabel === 'Location',
  );
  if (!actions.length) failWith(udid, '提醒卡片上找不到「日期 / 位置」按钮');
  const top = Math.max(...actions.map((element) => element.frame.y + element.frame.height)) + 48;
  simctl(['terminate', udid, 'com.apple.reminders'], { allowFailure: true });
  return { top, bottom: (await composer.keyboardTop(destination, top)) / POINT - 24 };
}

/**
 * Privacy consent page for data transmission: Three privacy commitments are displayed on the real package interface, with the banner card placed in the blank space between the commitments and the consent checkbox.
 * The demo account this time does not include a consent record, and when entering the App, the screen stops on this page.
 */
async function captureConsent(udid, destination) {
  await launchFresh(udid, bundleId);
  // At the bottom of the page, there is a checkmark to agree with the main button; the checkmark is a full line of non-text elements, with the main button below it.
  const action = (element) =>
    element.type === 'Button' && element.frame.y > 600 && element.frame.width > 300;
  const button = await find(udid, action, '同意页的主按钮');
  await sleep(2_500);
  const visible = elements(udid);
  const consent = visible
    .filter(
      (element) =>
        element.type !== 'StaticText' &&
        element.type !== 'Button' &&
        element.type !== 'Application' &&
        element.frame.width > 300 &&
        element.frame.height < 200 &&
        element.frame.y > 400 &&
        element.frame.y < button.frame.y,
    )
    .sort((left, right) => right.frame.y - left.frame.y)[0];
  if (!consent) failWith(udid, '同意页上找不到同意勾选');
  const promises = visible.filter(
    (element) => element.type === 'StaticText' && element.frame.y < consent.frame.y,
  );
  if (promises.length < 6) failWith(udid, '同意页上三条隐私承诺没有全部出现');
  simctl(['io', udid, 'screenshot', destination]);
  simctl(['terminate', udid, bundleId], { allowFailure: true });
  return {
    top: Math.max(...promises.map((element) => element.frame.y + element.frame.height)) + 16,
    bottom: consent.frame.y - 16,
  };
}

async function captureHistory(udid, locale, destination) {
  await launchFresh(udid, bundleId);
  // All four tabs in the bottom bar are present on the homepage; the login page, guidance page, or permission page do not have a bottom bar.
  const tabs = async () => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const found = elements(udid)
        .filter((element) => element.AXLabel && element.frame.y > 840 && element.frame.height > 40)
        .sort((left, right) => left.frame.x - right.frame.x);
      if (found.length >= 4) return found;
      await sleep(700);
    }
    failWith(udid, 'Pressay 没有进入首页（仍停在登录、引导或权限页）');
  };
  const bar = await tabs();
  await sleep(3_000);
  tap(udid, center(bar[1]));
  await find(
    udid,
    (element) => element.AXLabel?.includes(locale.history[0].text.slice(0, 12)),
    '演示历史',
  );
  await sleep(1_500);
  simctl(['io', udid, 'screenshot', destination]);
  simctl(['terminate', udid, bundleId], { allowFailure: true });
}

// ---------------------------------------------------------------- Synthesis

/**
 * The demonstration session for the simulator's "Information" does not display the names in the contact list; the title shows the demonstration number.
 * During synthesis, only the title needs to be changed: cover the number capsules with a background color, redraw the first letter avatar using the original gradient, and then draw the same-style name capsules; the rest of the interface remains unchanged.
 */
async function renameConversation(file, header, contact, store) {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  const pixel = (x, y) => {
    const index = (Math.round(y) * info.width + Math.round(x)) * info.channels;
    return [data[index], data[index + 1], data[index + 2]];
  };
  const hex = (color) => `#${color.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
  const blank = (color) => color.every((value) => value > 245);
  const pill = {
    x: header.x * POINT,
    y: header.y * POINT,
    width: header.width * POINT,
    height: header.height * POINT,
  };
  const middle = pill.y + pill.height / 2;
  const cx = pill.x + pill.width / 2;
  // Headshot Circle: The first non-white line from top to bottom is the top edge. The radius is determined by half the string length at the depth from the top edge.
  let top = -1;
  for (let y = 100; y < pill.y; y += 1)
    if (!blank(pixel(cx, y))) {
      top = y;
      break;
    }
  const depth = 60;
  let half = 0;
  while (half < 200 && !blank(pixel(cx - half - 1, top + depth))) half += 1;
  const radius = (half * half + depth * depth) / (2 * depth);
  if (top < 0 || radius < 60 || radius > 120)
    throw new Error(`${file} 的会话标题里认不出头像（顶边 ${top}、半径 ${radius}）`);
  const cy = top + radius;
  // Gradient colors are taken above the letters and capsules; the letters are located near the center, not touching either of the two areas.
  const [upperY, lowerY] = [top + 6, pill.y - 6];
  const upper = pixel(cx, upperY);
  const lower = pixel(cx - radius * 0.55, lowerY);
  const background = pixel(pill.x - 24, middle);
  const fill = pixel(pill.x + 18, middle);
  const edge = [0, 1, 2, 3, 4, 5, 6]
    .map((offset) => pixel(pill.x + offset, middle))
    .reduce((darkest, color) =>
      color[0] + color[1] + color[2] < darkest[0] + darkest[1] + darkest[2] ? color : darkest,
    );

  const monogram = await pango(
    `<span foreground="#ffffff">${escape(contact.monogram)}</span>`,
    `${fonts(store).bold} ${/[㐀-鿿]/u.test(contact.monogram) ? 66 : 78}`,
  );
  const name = await pango(
    `<span foreground="#000000">${escape(contact.name)}</span>`,
    `${fonts(store).semibold} 56`,
  );
  const [paddingLeft, gap, chevronWidth, paddingRight] = [40, 22, 14, 36];
  const width = paddingLeft + name.width + gap + chevronWidth + paddingRight;
  const left = Math.round(cx - width / 2);
  const chevronX = left + paddingLeft + name.width + gap;
  // The soft projection of the original capsule extends downward by approximately 30 pixels. The erasure range should cover it, and a new capsule should be added with a similarly light projection.
  const erased = svg(
    info.width,
    info.height,
    `
<defs><linearGradient id="avatar" gradientUnits="userSpaceOnUse" x1="0" y1="${upperY}" x2="0" y2="${lowerY}">
<stop offset="0" stop-color="${hex(upper)}"/><stop offset="1" stop-color="${hex(lower)}"/></linearGradient></defs>
<rect x="${pill.x - 24}" y="${pill.y - 16}" width="${pill.width + 48}" height="${pill.height + 60}" fill="${hex(background)}"/>
<circle cx="${cx}" cy="${cy}" r="${radius}" fill="url(#avatar)"/>`,
  );
  const shadow = await sharp(
    svg(
      width + 80,
      pill.height + 80,
      `<rect x="40" y="48" width="${width}" height="${pill.height}" rx="${pill.height / 2}" fill="#000000" fill-opacity="0.05"/>`,
    ),
  )
    .blur(10)
    .png()
    .toBuffer();
  const capsule = svg(
    width + 4,
    pill.height + 4,
    `
<rect x="2" y="2" width="${width}" height="${pill.height}" rx="${pill.height / 2}" fill="${hex(fill)}" stroke="${hex(edge)}" stroke-width="2"/>
<path d="M ${chevronX - left + 4} ${pill.height / 2 - 11} L ${chevronX - left + chevronWidth} ${pill.height / 2 + 2} L ${chevronX - left + 4} ${pill.height / 2 + 15}" fill="none" stroke="#a2a2a2" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`,
  );
  return sharp(file)
    .composite([
      { input: erased, left: 0, top: 0 },
      { input: shadow, left: left - 40, top: Math.round(pill.y) - 40 },
      { input: capsule, left: left - 2, top: Math.round(pill.y) - 2 },
      {
        input: monogram.input,
        left: Math.round(cx - monogram.width / 2),
        top: Math.round(cy - monogram.height / 2),
      },
      { input: name.input, left: left + paddingLeft, top: Math.round(middle - name.height / 2) },
    ])
    .png()
    .toBuffer();
}

/** The blank area where screenshots and cards can be placed has been saved. When making changes to the layout, use PRESSAY_SCREENSHOT_COMPOSE_ONLY=1 to rearrange the elements without taking new screenshots. */
async function capture(udid, group, store, locale, scratch) {
  const shots = Object.fromEntries(locale.shots.map((shot) => [shot.scene, shot]));
  const directory = path.join(rawRoot, store);
  mkdirSync(directory, { recursive: true });
  const file = (name) => path.join(directory, `${name}.png`);
  const bands = {};
  seed(group, locale, { consent: false });
  bands.privacy = await captureConsent(udid, file('privacy'));
  seed(group, locale);
  // The history page does not appear in the final product; it is only used to confirm that the demonstration account and history can be accessed on the homepage in this language.
  await captureHistory(udid, locale, path.join(scratch, 'history-check.png'));
  // It's really easy to get into trouble when you have to enter the translation target on the keyboard. So put it at the front: if it doesn't work, stop as soon as possible.
  bands.translate = await captureMessages(udid, shots.translate.draft, file('translate'), scratch, {
    choose: shots.translate,
  });
  bands.speed = await captureMessages(udid, locale.messageDraft, file('speed'), scratch);
  bands.filler = await captureMessages(udid, keptText(shots.filler), file('filler'), scratch);
  bands.format = await captureMessages(udid, shots.format.draft, file('format'), scratch);
  bands.write = await captureMessages(udid, shots.write.draft, file('write'), scratch);
  bands.anyApp = await captureReminders(udid, shots.anyApp.draft, file('anyApp'), scratch);
  writeFileSync(path.join(directory, 'bands.json'), JSON.stringify(bands, null, 1));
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
  for (const name of ['speed', 'filler', 'format', 'write', 'translate']) {
    raw[name].file = await renameConversation(
      raw[name].file,
      raw[name].band.header,
      locale.contact,
      store,
    );
  }
  mkdirSync(path.join(outputRoot, store), { recursive: true });
  await composer.compose(store, locale, raw, path.join(outputRoot, store));
}

async function captureAll() {
  if (!existsSync(idb))
    throw new Error(`缺少 idb（${idb}）；安装 fb-idb 或用 PRESSAY_IDB 指定路径`);
  ensureLibrime('ios');
  if (process.env.PRESSAY_SCREENSHOT_SKIP_BUILD !== '1') {
    const build = spawnSync(
      'xcodebuild',
      [
        '-quiet',
        '-workspace',
        'ios/PressayMobile.xcworkspace',
        '-scheme',
        'PressayMobile',
        '-configuration',
        'Release',
        '-sdk',
        'iphonesimulator',
        '-destination',
        'generic/platform=iOS Simulator',
        '-derivedDataPath',
        derivedData,
        'CODE_SIGNING_ALLOWED=NO',
        'build',
      ],
      { cwd: appRoot, stdio: 'inherit' },
    );
    if (build.status !== 0) throw new Error('Release Simulator 构建失败');
  }
  if (!existsSync(builtApp)) throw new Error(`找不到 Release Simulator App：${builtApp}`);
  rmSync(rawRoot, { recursive: true, force: true });
  for (const extension of ['png', 'json']) rmSync(`${failure}.${extension}`, { force: true });
  const scratch = mkdtempSync(path.join(tmpdir(), 'pressay-store-screenshots-'));
  const udid = simctl(
    ['create', `Pressay Store Screenshots ${process.pid}`, DEVICE_TYPE, screenshotRuntime()],
    { capture: true },
  );
  let releaseSimulator;
  // When interrupted by a signal, the current device shall be shut down first; if the process is forcibly stopped, it shall be remedied by an independent process.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.once(signal, () => {
      removeDevice(udid);
      process.exit(130);
    });
  }

  try {
    releaseSimulator = watchOwnedSimulator(udid);
    const { app, group } = signedCopy(scratch);
    simctl(['boot', udid]);
    simctl(['bootstatus', udid, '-b'], { timeout: 300_000 });
    // The system language is set to English (operations in the settings and editing menu are performed using English labels); Pressay is the first keyboard to be used, and the system recognizes this list only after a restart.
    for (const args of [
      ['AppleLanguages', '-array', 'en-US'],
      ['AppleLocale', '-string', 'en_US'],
      ['AppleICUForce24HourTime', '-bool', 'false'],
      ['AppleKeyboards', '-array', keyboardId, 'en_US@sw=QWERTY;hw=Automatic', 'emoji@sw=Emoji'],
      ['AppleKeyboardsExpanded', '-int', '1'],
    ])
      simctl(['spawn', udid, 'defaults', 'write', '-g', ...args]);
    await reboot(udid);
    simctl(['install', udid, app]);
    simctl(['privacy', udid, 'grant', 'microphone', bundleId]);
    // "Reminders" starts with a pop-up for sharing the contact list of the meeting system. The pop-up does not appear in the accessibility tree; screenshots do not require the contact list, so reject them in advance.
    simctl(['privacy', udid, 'revoke', 'contacts', 'com.apple.reminders']);
    // Store materials must maintain a real UI, but completely disconnected from the network: Once the token of the demo account is disconnected from the network, it will be cleared with a 401 error, and the screenshots will be quietly returned to the login page.
    simctl(['spawn', udid, 'launchctl', 'setenv', 'PRESSAY_OFFLINE_QA', '1']);
    simctl(['spawn', udid, 'launchctl', 'unsetenv', 'PRESSAY_OFFLINE_QA_ONBOARDING_STEP']);
    simctl(['launch', udid, bundleId]);
    await sleep(5_000);
    simctl(['terminate', udid, bundleId], { allowFailure: true });
    await allowFullAccess(udid);
    simctl([
      'status_bar',
      udid,
      'override',
      '--time',
      '9:41',
      '--batteryState',
      'discharging',
      '--batteryLevel',
      '100',
      '--wifiBars',
      '3',
      '--cellularBars',
      '4',
      '--cellularMode',
      'active',
      '--dataNetwork',
      'wifi',
    ]);
    const store = await groupDirectory(udid, group);

    for (const [storeLocale, locale] of Object.entries(copy)) {
      // When the host app is still running in the background, it will use the account database in the previous language.
      simctl(['terminate', udid, bundleId], { allowFailure: true });
      await capture(udid, store, storeLocale, locale, scratch);
    }
  } finally {
    removeDevice(udid);
    rmSync(scratch, { recursive: true, force: true });
    assertSimulatorRemoved(udid);
    releaseSimulator?.();
  }
}

if (process.env.PRESSAY_SCREENSHOT_COMPOSE_ONLY !== '1') await captureAll();
rmSync(outputRoot, { recursive: true, force: true });
for (const [store, locale] of Object.entries(copy)) await compose(store, locale);
