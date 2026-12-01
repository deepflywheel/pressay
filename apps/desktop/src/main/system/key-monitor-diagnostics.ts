import type { EventEmitter } from 'node:events';

import type { DesktopLogger } from '../diagnostics/logger.js';

/**
 * Diagnosis of Helper shortcut monitoring (observability stable event).
 *
 * The signs of ineffective monitoring include "no response when pressing the voice input button, and no error messages". In such cases, it can only be restored through Devlog.
 * Monitor when the system is disabled and restarted, when residual keys are removed (shortcuts monitoring).
 * These events only contain fixed enumerations and counts. Key names are never reported across processes, and there is no way to record them here.
 */
export type KeyMonitorState =
  | 'started'
  | 'stopped'
  | 're-enabled'
  | 'tap-create-failed'
  | 'hook-create-failed'
  | 'unknown';

export type KeyMonitorStatus =
  | { readonly kind: 'state'; readonly state: KeyMonitorState }
  | {
      readonly kind: 'stale-keys-pruned';
      readonly namedCount: number;
      readonly otherCount: number;
    };

const KNOWN_STATES: ReadonlySet<string> = new Set([
  'started',
  'stopped',
  're-enabled',
  'tap-create-failed',
  'hook-create-failed',
]);

/** `key-monitor` line of Helper; Windows installation failed with a Win32 error code (`hook-create-failed:5`). Only the category is retained. */
export function parseKeyMonitorStatus(message: Record<string, unknown>): KeyMonitorStatus {
  const raw = String(message['state'] ?? '');
  if (raw === 'stale-keys-pruned') {
    return {
      kind: 'stale-keys-pruned',
      namedCount: count(message['namedCount']),
      otherCount: count(message['otherCount']),
    };
  }
  const state = raw.split(':', 1)[0] ?? '';
  return { kind: 'state', state: KNOWN_STATES.has(state) ? (state as KeyMonitorState) : 'unknown' };
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
}

export function recordKeyMonitorStatus(
  logger: Pick<DesktopLogger, 'event'>,
  status: KeyMonitorStatus,
): void {
  if (status.kind === 'stale-keys-pruned') {
    logger.event('warn', {
      eventName: 'desktop.key_monitor.stale_keys_pruned',
      attrs: {
        'key_monitor.named_count': status.namedCount,
        'key_monitor.other_count': status.otherCount,
      },
    });
    return;
  }
  const healthy = status.state === 'started' || status.state === 'stopped';
  logger.event(healthy ? 'info' : 'warn', {
    eventName: 'desktop.key_monitor.state_changed',
    attrs: { 'key_monitor.state': status.state },
  });
}

export function wireKeyMonitorDiagnostics(
  helper: EventEmitter,
  logger: Pick<DesktopLogger, 'event'>,
): void {
  helper.on('monitor-state', (status: KeyMonitorStatus) => recordKeyMonitorStatus(logger, status));
}
