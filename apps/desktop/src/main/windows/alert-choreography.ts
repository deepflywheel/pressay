import { ALERT_IDS, type AlertId, type FloatingBarAlert } from '../../shared/alerts.js';
import type { CapsulePresentation } from '../../shared/ipc-contract.js';
import { PILL_COMPLETE_MS } from '../../shared/surface-motion.js';

/** Separate notification presentation timing and landing point: Display immediately, or wait for the capsule to fill up. */
export type AlertRevealMode = 'immediate' | 'after-progress';

/** Only task final state notifications are involved in completing the timing sequence, and the capsule state cannot infer the attribution of unrelated notifications. */
const RUN_TERMINAL_ALERTS: ReadonlySet<AlertId> = new Set([
  ALERT_IDS.keptInHistory,
  ALERT_IDS.failed,
  ALERT_IDS.rawDelivered,
  ALERT_IDS.truncated,
  ALERT_IDS.injectFallback,
  ALERT_IDS.deliveryBlocked,
]);

/** The result state is waiting to be completed; other tasks only wait for progress to be filled in when they have already entered the completed state. */
export function alertRevealMode(
  alert: FloatingBarAlert,
  capsule: CapsulePresentation,
): AlertRevealMode {
  return alert.presentation === 'result' ||
    (RUN_TERMINAL_ALERTS.has(alert.id) && capsule === 'complete')
    ? 'after-progress'
    : 'immediate';
}

/**
 * Final state notification waits for the capsule to be filled, does not change the notification geometry, and does not overwrite the capsule.
 * Number of milliseconds to wait for return; null indicates waiting for the capsule to report completion of the capture, idle means display immediately.
 */
export function alertRevealDelayMs(
  mode: AlertRevealMode,
  capsule: CapsulePresentation,
  sinceCapsuleCompleteMs: number,
): number | null {
  if (mode === 'immediate' || capsule === 'idle') return 0;
  if (capsule === 'complete') return Math.max(0, PILL_COMPLETE_MS - sinceCapsuleCompleteMs);
  return null;
}
