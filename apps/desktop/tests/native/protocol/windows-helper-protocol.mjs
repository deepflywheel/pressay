import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

export function assertProbeTargetReady(context, pid) {
  if (
    !Number.isInteger(pid) ||
    pid <= 0 ||
    context?.appPid !== pid ||
    typeof context.focusTargetId !== 'string' ||
    !context.focusTargetId.startsWith(`${pid}:`)
  ) {
    throw new Error('测试目标尚未取得前台与控件焦点');
  }
  return context.focusTargetId;
}

export function assertProbeBusyAcknowledgement(ack, pid) {
  if (ack?.pid !== pid || ack.entered !== true || ack.active !== true || ack.focused !== true) {
    throw new Error('忙目标尚未在自己的前台控件进入阻塞');
  }
}

/** Messages must be enqueued during busy periods and read after resumption; skipping busy injections cannot be impersonated. */
export function assertProbeBusyPaste(trace, pid) {
  const evidence = probeBusyTrace(trace, pid);
  const paste =
    evidence.available && evidence.keys.find((key) => key.key === 'V' && key.control === true);
  if (
    !evidence.available ||
    !paste ||
    evidence.resumed !== true ||
    evidence.elapsedMs === null ||
    evidence.readCompletedMs === null ||
    paste.queuedMs === null ||
    paste.queuedMs >= evidence.elapsedMs ||
    evidence.readCompletedMs < evidence.elapsedMs
  ) {
    throw new Error('忙目标没有证明按键在阻塞中入队、恢复后读取');
  }
}

/** Only fixed metadata from this test window is accepted. Any failure will result in no JSON expansion or input text. */
export function probeBusyTrace(trace, pid) {
  if (!trace || trace.pid !== pid) return { available: false };
  const duration = (value) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  const flag = (value) => (typeof value === 'boolean' ? value : null);
  const pasteKeys = new Set([
    'V',
    'ControlKey',
    'LControlKey',
    'RControlKey',
    'ShiftKey',
    'LShiftKey',
    'RShiftKey',
    'Menu',
    'LMenu',
    'RMenu',
    'LWin',
    'RWin',
  ]);
  return {
    available: true,
    pid,
    entered: flag(trace.entered),
    active: flag(trace.active),
    focused: flag(trace.focused),
    resumed: flag(trace.resumed),
    elapsedMs: duration(trace.elapsedMs),
    readCompletedMs: duration(trace.readCompletedMs),
    keys: (Array.isArray(trace.keys) ? trace.keys : []).slice(0, 16).map((event) => ({
      key: pasteKeys.has(event?.key) ? event.key : null,
      control: flag(event?.control),
      alt: flag(event?.alt),
      shift: flag(event?.shift),
      resumed: flag(event?.resumed),
      elapsedMs: duration(event?.elapsedMs),
      queuedMs: duration(event?.queuedMs),
    })),
  };
}

/**
 * Adapt the original JSONL protocol into the expected operational aspects of shared contract test cases.
 * Normalization is consistent with NativeHelper—there is no repository in the passenger aircraft, so the TS implementation cannot be directly reused.
 * However, the test case ontology must be the same; otherwise, the drift in the Windows implementation will still result in no red status on either side.
 */
export function protocolSubject(request) {
  return {
    permissions: () => request('permissions'),
    captureClock: () => request('capture-clock'),
    async startKeyMonitor() {
      const data = await request('watch-keys');
      return Boolean(data.running);
    },
    async stopKeyMonitor() {
      await request('stop-keys');
    },
    async configureKeyMonitor(capturedBindings) {
      await request('configure-key-monitor', { capturedBindings });
    },
    async setKeyCaptureMode(enabled) {
      await request('set-key-capture-mode', { enabled });
    },
    async resetKeys() {
      await request('reset-keys');
    },
    focusContext: () => request('context'),
    async selectedText() {
      const data = await request('selection');
      return typeof data.selectedText === 'string' && data.selectedText.length > 0
        ? data.selectedText
        : null;
    },
    async fieldContext(expectedTargetId) {
      const data = await request('field-context', { expectedTargetId });
      return {
        readable: data.readable === true,
        reason: typeof data.reason === 'string' && data.reason.length > 0 ? data.reason : null,
        fullFieldContent: typeof data.fullFieldContent === 'string' ? data.fullFieldContent : '',
        cursorOffset:
          Number.isInteger(data.cursorOffset) && data.cursorOffset >= 0 ? data.cursorOffset : null,
      };
    },
    async setReturnObservation(enabled) {
      await request('set-return-observation', { enabled });
    },
    async dictationContext(phase, expectedTargetId) {
      const data = await request('dictation-context', { phase, expectedTargetId });
      return data.focusTargetId === expectedTargetId ? (data.context ?? null) : null;
    },
    async anchorBounds(query) {
      const data = await request('anchor-bounds', {
        ...(query.pid !== undefined ? { pid: query.pid } : {}),
        ...(query.excludePid !== undefined ? { excludePid: query.excludePid } : {}),
      });
      const { x, y, width, height } = data;
      if (!data.found || ![x, y, width, height].every((value) => typeof value === 'number')) {
        return { found: false };
      }
      return { found: true, bounds: { x, y, width, height } };
    },
    async watchSystemBar(display) {
      const data = await request('watch-system-bar', display);
      const top = data.top;
      return {
        occupied: data.occupied === true,
        top: typeof top === 'number' && Number.isFinite(top) ? top : null,
      };
    },
    async insertText(text, { expectedTargetId, requireEmptySelection } = {}) {
      const data = await request('insert-text', {
        text,
        ...(expectedTargetId ? { expectedTargetId } : {}),
        ...(requireEmptySelection ? { requireEmptySelection: true } : {}),
      });
      const inserted = Boolean(data.inserted);
      return { inserted, reason: inserted ? null : (data.reason ?? null) };
    },
  };
}

/** Early exit from the target indicates a startup failure, and should not be disguised as a fixed ten-second readiness timeout. */
export async function waitForProbeTarget(target, readyPath, label) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (target.exitCode !== null || target.signalCode !== null) {
      throw new Error(
        `${label}前目标进程退出：exit=${target.exitCode} signal=${target.signalCode}`,
      );
    }
    if (existsSync(readyPath)) return;
    await delay(100);
  }
  throw new Error(`${label}超时`);
}
