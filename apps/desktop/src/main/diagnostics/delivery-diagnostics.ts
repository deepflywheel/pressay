import { appendFile, mkdir, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import { APP_VERSION } from '../app-version.js';
import type { TextInsertionResult } from '../system/native-helper.js';

// Never persist a helper payload, editor identity, inferred content or a free-form error.
const stages = new Set([
  'accessibility',
  'cancelled',
  'deadline',
  'clipboard_changed',
  'target_changed',
  'read_only',
  'secure_input',
  'secure_field',
  'editable_changed',
  'direct',
  'archive',
  'prior_restore',
  'provider',
  'clipboard_write',
  'before_post',
  'await_read',
  'modifier_held',
  'dispatch_interrupted',
  'render_failed',
  'reader_unknown',
  'target_read',
  'read_timeout',
  'unsafe_focus',
  'revalidation',
]);
const reasons = new Set([
  'accessibility_denied',
  'target_changed',
  'clipboard_protected',
  'injection_failed',
  'paste_not_consumed',
  'helper_error',
  'secure',
  'accessibility-denied',
  'pressay-surface',
  'target-lost',
  'target-unwritable',
  'injection-failed',
  'clipboard-write-failed',
]);

export function deliveryRecord(result: TextInsertionResult | string) {
  const native = typeof result === 'string' ? undefined : result;
  const reason = typeof result === 'string' ? result : result.reason;
  const duration = (value?: number) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  return {
    at: Date.now(),
    version: APP_VERSION,
    platform: process.platform,
    stage: native
      ? native.stage && stages.has(native.stage)
        ? native.stage
        : 'helper'
      : 'fallback',
    reason: reason && reasons.has(reason) ? reason : undefined,
    waited: native?.waited === true,
    precheckMs: duration(native?.precheckMs),
    readWaitMs: duration(native?.readWaitMs),
    evidence: !native
      ? undefined
      : native.inserted
        ? native.readWaitMs === undefined
          ? 'direct'
          : native.stage === 'target_read'
            ? 'target_read'
            : 'unattributed_read'
        : native.clipboardCopied
          ? 'copied'
          : 'not_confirmed',
  };
}

let pending = Promise.resolve();
// Serialize rotation away from the paste path. At most two 64 KiB local files.
export function recordDeliveryIssue(result: TextInsertionResult | string): void {
  if (!process.versions.electron || !app.isPackaged) return;
  const line = JSON.stringify(deliveryRecord(result)) + '\n';
  pending = pending
    .then(async () => {
      const root = app.getPath('logs');
      const file = join(root, 'delivery.jsonl');
      await mkdir(root, { recursive: true });
      const size = (await stat(file).catch(() => undefined))?.size ?? 0;
      if (size + Buffer.byteLength(line) > 65536) await rename(file, file + '.previous');
      await appendFile(file, line, { mode: 0o600 });
    })
    .catch(() => undefined);
}
