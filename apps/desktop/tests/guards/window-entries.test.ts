import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Integrity of the window entrance.
 *
 * `sidebar` It has been here for a long time: it's in WindowKey, in HTML, in the vite entry point.
 * The rendering layer is fully written out, but there isn't a single place where it can be opened. This is a "seemingly complete dead path".
 * Will not fail any checks, only make later people think it can be used.
 *
 * Three declarations (window key, HTML file, vite entry) must be strictly aligned with each other. Anything that extends on either side is not allowed.
 * All paths are dead or missing.
 */
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const windowManagerSource = readFileSync(
  path.join(appRoot, 'src/main/windows/window-manager.ts'),
  'utf8',
);
const primaryWindowsSource = readFileSync(
  path.join(appRoot, 'src/main/windows/primary-windows.ts'),
  'utf8',
);
const surfaceRendererLifecycle = readFileSync(
  path.join(appRoot, 'src/main/windows/surface-renderer-lifecycle.ts'),
  'utf8',
);
const appMenuSource = readFileSync(path.join(appRoot, 'src/main/shell/app-menu.ts'), 'utf8');
const viteConfigSource = readFileSync(path.join(appRoot, 'vite.config.ts'), 'utf8');

/** Read "Window key → HTML file name" from ENTRY_FILES. */
function declaredEntries(): Map<string, string> {
  const block = windowManagerSource.slice(
    windowManagerSource.indexOf('const ENTRY_FILES'),
    windowManagerSource.indexOf('浮层的初始尺寸'),
  );
  return new Map(
    [...block.matchAll(/(?:'([^']+)'|(\w+)):\s*'([^']+\.html)'/g)].map(
      (match) => [match[1] ?? match[2]!, match[3]!] as const,
    ),
  );
}

function viteEntryFiles(): string[] {
  const block = viteConfigSource.slice(
    viteConfigSource.indexOf('const RENDERER_ENTRIES'),
    viteConfigSource.indexOf('export default'),
  );
  return [...block.matchAll(/src\/renderer\/([\w-]+\.html)/g)].map((m) => m[1]!);
}

/** Extract a method body: from the declaration to the next method or comment block with the same indentation. */
function method(name: string): string {
  const start = windowManagerSource.indexOf(`${name}(`);
  expect(start, `${name} 不存在`).toBeGreaterThan(-1);
  const rest = windowManagerSource.slice(start);
  const end = rest.search(/\n {2}(?:\/\*\*|private |[a-zA-Z]+\()/u);
  return end === -1 ? rest : rest.slice(0, end);
}

describe('窗口入口', () => {
  it('每个窗口 key 都有真实存在的 HTML', () => {
    const missing = [...declaredEntries()].filter(
      ([, file]) => !existsSync(path.join(appRoot, 'src/renderer', file)),
    );

    expect(missing).toEqual([]);
  });

  it('每个窗口 key 都有创建它的代码路径——声明了却打不开的窗口是死路径', () => {
    const unopenable = [...declaredEntries().keys()].filter(
      (key) =>
        !windowManagerSource.includes(`this.create('${key}'`) &&
        !primaryWindowsSource.includes(`this.create('${key}'`) &&
        !(
          primaryWindowsSource.includes(`this.openEntryWindow('${key}')`) &&
          primaryWindowsSource.includes('this.create(key,')
        ),
    );

    expect(unopenable).toEqual([]);
  });

  it('vite 的构建入口与窗口声明一一对应', () => {
    // One less → White screen in the packaging window; One more → Produces a product that no one will load.
    expect(viteEntryFiles().sort()).toEqual([...declaredEntries().values()].sort());
  });

  it('renderer 目录下没有无人打开的 HTML', () => {
    // Reverse dead path: The file still exists, and the entry point is also there, but no window will load it.
    const declared = new Set(declaredEntries().values());
    const onDisk = readdirSync(path.join(appRoot, 'src/renderer')).filter((name) =>
      name.endsWith('.html'),
    );

    expect(onDisk.filter((file) => !declared.has(file))).toEqual([]);
  });

  it('UI 审查使用独立的 Vite 配置', () => {
    expect(viteConfigSource).not.toContain('web-assets');
    expect(existsSync(path.join(appRoot, 'vite.web-assets.config.mts'))).toBe(true);
  });

  it('已经删掉的 sidebar 不再有任何残留', () => {
    expect(windowManagerSource).not.toContain('sidebar');
    expect(viteConfigSource).not.toContain('sidebar');
    expect(existsSync(path.join(appRoot, 'src/renderer/sidebar.html'))).toBe(false);
    expect(existsSync(path.join(appRoot, 'src/renderer/sidebar'))).toBe(false);
  });

  it('0.3 退役的 floating-bar 与 interactive-card 不再有任何残留', () => {
    for (const retired of ['floating-bar', 'floatingBar', 'interactive-card', 'interactiveCard']) {
      expect(windowManagerSource).not.toContain(retired);
      expect(viteConfigSource).not.toContain(retired);
    }

    expect(existsSync(path.join(appRoot, 'src/renderer/floating-bar.html'))).toBe(false);
    expect(existsSync(path.join(appRoot, 'src/renderer/floating-bar'))).toBe(false);
    expect(existsSync(path.join(appRoot, 'src/renderer/interactive-card.html'))).toBe(false);
    expect(existsSync(path.join(appRoot, 'src/renderer/interactive-card'))).toBe(false);
  });

  /**
   * Delete entire edit area: three windows, their HTML and renderer directory
   * None shall remain, otherwise it will be another "seemingly complete dead path".
   */
  it('编辑区、底栏与菜单窗不再有任何残留', () => {
    for (const retired of ['workspace', 'workspace-footer', 'workspaceFooter', 'menu.html']) {
      expect(windowManagerSource).not.toContain(`'${retired}'`);
      expect(viteConfigSource).not.toContain(retired);
    }
    for (const file of ['workspace.html', 'workspace-footer.html', 'menu.html']) {
      expect(existsSync(path.join(appRoot, 'src/renderer', file))).toBe(false);
    }
    for (const directory of ['workspace', 'workspace-footer', 'menu']) {
      expect(existsSync(path.join(appRoot, 'src/renderer', directory))).toBe(false);
    }
  });

  /**
   * The deadzone at the bottom of the screen in version 0.4.1 is not "penetration not written correctly", but is maintained correctly at all times during runtime.
   * Status, to replace the facts that could be directly guaranteed by window geometry. These rules adhere to the geometric facts themselves.
   */
  it('代码库里不得再出现点击穿透：让开必须是几何事实，不是运行时状态', () => {
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === 'dist') continue;
          walk(full);
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        // Only call points are prohibited, not comments: Why it's no longer needed, yet worth documenting in the code.
        if (/\.setIgnoreMouseEvents\s*\(/.test(readFileSync(full, 'utf8'))) offenders.push(full);
      }
    };
    walk(path.join(appRoot, 'src'));

    expect(offenders).toEqual([]);
  });

  it('浮层初始尺寸接近内容，不得再出现远大于内容的常驻画布', () => {
    const sizes = [...windowManagerSource.matchAll(/width: (\d+), height: (\d+)/g)].map(
      (match) => Number(match[1]) * Number(match[2]),
    );

    expect(sizes.length).toBeGreaterThan(0);
    // The composer canvas for version 0.4.1 is 760×620 = 471200; any floating layer's initial area must be much smaller than this.
    for (const area of sizes) expect(area).toBeLessThan(120_000);
  });

  it('胶囊窗是透明浮层；采音 renderer 是永不显示的隐藏窗', () => {
    const capsule = method('private ensureCapsule');
    const audio = method('private ensureAudio');

    expect(capsule).toContain('transparent: true');
    expect(capsule).toContain('show: false');
    expect(audio).toContain('show: false');
    expect(audio).toContain('focusable: false');
    expect(audio).toContain('backgroundThrottling: false');
    // Sound capture window never displays: no display calls, no convergence of presentation state.
    expect(audio).not.toContain('showInactive');
    expect(audio).not.toContain('reconcileOnLoad');
  });

  it('采音 renderer 非正常退出会重建页面，并让主进程用已冻结文字收敛当前 run', () => {
    const audio = method('private ensureAudio');

    expect(audio).toContain("webContents.on('render-process-gone'");
    expect(audio).toContain('window.webContents.reload()');
    expect(audio).toContain('voiceRunController.reportRendererFailure()');
  });

  /*
   * The macOS interface remains on the physical bottom edge but still below the Dock; the Windows interface remains above the taskbar.
   * Floating is the lowest suitable position for the floating tool panel: above the regular host window, but below the system's temporary UI.
   */
  it('浮层族在各平台取稳定工具面板档，不被普通窗口覆盖', () => {
    expect(windowManagerSource).toContain("const SURFACE_WINDOW_LEVEL = 'floating' as const;");
    expect(windowManagerSource).toContain(
      "const WINDOWS_SURFACE_WINDOW_LEVEL = 'pop-up-menu' as const;",
    );
    expect(windowManagerSource).not.toContain("setAlwaysOnTop(true, 'status'");
    expect(windowManagerSource).not.toContain("'screen-saver'");
    expect(windowManagerSource).toContain(
      'window.setAlwaysOnTop(true, WINDOWS_SURFACE_WINDOW_LEVEL);',
    );
    expect(windowManagerSource).toContain(
      'window.setAlwaysOnTop(true, SURFACE_WINDOW_LEVEL, relativeLevel);',
    );
    const inactiveReveal = windowManagerSource.slice(
      windowManagerSource.indexOf('function showSurfaceInactive('),
      windowManagerSource.indexOf('function preloadPath('),
    );

    expect(inactiveReveal.indexOf('window.showInactive();')).toBeLessThan(
      inactiveReveal.indexOf('setSurfaceWindowLevel(window, relativeLevel);'),
    );
    const levelSetter = windowManagerSource.slice(
      windowManagerSource.indexOf('function setSurfaceWindowLevel('),
      windowManagerSource.indexOf('/** 显示但不抢键盘'),
    );

    expect(levelSetter).toContain("if (process.platform === 'win32')");
    expect(levelSetter.indexOf('window.setAlwaysOnTop(false);')).toBeLessThan(
      levelSetter.indexOf('window.setAlwaysOnTop(true, WINDOWS_SURFACE_WINDOW_LEVEL);'),
    );
    const settleAfterReveal = windowManagerSource.slice(
      windowManagerSource.indexOf('function settleSurfaceWindowLevelAfterReveal('),
      windowManagerSource.indexOf('/** 显示但不抢键盘'),
    );

    expect(settleAfterReveal).toContain("if (process.platform !== 'win32') return;");
    expect(settleAfterReveal).toContain('setImmediate(() => {');
    expect(settleAfterReveal).toContain('if (window.isDestroyed() || !window.isVisible()) return;');
    expect(inactiveReveal).toContain(
      'if (!wasVisible) settleSurfaceWindowLevelAfterReveal(window, relativeLevel);',
    );
    // Once visible, it cannot be returned prematurely: if the window has lost the TOPMOST status during its lifecycle, the next presentation state must be self-repaired.
    expect(inactiveReveal).not.toContain('if (window.isVisible()) return;');
    const applicationBlurRecovery = windowManagerSource.slice(
      windowManagerSource.indexOf('reassertSurfaceWindowLevelsAfterApplicationBlur(): void'),
      windowManagerSource.indexOf('private ensureAudio('),
    );

    expect(applicationBlurRecovery).toContain('this.scheduleSurfaceWindowLevelReconciliation();');
    expect(applicationBlurRecovery).toContain("if (process.platform !== 'win32') return;");
    expect(applicationBlurRecovery).toContain("['alert', 3]");
    expect(applicationBlurRecovery).toContain("['capsule', 1]");
    expect(method('private applySurfacePresentation')).toContain(
      'this.scheduleSurfaceWindowLevelReconciliation();',
    );
    const levelHelpers = windowManagerSource.slice(
      windowManagerSource.indexOf('function setSurfaceWindowLevel('),
      windowManagerSource.indexOf('function preloadPath('),
    );

    expect(levelHelpers).not.toContain('setInterval(');
    expect(levelHelpers).not.toContain('.moveTop()');
  });

  /* The files are not sufficient; we need to determine the order within the family: The notification must be above the capsule. */
  it('族内先后固定为「通知 > 胶囊」', () => {
    const relativeLevel = (name: string): number => {
      const match = /setSurfaceWindowLevel\(window, (\d+)\)/.exec(method(name));
      expect(match).not.toBeNull();
      return Number(match?.[1]);
    };

    expect(relativeLevel('private ensureAlert')).toBeGreaterThan(
      relativeLevel('private ensureCapsule'),
    );
  });

  /*
   * The notification's focus is derived from the capsule boundary, so when the 'capsule moves', the notification must be rearranged accordingly.
   * Hang on to the geometric events of the window instead of calling points one by one: fill in the gaps that were missed during dragging.
   */
  it('通知重摆挂在承载表面的几何事件上，不靠逐个调用点补漏', () => {
    const follow = method('private attachAlertToSurfaceGeometry');

    expect(follow).toContain("window.on('move'");
    expect(follow).toContain("window.on('resize'");
    expect(
      windowManagerSource.match(/this\.attachAlertToSurfaceGeometry\(window\);/g),
    ).toHaveLength(1);
  });

  it('胶囊不可取得焦点，通知保留操作焦点；出现时均只 showInactive', () => {
    const capsule = method('private ensureCapsule');
    const alert = method('private ensureAlert');
    const inactiveReveal = windowManagerSource.slice(
      windowManagerSource.indexOf('function showSurfaceInactive('),
      windowManagerSource.indexOf('function preloadPath('),
    );
    const apply = method('private applySurfacePresentation');

    expect(capsule).toContain('focusable: false');
    // The two buttons are alternative names for the exit button. The first click must be used to reach the page, not just to activate the window.
    expect(capsule).toContain('acceptFirstMouse: true');
    // To deactivate Pressay, it is necessary to use the "Prevent Activation" flag of WindowServer;
    // Without this line, the panel type in Electron would cause the Hub to be moved above the target application every time a checkbox is checked.
    expect(capsule).toContain('preventWindowActivation(window);');
    expect(alert).toContain('focusable: true');
    expect(apply).toContain('showSurfaceInactive(capsule, 1);');
    expect(apply).toContain('showSurfaceInactive(alert, 3);');
    expect(inactiveReveal).toContain('window.showInactive();');
    expect(inactiveReveal).not.toContain('window.show();');
    expect(inactiveReveal).not.toContain('window.focus();');
    expect(apply).not.toContain('capsule.focus()');
    expect(apply).not.toContain('alert.focus()');
  });

  /* The platform branch and system bar bottom edge must be located at one place; the capsule cannot be dragged, and it does not support Profile. */
  it('胶囊的落点只经平台落位框推导，且没有拖动或 Profile 偏移', () => {
    const position = method('private positionSurface');

    expect(position).toContain('hostGateway.systemBarTop()');
    expect(position).toContain('surfaceAnchorFrame(display, process.platform, systemBarTop)');
    expect(position).toContain('const bottom = frame.y + frame.height - SURFACE_BOTTOM_GAP;');
    expect(position).toContain('anchoredSurfaceX(frame, workArea, width)');
    expect(windowManagerSource).not.toContain('capsuleLane');
    expect(windowManagerSource).not.toContain('nudgeCapsule');
    expect(windowManagerSource).not.toContain('capsuleOffsetX');
  });

  /*
   * The strip is still retained in the area when the system bar is not present; AppKit will automatically push back the borderless panel.
   * For the capsule window to actually fall to the physical bottom, it must be explicitly released.
   */
  it('macOS 胶囊窗绕过 visibleFrame 钳位，真实抵达物理底边', () => {
    expect(method('private ensureCapsule')).toContain('enableLargerThanScreen: true');
  });

  it('显示器几何变化必须重摆一次，不能只在换屏时收敛', () => {
    expect(windowManagerSource).toContain("screen.on('display-metrics-changed'");
  });

  /**
   * Stand by without being visible: The capsule window is built but not displayed. It is only present when the rendering layer reports a non-idle state.
   * The display and concealment are derived from the unique presentation state, ensuring that any loading and reloading trigger the same convergence.
   */
  it('胶囊只在渲染层报告非 idle 形态时在场，显隐不依赖一次性事件', () => {
    const capsule = method('private ensureCapsule');

    expect(capsule).toContain('show: false');
    expect(capsule).not.toContain("once('ready-to-show'");
    expect(capsule).toContain(
      'reconcileSurfaceOnLoad(window, () => this.applySurfacePresentation())',
    );
    const apply = method('private applySurfacePresentation');

    expect(apply).toContain(
      "if (this.capsulePresentation !== 'idle') showSurfaceInactive(capsule, 1);",
    );
    expect(apply).toContain('else if (capsule.isVisible()) capsule.hide();');
    // Even if the capsule is not present, it will still be positioned as usual: the notification anchor will be placed in its intended location.
    expect(apply.indexOf('this.positionSurface();')).toBeLessThan(
      apply.indexOf("this.capsulePresentation !== 'idle'"),
    );
  });

  it('通知只在提示中心允许上屏且量过尺寸时在场', () => {
    const apply = method('private applySurfacePresentation');

    expect(apply).toContain('const showAlert = presentation !== null && this.alertOnScreen;');
    expect(apply).toContain(
      'if (showAlert && this.alertSizeMeasured && this.alertRevealReady(presentation)) {',
    );
    expect(method('setAlertPresentation')).toContain('this.alertOnScreen = onScreen;');
    // Remove, fade out, exit, and hide the window; switch to another instance or wait until the capture is complete, then hide a frame of the old size.
    expect(apply).toContain('if (showAlert) alert.hide();');
    expect(apply).toContain('else this.beginAlertLeave();');
    const leave = method('private beginAlertLeave');

    expect(leave).toContain("this.send('alert', 'alerts:leave');");
    expect(leave).toContain('}, NOTICE_FADE_MS);');
  });

  it('收敛器同时覆盖首次加载与热重载后的每次重新加载', () => {
    const reconcile = surfaceRendererLifecycle.slice(
      surfaceRendererLifecycle.indexOf('export function reconcileSurfaceOnLoad('),
      surfaceRendererLifecycle.indexOf('export function attachSurfaceRendererRecovery('),
    );

    expect(reconcile).toContain("'ready-to-show'");
    expect(reconcile).toContain("'did-finish-load'");
  });

  it('macOS 的 Command+H 只隐藏常规主窗口，浮层继续服从呈现态', () => {
    expect(appMenuSource).not.toContain("role: 'hide'");
    expect(appMenuSource).toContain("t(locale, 'menu.hide_main_windows')");
    expect(appMenuSource).toContain("accelerator: 'Command+H'");
    expect(appMenuSource).toContain('windowManager.hideMainWindows()');
    const hideMainWindows = method('hideMainWindows');

    expect(primaryWindowsSource).toContain(
      "const MAIN_WINDOW_KEYS = ['hub', 'login', 'onboarding']",
    );
    const hide = primaryWindowsSource.slice(
      primaryWindowsSource.indexOf('  hide(): void {'),
      primaryWindowsSource.indexOf('  gateHubBehindOnboarding('),
    );
    expect(hide).toContain('for (const key of MAIN_WINDOW_KEYS)');
    expect(hide).toContain('window.hide()');
    expect(hideMainWindows).toContain('this.primary.hide();');
    expect(hideMainWindows).toContain('app.hide();');
    expect(hideMainWindows).toContain('app.show();');
    expect(hideMainWindows).toContain('this.applySurfacePresentation();');
    expect(hideMainWindows.indexOf('this.primary.hide();')).toBeLessThan(
      hideMainWindows.indexOf('app.hide();'),
    );
    for (const surface of ['capsule', 'alert', 'audio']) {
      expect(hideMainWindows).not.toContain(`'${surface}'`);
    }
  });

  it('真正的系统级整应用隐藏仍会恢复唯一呈现态', () => {
    expect(windowManagerSource).toContain("window.on('hide'");
    expect(windowManagerSource).toContain('app.isHidden()');
    expect(windowManagerSource).toContain('app.show();');
    expect(windowManagerSource).toContain('this.applySurfacePresentation();');
  });

  it('胶囊与采音 Renderer 的主帧加载失败与异常退出都走封顶退避恢复', () => {
    const recovery = surfaceRendererLifecycle.slice(
      surfaceRendererLifecycle.indexOf('export function attachSurfaceRendererRecovery('),
    );

    expect(recovery).toContain("'did-fail-load'");
    expect(recovery).toContain('!isMainFrame || errorCode === -3');
    expect(recovery).toContain("'render-process-gone'");
    expect(recovery).toContain("details.reason === 'clean-exit'");
    expect(recovery).toContain('SURFACE_RENDERER_RETRY_BACKOFF_MS.length');
    expect(recovery).toContain('window.webContents.reload();');
    expect(recovery).toContain("'did-finish-load'");
    expect(recovery).toContain("eventName: 'desktop.surface.renderer.recovered'");
    expect(recovery).toContain('clearTimeout(recovery.timer)');

    const create = windowManagerSource.slice(
      windowManagerSource.indexOf('private create('),
      windowManagerSource.indexOf('\n}\n\nexport const windowManager'),
    );

    expect(create).toContain("if (key === 'capsule' || key === 'audio') {");
    expect(create.indexOf('attachSurfaceRendererRecovery(key, window);')).toBeLessThan(
      create.indexOf('void window.loadURL'),
    );
  });

  it('浮层的显示调用只存在于呈现态收敛器内', () => {
    // If the intentions are scattered across various command methods, the visibility and concealment will again degenerate into the need to maintain correct side effects point by point.
    // The native `showInactive` function is kept in the helper module, so that the Windows level can be converged immediately after display.
    const surfaceShows = [...windowManagerSource.matchAll(/\.showInactive\(\)/g)].length;
    const inactiveHelper = windowManagerSource.slice(
      windowManagerSource.indexOf('function showSurfaceInactive('),
      windowManagerSource.indexOf('function preloadPath('),
    );
    const apply = method('private applySurfacePresentation');
    const inHelper = [...inactiveHelper.matchAll(/\.showInactive\(\)/g)].length;
    const inApply = [...apply.matchAll(/showSurfaceInactive\(/g)].length;
    // Capsule and notification window: Both surfaces are determined to be visible or invisible only at this one location.
    expect(inApply).toBe(2);
    expect(surfaceShows).toBe(inHelper);
    expect(windowManagerSource.match(/showSurfaceInactive\(/g)).toHaveLength(inApply + 1);
  });

  it('Mission Control 专属 API 只在 darwin 分支里执行', () => {
    const calls = [...windowManagerSource.matchAll(/window\.setHiddenInMissionControl\(true\)/g)];

    expect(calls).toHaveLength(1);
    const helper = windowManagerSource.indexOf('private applyAllSpaces(');
    const guard = windowManagerSource.indexOf("if (process.platform !== 'darwin') return;", helper);

    expect(helper).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(helper);
    expect(calls[0]!.index).toBeGreaterThan(guard);
  });
});

/**
 * Drag area.
 *
 * Hub, login, and guidance hide the title text on macOS and retain native controls, while Windows uses the system title bar.
 * The dragging functionality on macOS relies on the `data-drag` we have marked. The issue occurs when this mark is missing, resulting in the “window not being able to be dragged”.
 * Invisible to the naked eye, verified only through structural validation.
 */
describe('窗口拖动区', () => {
  const CUSTOM_DRAG_WINDOWS = ['hub', 'login', 'onboarding'];

  it('每个隐藏标题栏的窗口根组件都标了拖动区', () => {
    const missing = CUSTOM_DRAG_WINDOWS.filter((name) => {
      const directory = path.join(appRoot, `src/renderer/${name}`);
      const sharedShell = readFileSync(
        path.join(appRoot, 'src/renderer/shared/onboarding-shell.tsx'),
        'utf8',
      );
      if (name === 'login' || name === 'onboarding') {
        const entry = readFileSync(
          path.join(directory, name === 'login' ? 'main.tsx' : 'app.tsx'),
          'utf8',
        );
        return !entry.includes('OnboardingShell') || !sharedShell.includes('data-drag');
      }
      return !readdirSync(directory, { recursive: true })
        .filter((entry) => typeof entry === 'string' && entry.endsWith('.tsx'))
        .some((entry) =>
          readFileSync(path.join(directory, entry as string), 'utf8').includes('data-drag'),
        );
    });

    expect(missing).toEqual([]);
  });

  it('登录和引导窗共用原生关闭控件与平台标题栏配置', () => {
    const start = primaryWindowsSource.indexOf('private openEntryWindow(');
    const entryWindow = primaryWindowsSource.slice(start);

    expect(primaryWindowsSource).toContain("this.openEntryWindow('login')");
    expect(primaryWindowsSource).toContain("this.openEntryWindow('onboarding')");
    expect(entryWindow).not.toContain('frame: false');
    expect(entryWindow).toContain('closable: true');
    expect(entryWindow).toContain('minimizable: false');
    expect(entryWindow).toContain('maximizable: false');
    expect(entryWindow).toContain('fullscreenable: false');
    expect(entryWindow).toContain("process.platform === 'darwin'");
    expect(entryWindow).toContain("titleBarStyle: 'hidden'");
    expect(entryWindow).toContain("titleBarStyle: 'default'");
    expect(entryWindow).toContain('trafficLightPosition');
  });

  it('Hub 的拖动带钉在窗口顶部，不随内容滚动', () => {
    const source = readFileSync(path.join(appRoot, 'src/renderer/hub/main.tsx'), 'utf8');
    const strip = /data-drag[^/]*?className="([^"]*)"/.exec(source)?.[1] ?? '';

    expect(strip).toContain('absolute');
    expect(strip).toContain('top-0');
  });

  it('Hub 顶部的拖动带与标题栏留白只属于 macOS；Windows 系统标题栏下不再叠一截空白', () => {
    const source = readFileSync(path.join(appRoot, 'src/renderer/hub/main.tsx'), 'utf8');

    expect(source).toContain("const ownsTitleBar = bridge().app.getPlatform() === 'darwin';");
    expect(source).toContain('{ownsTitleBar ? <div data-drag className="absolute');
    expect(source).toContain("${ownsTitleBar ? 'pt-[72px]' : 'pt-5'}");
    // The main area scrolls from 52px on macOS, and from the upper edge of the window on Windows, without overlapping the blank space.
    expect(source).toContain("${ownsTitleBar ? 'mt-[52px]' : ''}");
    expect(source).toContain('h-[52px]');
  });

  it('拖动带压在页面之上、弹窗之下——弹窗开着时不该还能拖窗口', () => {
    const source = readFileSync(path.join(appRoot, 'src/renderer/hub/main.tsx'), 'utf8');
    const dialog = readFileSync(path.join(appRoot, 'src/renderer/hub/settings/dialog.tsx'), 'utf8');
    const modal = readFileSync(path.join(appRoot, 'src/renderer/shared/modal.tsx'), 'utf8');
    const stripZ = Number(/data-drag[^/]*?z-(\d+)/.exec(source)?.[1] ?? '0');

    expect(stripZ).toBeGreaterThan(0);
    // The mask of the HeroUI pop-up is at a higher overlay level than React Aria's drag zone, but the drag area in Electron does not consider layering.
    // The mask must explicitly be marked as no-drag, and the large pop-up and all in-place pop-ups share this set of mask properties.
    expect(modal).toContain(
      "export const MODAL_BACKDROP_PROPS = { 'data-no-drag': true } as const;",
    );
    expect(dialog).toContain('<Modal.Backdrop\n      {...MODAL_BACKDROP_PROPS}');
  });
});

/**
 * Pop-up security margin.
 *
 * The macOS traffic light is within the renderer. If the pop-up window is still centered like a regular web page, it will be displayed below the system controls.
 * It is necessary to share the same viewport container for the large pop-up and all the local pop-ups to avoid fixing only one side.
 */
describe('弹窗安全边距', () => {
  const modalSource = readFileSync(path.join(appRoot, 'src/renderer/shared/modal.tsx'), 'utf8');
  const settingsDialogSource = readFileSync(
    path.join(appRoot, 'src/renderer/hub/settings/dialog.tsx'),
    'utf8',
  );

  it('macOS 为 52px 标题栏和系统控件留出顶部空间', () => {
    expect(modalSource).toContain("'px-6 pt-16 pb-6'");
    expect(modalSource).toContain(": 'p-6'");
  });

  it('设置大弹窗复用统一视口边距，不另写一套', () => {
    expect(settingsDialogSource).toContain('className={`${modalViewportPadding()}');
    expect(settingsDialogSource).not.toMatch(/pt-16|'p-6'/u);
  });
});
