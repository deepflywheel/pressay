/* eslint-disable */
/**
 * A probe that runs directly from the Electron binary (tests/host/macos/panel-activation.host.test.ts).
 *
 * Create a window with exactly the same window options as the capsule. Determine whether to add the "block activation" flag using --mode.
 * Determine whether the page contains a bare body or a <button> (two buttons in a capsule are considered a button) based on --target.
 * Then click it with a real CGEvent, and report: Has the application been activated as a result, has the page received a click?
 * Facts about the window before and after marking. The control mode reproduces the gaps in Electron, while the fixed mode demonstrates that the module has filled those gaps.
 */
const { execFileSync } = require('node:child_process');
const { app, BrowserWindow, screen } = require('electron');

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .filter((a) => a.startsWith('--'))
    .map((a) => a.slice(2).split('=')),
);
const mode = args.mode;
const target = args.target ?? 'button';
// Simulate Pressay's true form: In addition to the capsule, there is also a regular main window (Hub).
const withRegular = args.regular === '1';
// roundedCorners=false allows Electron to create truly borderless windows: the title bar area is hidden, along with the Titled mask.
const rounded = args.rounded !== '0';
const modulePath = args.module;
const clickScript = args.click;
if (
  !['control', 'fixed'].includes(mode) ||
  !['body', 'button', 'regular'].includes(target) ||
  !modulePath ||
  !clickScript
) {
  process.stderr.write(
    'usage: probe --mode=control|fixed --target=body|button [--regular=1] --module=<.node> --click=<click 可执行文件>\n',
  );
  process.exit(2);
}

const report = {
  mode,
  target,
  withRegular,
  rounded,
  stage: 'start',
  becameActive: false,
  clickReceived: false,
  focusedWindowAfter: null,
  before: null,
  after: null,
  foregroundBeforeClick: null,
  startupBecameActive: false,
  error: null,
};
const stage = (name) => {
  report.stage = name;
  process.stderr.write(`[probe] ${name}\n`);
};
app.on('did-become-active', () => {
  report.becameActive = true;
});

// Watchdog: If any step gets stuck, the known facts should be reported, rather than just a timeout message being sent to the upper level.
const finish = (code) => {
  process.stdout.write(JSON.stringify(report) + '\n');
  app.exit(code);
};
setTimeout(() => {
  report.error = `watchdog: 卡在 ${report.stage}`;
  finish(1);
}, 25_000);

const page =
  target !== 'body'
    ? '<body style="margin:0;background:#c00"><button id="b" style="width:100%;height:100%" onmousedown="document.title=\'clicked\'">✓</button></body>'
    : '<body style="margin:0;background:#c00" onmousedown="document.title=\'clicked\'"></body>';

app.whenReady().then(async () => {
  try {
    stage('load-binding');
    const binding = require(modulePath);
    if (withRegular) {
      stage('create-regular-window');
      const regular = new BrowserWindow({ width: 480, height: 320, show: false });
      await regular.loadURL('data:text/html,<body style="background:%23eee">hub</body>');
      regular.showInactive();
    }
    stage('create-window');
    // target=regular indicates calibration: a regular focusable window. It must be able to detect activation; otherwise, the environment cannot detect activation.
    const window =
      target === 'regular'
        ? new BrowserWindow({ width: 118, height: 34, show: false })
        : new BrowserWindow({
            width: 118,
            height: 34,
            type: 'panel',
            enableLargerThanScreen: true,
            frame: false,
            roundedCorners: rounded,
            transparent: true,
            backgroundColor: '#00000000',
            hasShadow: false,
            resizable: false,
            minimizable: false,
            maximizable: false,
            fullscreenable: false,
            focusable: false,
            acceptFirstMouse: true,
            skipTaskbar: true,
            show: false,
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
          });
    // The calibration window remains an active regular ElectronNSWindow, but it must also float above the Finder window;
    // Otherwise, when establishing the Finder foreground condition, the Finder will cover the target itself, and the CGEvent cannot actually click on the calibration window.
    window.setAlwaysOnTop(true, 'floating', 1);
    if (target !== 'regular') {
      window.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
    }
    report.before = binding.inspect(window.getNativeWindowHandle());
    if (mode === 'fixed') {
      stage('set-prevents-activation');
      if (!binding.setPreventsActivation(window.getNativeWindowHandle(), true)) {
        throw new Error('_setPreventsActivation: 在本 macOS 上不可用');
      }
    }
    report.after = binding.inspect(window.getNativeWindowHandle());

    stage('load-page');
    await window.loadURL('data:text/html,' + encodeURIComponent(page));
    stage('show');
    const { workArea } = screen.getPrimaryDisplay();
    const width = target === 'regular' ? 320 : 118;
    const height = target === 'regular' ? 180 : 34;
    const x = Math.round(workArea.x + workArea.width / 2 - width / 2);
    const y =
      target === 'regular'
        ? Math.round(workArea.y + 80)
        : Math.round(workArea.y + workArea.height - 120);
    window.setBounds({ x, y, width, height });
    window.showInactive();
    await new Promise((resolve) => setTimeout(resolve, 400));
    // When creating a window, Electron may have been activated by the system; click to test and establish a clear external foreground first.
    // Start metering again; do not mistake the historical activation at the start of the process for an activation caused by a click.
    stage('prepare-external-foreground');
    report.startupBecameActive = report.becameActive;
    execFileSync(clickScript, ['--activate-finder'], { timeout: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    report.becameActive = false;
    report.foregroundBeforeClick = execFileSync(clickScript, ['--frontmost'], {
      encoding: 'utf8',
    }).trim();
    if (report.foregroundBeforeClick !== 'com.apple.finder')
      throw new Error('点击前 Finder 未持有前台，前提不成立');
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (report.becameActive) throw new Error('窗口尚未被点击应用就已激活，前提不成立');

    stage('click');
    // Click the tool to pre-compile the executable file from the test cases; `xcrun swift` explains that the cold start takes several seconds and may time out.
    execFileSync(clickScript, [String(x + width / 2), String(y + height / 2)], {
      stdio: 'ignore',
      timeout: 15_000,
    });
    await new Promise((resolve) => setTimeout(resolve, 800));
    stage('inspect-result');
    report.clickReceived =
      (await window.webContents.executeJavaScript('document.title')) === 'clicked';
    report.focusedWindowAfter = BrowserWindow.getFocusedWindow()?.id ?? null;
    stage('done');
  } catch (error) {
    report.error = error instanceof Error ? error.message : String(error);
  }
  finish(report.error ? 1 : 0);
});
