import { runtimeArtifacts, runtimeSource } from '../runtime/desktop-artifacts.js';
import { DICTATION_CONTEXT_SCHEMA, type DictationContext } from '@pressay/contracts';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { getRuntimeProfile, isHostNeutralRuntime } from '../runtime/runtime-profile.js';

import { parseKeyMonitorStatus } from './key-monitor-diagnostics.js';

/**
 * Source code package root, located at the bundle itself, rather than the app path of Electron.
 *
 * The outputs of the three profiles are located in dist / dist-dev / dist-e2e. When starting, the explicit entry of this profile is used.
 * Therefore, the app path reported by Electron points to the product directory, not the root of the package—native/ and fake-helper
 * All are in the source code tree. If you follow the product directory, you won't find them. The symptom is "permission unavailable" rather than "file missing".
 * The rendering layer entrance is already parsed using the same self-anchoring method, as shown in window-manager.ts's rendererRoot.
 */

/**
 * Native helper process encapsulation.
 *
 * The helper automatically restarts when it crashes or is killed by the system (with a backoff mechanism), as it is responsible for global button handling.
 * When it dies, the user's shortcut does not respond at all, and there is no error message.
 * This is one of the most difficult types of faults to troubleshoot for this type of product, so the recovery must be automatic.
 */

interface PendingRequest {
  resolve(data: Record<string, unknown>): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
  inserting: boolean;
}

const REQUEST_TIMEOUT_MS = 5_000;
/**
 * The injection will wait for the target to read the transfer text before returning the result. The helper will wait up to 3 seconds (TextInjector.readTimeout).
 * delivery 「Write the path」); here, we leave an additional margin for pre-checking and delivering the secure input field, which must be longer than that.
 */
const INSERT_TEXT_TIMEOUT_MS = 6_000;
const INSERT_REPLY_MARGIN_MS = 250;
const READY_TIMEOUT_MS = 5_000;
const RESTART_BACKOFF_MS = [500, 1_000, 2_000, 5_000, 10_000];

/**
 * The system bar is currently occupying a position at the bottom of a screen.
 *
 * `top` Cannot be simplified into a boolean: When automatically hidden, the system expands the entire strip. The lower edge of the system's usable area is exposed.
 * It's the physical base line. Just knowing that it's there doesn't allow us to calculate where it is. The absence of `top` indicates presence but the quantity cannot be measured geometrically.
 * (Accessibility not authorized), the caller returns to the lower edge of the available area—the entrance should be a bit higher, not hidden in the Dock.
 */
export interface SystemBarOccupancy {
  readonly occupied: boolean;
  readonly top: number | null;
}

function systemBarOccupancy(data: Record<string, unknown>): SystemBarOccupancy {
  const top = data['top'];
  return {
    occupied: data['occupied'] === true,
    top: typeof top === 'number' && Number.isFinite(top) ? top : null,
  };
}

export type PermissionPane = 'accessibility' | 'microphone';
export type TextInsertionReason =
  | 'accessibility_denied'
  | 'target_changed'
  | 'clipboard_protected'
  | 'injection_failed'
  | 'paste_not_consumed'
  | 'helper_error'
  | 'unknown';

/** Observation window input box snapshot; can still return reasons and confirmed identities when unreadable. */
export interface FieldSnapshot {
  readonly readable: boolean;
  readonly reason: string | null;
  readonly focusTargetId: string | null;
  readonly appBundleId: string | null;
  readonly appName: string | null;
  readonly appPid: number | null;
  readonly editable: boolean;
  readonly secure: boolean;
  readonly fullFieldContent: string;
  readonly cursorOffset: number | null;
}

export function parseFieldSnapshot(data: Record<string, unknown>): FieldSnapshot {
  const string = (value: unknown): string | null =>
    typeof value === 'string' && value.length > 0 ? value : null;
  const cursor = data['cursorOffset'];
  return {
    readable: data['readable'] === true,
    reason: string(data['reason']),
    focusTargetId: string(data['focusTargetId']),
    appBundleId: string(data['appBundleId']),
    appName: string(data['appName']),
    appPid:
      typeof data['appPid'] === 'number' && Number.isFinite(data['appPid']) ? data['appPid'] : null,
    editable: data['editable'] === true,
    secure: data['secure'] === true,
    fullFieldContent: typeof data['fullFieldContent'] === 'string' ? data['fullFieldContent'] : '',
    cursorOffset:
      typeof cursor === 'number' && Number.isInteger(cursor) && cursor >= 0 ? cursor : null,
  };
}

export interface TextInsertionResult {
  readonly inserted: boolean;
  readonly reason: TextInsertionReason | null;
  /** The native helper has already put the fallback text on the clipboard. */
  readonly clipboardCopied?: boolean;
  readonly stage?: string;
  readonly waited?: boolean;
  /** Identity of the input box frozen by the native helper before successful pasting; for local learning only. */
  readonly observationTargetId?: string;
  /** Time taken for security input box validation before pressing the button. */
  readonly precheckMs?: number;
  /** Wait for the paste key to be sent to the target to retrieve the transferred text; if the timeout occurs, wait until the upper limit is reached. */
  readonly readWaitMs?: number;
  /** Process name for fetching and processing the main text (only recognized by Windows): Reading the signal only proves that someone has read it; it is necessary to distinguish whether it is the target. */
  readonly readerApp?: string;
  /** Rejected bypass reader (Windows only): Such as WSLg's msrdc, which intercepts the target before it can retrieve the intermediate text. */
  readonly skippedReaderApp?: string;
  /** Number of failed deliveries (only for Windows): The text was not delivered because the recipient's session has ended; it will need to retry. */
  readonly renderFailures?: number;
  /** Last failed Win32 error code submitted (only for Windows), such as 1418 ERROR_CLIPBOARD_NOT_OPEN. */
  readonly renderError?: number;
}

export interface NativeKeyTiming {
  readonly atTicks: number;
  readonly clockId: string;
}

export class NativeHelper extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private nextRequestId = 1;
  private insertionGeneration = 0;
  private readonly pending = new Map<string, PendingRequest>();
  private restartAttempts = 0;
  private stopping = false;
  private ready = false;
  private readyPromise: Promise<void> | null = null;
  private resolveReady: (() => void) | null = null;
  private rejectReady: ((error: Error) => void) | null = null;
  private readyTimer: NodeJS.Timeout | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private restartInFlight: Promise<void> | null = null;
  private currentHostInputFocused = false;

  /** Host testing and local diagnostics can specify startup specifications; application runtime is determined by the Profile. */
  constructor(private readonly launchOverride: HelperLaunch | null = null) {
    super();
  }

  start(): Promise<void> {
    if (this.stopping) return Promise.reject(new Error('原生 helper 已停止'));
    if (this.child && this.readyPromise) return this.readyPromise;

    const launch = this.launchOverride ?? resolveHelperLaunch();
    if (!existsSync(launch.entry)) {
      const error = new Error(`原生 helper 不存在：${launch.entry}`);
      this.emit('unavailable', error);
      return Promise.reject(error);
    }

    const child = spawn(launch.command, [...launch.args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(launch.env ? { env: launch.env } : {}),
    });
    this.child = child;
    this.buffer = '';
    this.ready = false;
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.readyTimer = setTimeout(() => {
      if (this.child !== child || this.ready) return;
      const error = new Error('原生 helper 启动超时');
      this.rejectCurrentReady(error);
      this.emit('unavailable', error);
      child.kill();
    }, READY_TIMEOUT_MS);

    child.stdout.on('data', (chunk: Buffer) => {
      if (this.child === child) this.consume(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (this.child === child) this.emit('log', chunk.toString().trim());
    });
    child.on('exit', () => {
      if (this.child !== child) return;
      this.child = null;
      this.ready = false;
      this.updateHostInputFocused(false);
      this.rejectCurrentReady(new Error('原生 helper 已退出'));
      this.rejectAllPending(new Error('原生 helper 已退出'));
      if (!this.stopping) this.scheduleRestart();
    });
    child.on('error', (error) => {
      if (this.child !== child) return;
      this.rejectCurrentReady(error);
      this.emit('unavailable', error);
    });

    return this.readyPromise;
  }

  stop(): void {
    this.stopping = true;
    this.suspend();
  }

  /** Pause exclusive resources across profiles, but retain the ability to resume later. */
  suspend(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = null;
    const child = this.child;
    this.child = null;
    this.ready = false;
    this.updateHostInputFocused(false);
    this.rejectCurrentReady(new Error('原生 helper 已暂停'));
    this.rejectAllPending(new Error('原生 helper 已暂停'));
    child?.kill();
  }

  /**
   * Recreate the helper process.
   *
   * macOS may cache the conclusion of "non-accessibility authorization" throughout the process lifecycle: system settings
   * The switch is already turned on, and the old process will still return false. It's useless to recheck the same process; you must switch to another process.
   */
  restart(): Promise<void> {
    if (this.stopping) return Promise.resolve();
    if (this.restartInFlight) return this.restartInFlight;

    const restarting = (async () => {
      const previous = this.child;
      this.child = null;
      this.ready = false;
      this.updateHostInputFocused(false);
      this.rejectCurrentReady(new Error('原生 helper 正在刷新'));
      if (previous) {
        previous.removeAllListeners('exit');
        previous.removeAllListeners('error');
        previous.stdout.removeAllListeners('data');
        previous.stderr.removeAllListeners('data');
        previous.kill();
      }
      this.rejectAllPending(new Error('原生 helper 正在刷新'));
      this.buffer = '';
      await this.start();
      this.emit('restarted');
    })();
    this.restartInFlight = restarting.finally(() => {
      this.restartInFlight = null;
    });
    return this.restartInFlight;
  }

  get isRunning(): boolean {
    return this.child !== null && this.ready;
  }

  get hostInputFocused(): boolean {
    return this.currentHostInputFocused;
  }

  private scheduleRestart(): void {
    if (this.restartTimer) return;
    const delay =
      RESTART_BACKOFF_MS[Math.min(this.restartAttempts, RESTART_BACKOFF_MS.length - 1)] ?? 10_000;
    this.restartAttempts += 1;
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      if (!this.stopping) {
        void this.start()
          .then(() => this.emit('restarted'))
          .catch(() => undefined);
      }
    }, delay);
  }

  private consume(chunk: Buffer): void {
    this.buffer += chunk.toString();
    let newlineIndex = this.buffer.indexOf('\n');
    while (newlineIndex >= 0) {
      const line = this.buffer.slice(0, newlineIndex).trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line) this.handleLine(line);
      newlineIndex = this.buffer.indexOf('\n');
    }
  }

  private handleLine(line: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = message['type'];
    if (type === 'hello') {
      if (!this.ready) {
        this.ready = true;
        this.restartAttempts = 0;
        if (this.readyTimer) clearTimeout(this.readyTimer);
        this.readyTimer = null;
        this.resolveReady?.();
        this.resolveReady = null;
        this.rejectReady = null;
        this.emit('ready', Number(message['pid'] ?? 0));
      }
      return;
    }

    if (type === 'result') {
      const id = String(message['id'] ?? '');
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      if (message['ok'] === true) {
        pending.resolve((message['data'] as Record<string, unknown>) ?? {});
      } else {
        pending.reject(new Error(String(message['error'] ?? 'unknown_error')));
      }
      return;
    }

    if (type === 'keys') {
      this.emit('keys', (message['pressed'] as string[]) ?? [], {
        atTicks: Number(message['at'] ?? 0),
        clockId: String(message['clockId'] ?? 'unknown'),
      } satisfies NativeKeyTiming);
      return;
    }

    if (type === 'key-monitor') {
      this.emit('monitor-state', parseKeyMonitorStatus(message));
      return;
    }

    if (type === 'host-input-focus') {
      this.updateHostInputFocused(message['hostInputFocused'] === true);
      return;
    }

    if (type === 'system-bar') {
      // The native layer only pushes once when the conclusion is flipped; no repetition is allowed here, and the repeated conclusions are self-converged by the consumer.
      this.emit('system-bar', systemBarOccupancy(message));
      return;
    }

    if (type === 'log') {
      this.emit('log', String(message['message']));
    }
  }

  private updateHostInputFocused(focused: boolean): void {
    if (focused === this.currentHostInputFocused) return;
    this.currentHostInputFocused = focused;
    this.emit('host-input-focus', focused);
  }

  private rejectAllPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private rejectCurrentReady(error: Error): void {
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = null;
    this.rejectReady?.(error);
    this.resolveReady = null;
    this.rejectReady = null;
    this.readyPromise = null;
  }

  private async request(
    cmd: string,
    payload: Record<string, unknown> = {},
    timeoutMs = REQUEST_TIMEOUT_MS,
  ): Promise<Record<string, unknown>> {
    const generation = this.insertionGeneration;
    await this.start();
    if (cmd === 'insert-text' && generation !== this.insertionGeneration)
      return { inserted: false, reason: 'clipboard_protected' };
    const child = this.child;
    if (!child || !this.ready) throw new Error('原生 helper 未就绪');

    const id = String(this.nextRequestId++);
    return new Promise((resolve, reject) => {
      // Start both clocks after the handshake. Leave time for the helper to report its decision.
      const deadlineMs =
        cmd === 'insert-text' ? Date.now() + timeoutMs - INSERT_REPLY_MARGIN_MS : undefined;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // The helper may still be reading the original clipboard. Never race it with a second write.
        if (deadlineMs !== undefined)
          return resolve({ inserted: false, reason: 'clipboard_protected' });
        reject(new Error(`原生 helper 调用超时：${cmd}`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer, inserting: cmd === 'insert-text' });
      child.stdin.write(`${JSON.stringify({ id, cmd, ...payload, deadlineMs })}\n`);
    });
  }

  /* External Capabilities ------------------------------ */

  async permissions(): Promise<{
    accessibility: boolean;
    microphone: 'granted' | 'denied' | 'restricted' | 'not-determined';
    keyMonitorRunning: boolean;
  }> {
    const data = await this.request('permissions');
    return {
      accessibility: Boolean(data['accessibility']),
      microphone: (data['microphone'] as 'granted') ?? 'not-determined',
      keyMonitorRunning: Boolean(data['keyMonitorRunning']),
    };
  }

  async requestAccessibility(): Promise<boolean> {
    const data = await this.request('request-accessibility');
    return Boolean(data['accessibility']);
  }

  async requestMicrophone(): Promise<string> {
    const data = await this.request('request-microphone');
    return String(data['microphone'] ?? 'not-determined');
  }

  async openPrivacySettings(pane: PermissionPane): Promise<void> {
    await this.request('open-privacy-settings', {
      pane: pane === 'accessibility' ? 'Privacy_Accessibility' : 'Privacy_Microphone',
    });
  }

  async startKeyMonitor(): Promise<boolean> {
    const data = await this.request('watch-keys');
    return Boolean(data['running']);
  }

  async stopKeyMonitor(): Promise<void> {
    await this.request('stop-keys');
  }

  /** Call after system sleep or unlock to clear potential stuck button states. */
  async resetKeys(): Promise<void> {
    await this.request('reset-keys').catch(() => undefined);
  }

  /**
   * Identify which buttons in the native layer belong to Pressay.
   * Physical candidate isolation is used for both ends; Windows also requires saving and replaying prefix keys that have not formed a combination.
   */
  async configureKeyMonitor(capturedBindings: readonly (readonly string[])[]): Promise<void> {
    await this.request('configure-key-monitor', { capturedBindings });
  }

  async setKeyCaptureMode(enabled: boolean): Promise<void> {
    await this.request('set-key-capture-mode', { enabled });
  }

  async checkKeyBinding(
    binding: readonly string[],
  ): Promise<{ checked: boolean; available: boolean }> {
    const data = await this.request('check-key-binding', { binding });
    return { checked: Boolean(data['checked']), available: Boolean(data['available']) };
  }

  async captureClock(): Promise<NativeKeyTiming> {
    const { atTicks, clockId } = await this.request('capture-clock', {}, 1_000);
    if (typeof atTicks !== 'number' || !Number.isFinite(atTicks) || typeof clockId !== 'string')
      throw new Error('Missing capture clock');
    return { atTicks, clockId };
  }

  cancelInsertion(): void {
    this.insertionGeneration++;
    if (!this.child?.stdin.writable) return;
    for (const [id, request] of this.pending) {
      if (request.inserting)
        this.child.stdin.write(`${JSON.stringify({ id, cmd: 'cancel-insert' })}\n`);
    }
  }

  async insertText(
    text: string,
    {
      expectedTargetId,
      expectedWindowId,
      expectedAppPid,
      requireEmptySelection,
      expectedSelection,
      captureObservationTarget,
    }: {
      expectedTargetId?: string;
      expectedWindowId?: string;
      expectedAppPid?: number;
      requireEmptySelection?: boolean;
      expectedSelection?: string;
      captureObservationTarget?: boolean;
    } = {},
  ): Promise<TextInsertionResult> {
    try {
      const data = await this.request(
        'insert-text',
        {
          text,
          ...(expectedTargetId ? { expectedTargetId } : {}),
          ...(expectedAppPid ? { expectedAppPid } : {}),
          ...(expectedWindowId ? { expectedWindowId } : {}),
          ...(requireEmptySelection ? { requireEmptySelection: true } : {}),
          ...(expectedSelection === undefined ? {} : { expectedSelection }),
          ...(captureObservationTarget ? { captureObservationTarget: true } : {}),
        },
        INSERT_TEXT_TIMEOUT_MS,
      );
      const inserted = Boolean(data['inserted']);
      const reason = inserted ? null : insertionReason(data['reason']);
      const observationTargetId = data['observationTargetId'];
      const precheckMs = data['precheckMs'];
      const readWaitMs = data['readWaitMs'];
      const readerApp = data['readerApp'];
      const skippedReaderApp = data['skippedReaderApp'];
      const renderFailures = data['renderFailures'];
      const renderError = data['renderError'];
      return {
        inserted,
        reason,
        ...(typeof data['stage'] === 'string' ? { stage: data['stage'] } : {}),
        ...(data['waited'] === true ? { waited: true } : {}),
        ...(reason === 'paste_not_consumed' && data['clipboardCopied'] === true
          ? { clipboardCopied: true }
          : {}),
        ...(inserted && typeof observationTargetId === 'string' && observationTargetId
          ? { observationTargetId }
          : {}),
        ...(typeof precheckMs === 'number' && Number.isFinite(precheckMs) ? { precheckMs } : {}),
        ...(typeof readWaitMs === 'number' && Number.isFinite(readWaitMs) ? { readWaitMs } : {}),
        ...(typeof readerApp === 'string' && readerApp ? { readerApp } : {}),
        ...(typeof skippedReaderApp === 'string' && skippedReaderApp ? { skippedReaderApp } : {}),
        ...(typeof renderFailures === 'number' &&
        Number.isInteger(renderFailures) &&
        renderFailures > 0
          ? { renderFailures }
          : {}),
        ...(typeof renderError === 'number' && Number.isInteger(renderError)
          ? { renderError }
          : {}),
      };
    } catch {
      return { inserted: false, reason: 'helper_error' };
    }
  }

  /**
   * Deliver metadata snapshot: front-end application/window identification, presence of focus controls, editability, secure input fields.
   * This path does not read control text; the selection, spoken context, and post-writing observation are read by their respective methods.
   */
  async focusContext(): Promise<Record<string, unknown>> {
    try {
      return await this.request('context');
    } catch {
      return {};
    }
  }

  /**
   * `T_press` The selected text at that moment: only the read-only selection itself, read once.
   * If it cannot be read, is empty, or the helper is unavailable, it converges to null. The cost of guessing a constituency is to write the instruction as the main text in the target.
   */
  async selectedText(): Promise<string | null> {
    return (await this.selectionSnapshot()).text;
  }

  /**
   * Electoral Snapshot along with "Why Not": Reasons provided by helper when unavailable (Auxiliary function not authorized, system security input,
   * Only an explicit empty result permits command insertion.
   */
  async selectionSnapshot(): Promise<{
    text: string | null;
    reason: string | null;
    /** AX role of the focus control when not readable (structured metadata, not main text). */
    role: string | null;
    axStatus: number | null;
  }> {
    try {
      const data = await this.request('selection');
      const text = data['selectedText'];
      if (typeof text === 'string' && text.length > 0)
        return { text, reason: null, role: null, axStatus: null };
      const reason = data['reason'];
      const role = data['role'];
      const axStatus = data['axStatus'];
      return {
        text: null,
        reason: typeof reason === 'string' && reason ? reason : 'attribute_unavailable',
        role: typeof role === 'string' && role ? role : null,
        axStatus: typeof axStatus === 'number' && Number.isFinite(axStatus) ? axStatus : null,
      };
    } catch {
      return { text: null, reason: 'helper_error', role: null, axStatus: null };
    }
  }

  /** A single reading of the spoken context; any timeout, change in target, or structural errors are considered absent. */
  async dictationContext(
    phase: 'input' | 'visible' | 'related',
    expectedTargetId: string,
  ): Promise<DictationContext | null> {
    if (!expectedTargetId) return null;
    try {
      const data = await this.request('dictation-context', { phase, expectedTargetId }, 500);
      if (data['focusTargetId'] !== expectedTargetId) return null;
      const parsed = DICTATION_CONTEXT_SCHEMA.safeParse(data['context']);
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  /** Read the bounded snapshot of the specified input box; the native helper checks the focus identity before sampling. */
  async fieldContext(expectedTargetId: string): Promise<FieldSnapshot | null> {
    if (!expectedTargetId) return null;
    try {
      return parseFieldSnapshot(await this.request('field-context', { expectedTargetId }));
    } catch {
      return null;
    }
  }

  /** Report the Enter key press only when the observation window is open; stop when the window ends (data pending sentinel boundary). */
  async setReturnObservation(enabled: boolean): Promise<void> {
    await this.request('set-return-observation', { enabled }).catch(() => undefined);
  }

  /**
   * Anchor window geometry: `pid` Search for frozen targets, default search for foreground applications
   * `excludePid` Exclude Pressay itself. If it cannot be found, then it cannot be found—anchor points are unresolvable.
   * Stay in place, so any failures (including when the helper is unavailable) converge to `found: false`.
   */
  async anchorBounds(query: {
    pid?: number;
    excludePid?: number;
  }): Promise<
    | { found: true; bounds: { x: number; y: number; width: number; height: number } }
    | { found: false }
  > {
    try {
      const data = await this.request('anchor-bounds', {
        ...(query.pid !== undefined ? { pid: query.pid } : {}),
        ...(query.excludePid !== undefined ? { excludePid: query.excludePid } : {}),
      });
      const x = data['x'];
      const y = data['y'];
      const width = data['width'];
      const height = data['height'];
      if (
        data['found'] !== true ||
        typeof x !== 'number' ||
        typeof y !== 'number' ||
        typeof width !== 'number' ||
        typeof height !== 'number'
      ) {
        return { found: false };
      }
      return { found: true, bounds: { x, y, width, height } };
    } catch {
      return { found: false };
    }
  }

  async settingsWindowBounds(guideFocused: boolean): Promise<{
    bounds: Electron.Rectangle;
    active: boolean;
  } | null> {
    const data = await this.request(
      'settings-window-bounds',
      guideFocused ? { guideOwnerPid: process.pid } : {},
    ).catch(() => null);
    if (data?.['found'] !== true) return null;
    const { x, y, width, height, active } = data;
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      typeof width !== 'number' ||
      typeof height !== 'number'
    )
      return null;
    return { bounds: { x, y, width, height }, active: active === true };
  }

  /**
   * The system bar of the subscription screen (macOS Dock / Windows Taskbar) displays the current status and immediately provides the current value.
   *
   * Bottom surface edge: When present, it remains at the upper edge; when absent, it falls below the physical boundary of the display.
   * Only the upper edge can be accessed in the native layer—when it automatically hides, the entire strip is revealed, and the lower edge of the system's usable area is...
   * Physical bottom edge, replacing the system bar that is rising and where it lands.
   *
   * The subsequent flip is actively pushed by the native layer `system-bar` event: The animation is triggered in just a few milliseconds, at the anchor point.
   * The 500ms polling is not fast enough, and since it reads a snapshot of the entire window, it cannot also speed up the process.
   * Duplicate calls are idempotent: re-subscribe after screen change, and the return value serves as the reconciliation conclusion for that session.
   *
   * `display` Use the same coordinate system as `anchorBounds`: macOS uses DIP, while Windows uses physical pixels.
   * If not found, then it is not found: Any failures (including unavailable helper functions) are converged to null, and the caller retains the previous conclusion.
   */
  async watchSystemBar(display: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }): Promise<SystemBarOccupancy | null> {
    try {
      return systemBarOccupancy(await this.request('watch-system-bar', { ...display }));
    } catch {
      return null;
    }
  }
}

/** Launch specifications for the helper process boundary; `entry` is the object for existence check, an executable file or script. */
export interface HelperLaunch {
  readonly command: string;
  readonly args: readonly string[];
  readonly entry: string;
  readonly env?: NodeJS.ProcessEnv;
}

/**
 * Select the helper implementation for this run.
 *
 * This is the only boundary between the product and the host, and thus the only proxy point: the host neutrality is replaced
 * fake-helper: The protocol, handshake, timeout, and restart all proceed as usual through the real link, but no longer reusing resources.
 * Event tap, AX, clipboard, and real injection targets. The dummy and real implementations are tested by the helper contract.
 * Common constraints, see the verification rules.
 */
function resolveHelperLaunch(): HelperLaunch {
  if (isHostNeutralRuntime()) {
    const script = path.join(runtimeSource, 'native', 'fake-helper', 'main.mjs');
    return {
      // Electron binaries run as Node mode: no additional dependencies on the specific node installed on the host.
      command: process.execPath,
      args: [script],
      entry: script,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    };
  }
  const binary = resolveHelperBinaryPath();
  return {
    command: binary,
    args: [],
    entry: binary,
  };
}

/** Helper: executable file name; shared between production and development. */
export function helperBinaryName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'pressay-windows-helper.exe' : 'pressay-mac-helper';
}

/**
 * The relative path segment of the helper product to the desktop artifacts.
 *
 * Export instead of inline: Host contract test case (`tests/host/macos/helper-contract.host.test.ts`) requires the same output.
 * It will drift when copied by itself—in fact, it has drifted before: the test case is considered valid.
 * `native/windows-helper/build/pressay-windows-helper.exe` forgot the runtime section.
 * Thus, the real helper contract on the Windows side never passed the test, and it was the only layer that could pin the dummy back to the real implementation.
 * Windows products are categorized by .NET runtime ID (see `scripts/native-build/build-native-helper.mjs`), while macOS products are not categorized in this way.
 */
export function helperBinaryRelativePath(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): readonly string[] {
  const binary = helperBinaryName(platform);
  if (platform === 'win32') {
    return ['native', 'windows-helper', arch === 'arm64' ? 'win-arm64' : 'win-x64', binary];
  }
  return ['native', 'mac-helper', binary];
}

/**
 * Developed directly using the build artifacts from the desktop; packaged with extraResources.
 * It is more reliable to explicitly write out both paths than to guess the directory structure at runtime.
 */
export function resolveHelperBinaryPath(): string {
  if (getRuntimeProfile().kind === 'production') {
    return path.join(process.resourcesPath, 'native', helperBinaryName());
  }
  return path.join(runtimeArtifacts, ...helperBinaryRelativePath());
}

/** Set the backup flag for a given private directory only; the one-time process does not obtain input, focus, or permission capabilities. */
export function excludeRecordingDirectoryFromBackup(directory: string): void {
  if (process.platform !== 'darwin') return;
  execFileSync(resolveHelperBinaryPath(), ['--exclude-backup', directory], {
    stdio: 'ignore',
    timeout: REQUEST_TIMEOUT_MS,
  });
}

export const nativeHelper = new NativeHelper();

function insertionReason(value: unknown): TextInsertionReason {
  if (
    value === 'accessibility_denied' ||
    value === 'target_changed' ||
    value === 'clipboard_protected' ||
    value === 'injection_failed' ||
    value === 'paste_not_consumed'
  ) {
    return value;
  }
  return 'unknown';
}
