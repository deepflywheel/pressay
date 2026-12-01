import { APP_VERSION } from '../app-version.js';
import { EventEmitter } from 'node:events';
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { autoUpdater as nativeAutoUpdater } from 'electron';
import electronUpdater from 'electron-updater';

import { getRuntimeProfile } from '../runtime/runtime-profile.js';
import { logger } from '../diagnostics/logger.js';
import { prewarmPreparedMacUpdate, usesNativeMacUpdateReadiness } from './mac-update-readiness.js';
import { windowManager } from '../windows/window-manager.js';

/**
 * Application update.
 *
 * A tool that runs in the background fears staying in an outdated version: users won't actively check for updates.
 * Issues such as malfunctioning shortcuts and poor recognition are often already fixed in the new version.
 * Therefore, here the silent check and silent download are enabled by default, and the user will only be disturbed once **the download is completed**.
 *
 * But it does not automatically restart. Voice input may be in use at any time.
 * Restarting the application in the background will make the text the user is currently speaking disappear.
 */

const { autoUpdater } = electronUpdater;
// The default output is to console: The production Main does not output to stdio.
// The inherited pipe break will also cause `console.info` to throw an EPIPE. The updated diagnostics only trigger the following Devlog events.
autoUpdater.logger = null;

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'installing'
  | 'up-to-date'
  | 'error';

export interface UpdateState {
  readonly status: UpdateStatus;
  readonly currentVersion: string;
  readonly latestVersion: string | null;
  /** 0–100, only meaningful during the downloading phase. */
  readonly percent: number;
  readonly message: string | null;
}

/**
 * Ensure that the description of "application automatically reopens after closing" is actually displayed on the screen.
 *
 * The ShipIt for macOS will verify and replace the entire bundle after the main application exits, during this time there are no application windows open.
 * If it disappears immediately after clicking, users may easily assume that the restart failed and manually open the older version; once the older version is restarted,
 * ShipIt will cancel the installation with the status "App Still Running".
 */
const INSTALL_NOTICE_DELAY_MS = 3_000;
/** Elegant exit with hard timeout. A native module getting stuck should not be a reason for users not to upgrade. */
const GRACEFUL_SHUTDOWN_TIMEOUT_MS = 10_000;
/** electron-builder: The cache directory name derived from the package name; the value in `app-update.yml` takes precedence. */
const DEFAULT_UPDATER_CACHE_DIR_NAME = '@pressaydesktop-updater';

type UpdaterOperation = 'checkForUpdates' | 'downloadUpdate' | 'quitAndInstall';

/** E2E only observes real updater boundary calls; the production/development environment always ignores this environment variable. */
function recordUpdaterOperation(operation: UpdaterOperation): void {
  if (getRuntimeProfile().kind !== 'e2e') return;
  const journal = process.env['PRESSAY_UPDATE_JOURNAL'];
  if (!journal) return;
  appendFileSync(journal, `${JSON.stringify({ operation, at: Date.now() })}\n`, 'utf8');
}

/**
 * Download cache directory for electron-updater (storage as a third-party library location):
 * macOS `~/Library/Caches/<updaterCacheDirName>`，Windows `%LOCALAPPDATA%\<updaterCacheDirName>`。
 * The directory name comes from the `app-update.yml` packaged in resources; the updater does not expose this path itself, so it is calculated according to the same rule.
 */
export function updaterCacheDirectory(
  options: {
    readonly platform?: NodeJS.Platform;
    readonly resourcesPath?: string;
    readonly home?: string;
    readonly localAppData?: string | undefined;
  } = {},
): string {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const base =
    platform === 'win32'
      ? (options.localAppData ?? process.env['LOCALAPPDATA'] ?? path.join(home, 'AppData', 'Local'))
      : platform === 'darwin'
        ? path.join(home, 'Library', 'Caches')
        : path.join(home, '.cache');
  return path.join(base, updaterCacheDirName(options.resourcesPath ?? process.resourcesPath));
}

function updaterCacheDirName(resourcesPath: string): string {
  try {
    const config = readFileSync(path.join(resourcesPath, 'app-update.yml'), 'utf8');
    const match = /^updaterCacheDirName:\s*['"]?([^'"\n]+)['"]?\s*$/mu.exec(config);
    if (match?.[1]) return match[1].trim();
  } catch {
    // Unpacked (dev-app-update.yml) or unreadable: Default name.
  }
  return DEFAULT_UPDATER_CACHE_DIR_NAME;
}

/**
 * Delete the download cache. It will be called when the new version is started after installation—at this point, the installer has used up this download.
 * The failed download is also cleared before the next check, so there is no installation package left on the disk that may expire at any time.
 */
export function clearUpdaterCache(directory: string = updaterCacheDirectory()): void {
  try {
    if (existsSync(directory)) rmSync(directory, { recursive: true, force: true });
  } catch {
    // Clean up by doing your best.
  }
}
export class UpdateService extends EventEmitter {
  /** Injection instead of direct call: Unit tests should not access the actual user cache directory. */
  constructor(private readonly clearDownloadCache: () => void = clearUpdaterCache) {
    super();
  }

  private state: UpdateState = {
    status: 'idle',
    currentVersion: APP_VERSION,
    latestVersion: null,
    percent: 0,
    message: null,
  };
  private checking = false;
  private downloading = false;
  private dialogOpen = false;
  private policyRequiresUpdate = false;
  private readyVersion: string | null = null;
  private pendingMacVersion: string | null = null;
  private preparingMacUpdate = false;
  private readonly handleNativeMacUpdateDownloaded = (): void => {
    void this.prepareNativeMacUpdate();
  };

  current(): UpdateState {
    return this.state;
  }

  private setState(patch: Partial<UpdateState>): void {
    this.state = { ...this.state, ...patch };
    windowManager.broadcast('updates:changed', this.state);
    this.emit('changed', this.state);
  }

  start(): void {
    // In the development state, there are no available update sources, and running it only results in a bunch of error logs.
    if (!getRuntimeProfile().allowsUpdater) return;
    // No stagingPercentage: No grayscale deployment, so the updater will not generate `.updaterId` device identifiers.
    // Manual control of download timing: Silent downloads are acceptable, but it is necessary to know if there are any updates and the extent of them.
    autoUpdater.autoDownload = false;
    autoUpdater.autoRunAppAfterInstall = true;
    // Reinstall upon exit. It's the norm that users never click "Restart" — a permanent menu item that is only exited once every few weeks.
    // And that exit was precisely the only moment of installation that wouldn't disturb anyone.
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowDowngrade = false;

    if (usesNativeMacUpdateReadiness()) {
      nativeAutoUpdater.on('update-downloaded', this.handleNativeMacUpdateDownloaded);
    }

    autoUpdater.on('checking-for-update', () => {
      logger.log('update', '开始检查');
      // When querying subsequent versions, retain the prepared installation entry and reminders, without temporarily removing them.
      if (!this.readyVersion) this.setState({ status: 'checking', message: null });
    });

    autoUpdater.on('update-available', (info) => {
      logger.log('update', `发现版本 ${info.version}`);
      if (this.state.status === 'installing') return;
      if (this.readyVersion === info.version) return;
      this.readyVersion = null;
      this.pendingMacVersion = null;
      this.downloading = true;
      this.setState({
        status: 'available',
        latestVersion: info.version,
        percent: 0,
        message: null,
      });
      // Download directly when there is an update. Avoid waiting for a prompt after downloading. It's unnecessary to let users wait for a "check" and then another "download".
      recordUpdaterOperation('downloadUpdate');
      void autoUpdater
        .downloadUpdate()
        .catch((error: unknown) => this.fail(error))
        .finally(() => {
          this.downloading = false;
        });
    });

    autoUpdater.on('update-not-available', () => {
      logger.log('update', '当前已是最新版本');
      if (this.readyVersion) return;
      this.pendingMacVersion = null;
      this.setState({
        status: this.policyRequiresUpdate ? 'error' : 'up-to-date',
        latestVersion: null,
        message: null,
      });
    });

    autoUpdater.on('download-progress', (progress) =>
      this.setState({
        status: 'downloading',
        percent: Math.round(progress.percent),
      }),
    );

    autoUpdater.on('update-downloaded', (info) => {
      if (usesNativeMacUpdateReadiness()) {
        this.pendingMacVersion = info.version;
        logger.log('update', `版本 ${info.version} 已下载，等待 macOS 完成安装准备`);
        return;
      }
      this.markReady(info.version);
    });

    autoUpdater.on('error', (error) => this.fail(error));
  }

  stop(): void {
    this.dialogOpen = false;
    if (usesNativeMacUpdateReadiness()) {
      nativeAutoUpdater.removeListener('update-downloaded', this.handleNativeMacUpdateDownloaded);
    }
  }

  /** The lifecycle of pop-ups is also included in the update service: enable immediate checking, disable only silencing check suppression. */
  setDialogOpen(open: boolean): Promise<UpdateState> {
    this.dialogOpen = open;
    return open ? this.check() : Promise.resolve(this.state);
  }

  private policyCheck?: (
    silent: boolean,
  ) => Promise<'supported' | 'deprecated' | 'unsupported' | null>;
  setPolicyCheck(check: NonNullable<UpdateService['policyCheck']>): void {
    this.policyCheck = check;
  }

  checkSilently(): Promise<UpdateState> {
    return this.check(true);
  }

  /** All events share a manual entry point; only one ongoing link is retained during inspection and download. */
  async check(silent = false): Promise<UpdateState> {
    if (!getRuntimeProfile().allowsUpdater) {
      if (!silent) this.setState({ status: 'up-to-date', message: '当前运行身份不检查正式版更新' });
      return this.state;
    }
    if (silent && this.dialogOpen) return this.state;
    if (
      this.checking ||
      this.downloading ||
      this.pendingMacVersion ||
      this.state.status === 'downloading' ||
      this.state.status === 'installing'
    ) {
      return this.state;
    }
    // The downloaded and pending installation still reads the feed and access policies. It is not possible to pin long-term users to a single cache.
    if (this.policyCheck) {
      const status = await this.policyCheck(silent);
      this.policyRequiresUpdate = status === 'unsupported';
      if (!status || status === 'supported') {
        if (this.dialogOpen && this.readyVersion) {
          void this.install();
          return this.state;
        }
        if (!silent && !this.readyVersion)
          this.setState({ status: status ? 'up-to-date' : 'error', message: null });
        return this.state;
      }
      if (this.checking || this.downloading || this.pendingMacVersion) return this.state;
    }
    return this.checkAfterPolicy(silent);
  }

  async checkAfterPolicy(
    silent: boolean,
    required = this.policyRequiresUpdate,
  ): Promise<UpdateState> {
    this.policyRequiresUpdate = required;
    if (
      this.state.status === 'installing' ||
      this.checking ||
      this.downloading ||
      this.pendingMacVersion
    )
      return this.state;
    if (this.dialogOpen && this.readyVersion) {
      void this.install();
      return this.state;
    }
    if (silent && this.readyVersion) this.emit('reminder-eligible', this.state);
    if (!getRuntimeProfile().allowsUpdater) return this.state;
    // Failed or expired old downloads will be deleted before the next check; ongoing downloads are protected by the above gate.
    // The ready cache is still used by the installer; the new feed check should not delete it.
    if (!this.readyVersion) this.clearDownloadCache();

    this.checking = true;
    try {
      recordUpdaterOperation('checkForUpdates');
      await autoUpdater.checkForUpdates();
    } catch (error) {
      this.fail(error);
    } finally {
      this.checking = false;
    }
    return this.state;
  }

  /**
   * Update and restart. Should only be explicitly triggered by the user.
   *
   * Give the native helper a chance to wrap up: It holds CGEventTap and AX observers.
   * A forced kill will leave a dead listening process in the system for a period of time, and re-registration will fail the next time it is started.
   * But the final step cannot block the upgrade—if one step gets stuck, it will still proceed after 10 seconds.
   */
  async install(): Promise<void> {
    if (this.state.status !== 'downloaded') return;
    const version = this.state.latestVersion ?? '新版本';
    logger.log('update', `用户确认安装 ${version}`);
    this.setState({
      status: 'installing',
      message: '应用关闭后会自动重新打开，请勿手动启动',
    });
    await delay(INSTALL_NOTICE_DELAY_MS);
    await Promise.race([shutdownGracefully(), delay(GRACEFUL_SHUTDOWN_TIMEOUT_MS)]);
    logger.log('update', `交给系统安装器：${version}`);
    // Silent installation, but requires reopening after installation. The old call is (true, false) on Windows.
    // The above indicates a silent installation without forced reopening, which is the opposite of the "restart" that the user just clicked; macOS ignores the parameter.
    recordUpdaterOperation('quitAndInstall');
    autoUpdater.quitAndInstall(true, true);
  }

  private fail(error: unknown): void {
    const rawMessage = error instanceof Error ? error.message : String(error);
    logger.log('update', `失败：${rawMessage}`);
    // The read-only feed query failed, but the prepared installation package remains valid.
    if (this.checking && this.readyVersion && this.state.status === 'downloaded') return;
    this.readyVersion = null;
    this.pendingMacVersion = null;
    this.setState({ status: 'error', message: describeUpdateError(error) });
  }

  private markReady(version: string): void {
    this.readyVersion = version;
    logger.log('update', `版本 ${version} 已完成安装准备`);
    this.setState({
      status: 'downloaded',
      latestVersion: version,
      percent: 100,
    });
    if (this.dialogOpen) void this.install();
  }

  private async prepareNativeMacUpdate(): Promise<void> {
    const version = this.pendingMacVersion;
    if (!version || this.preparingMacUpdate) return;
    this.preparingMacUpdate = true;

    try {
      const result = await prewarmPreparedMacUpdate(getRuntimeProfile().identifier);
      logger.log(
        'update',
        result === 'scanned'
          ? `版本 ${version} 已通过 Gatekeeper 预扫描`
          : `当前 macOS 不支持 gktool，版本 ${version} 使用 Squirrel 签名校验`,
      );
      if (this.pendingMacVersion === version) {
        this.pendingMacVersion = null;
        this.markReady(version);
      }
    } catch (error) {
      this.pendingMacVersion = null;
      this.fail(error);
    } finally {
      this.preparingMacUpdate = false;
    }
  }
}

/**
 * Fix the original error in electron-updater.
 * The original message mostly consists of internal terms related to HTTP status codes or signature verification.
 */
function describeUpdateError(error: unknown): string {
  switch (updateErrorReason(error)) {
    case 'app_still_running':
      return '安装未完成，请退出 Pressay 并等待它自动重新打开';
    case 'network':
      return '网络不通，稍后会自动重试';
    case 'signature':
      return '更新包签名校验失败，请从官网重新下载';
    case 'feed_missing':
      return '暂时查不到更新信息';
    default:
      return '检查更新失败，稍后会自动重试';
  }
}

type UpdateErrorReason = 'app_still_running' | 'network' | 'signature' | 'feed_missing' | 'unknown';

function updateErrorReason(error: unknown): UpdateErrorReason {
  const message = error instanceof Error ? error.message : String(error);
  if (/App Still Running/i.test(message)) return 'app_still_running';
  if (/ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|network/i.test(message)) {
    return 'network';
  }
  if (/code signature/i.test(message)) return 'signature';
  if (/404|Cannot find/i.test(message)) return 'feed_missing';
  return 'unknown';
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function shutdownGracefully(): Promise<void> {
  try {
    const { nativeHelper } = await import('../system/native-helper.js');
    nativeHelper.stop();
  } catch {
    // The native process may no longer exist, but this does not affect the upgrade.
  }
}

export const updateService = new UpdateService();
