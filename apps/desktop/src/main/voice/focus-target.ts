const PRESSAY_BUNDLE_ID = 'ai.pressay.desktop';

function isPressayBundleIdentifier(value: string | null): boolean {
  return value === PRESSAY_BUNDLE_ID || value?.startsWith(`${PRESSAY_BUNDLE_ID}.`) === true;
}

/**
 * Metadata snapshot of delivery targets.
 *
 * The privacy red line for 0.3 is "write only, read not": Only identity and capability metadata are allowed here.
 * (Application, window, control identifiers, editable status, secure input box), text value of any control
 * Do not pass through this layer – the helper side no longer collects data, this layer is the second barrier.
 */

export interface FocusTargetSnapshot {
  readonly id: string;
  readonly appBundleId: string;
  readonly appName: string | null;
  readonly appPid: number | null;
  readonly windowId: string | null;
  readonly observedAt: number;
}

export interface FocusObservation {
  readonly target: FocusTargetSnapshot | null;
  readonly reason:
    | 'valid'
    | 'pressay'
    | 'not-editable'
    | 'secure'
    | 'accessibility-denied'
    | 'unidentified';
  /** Current application identity (try to provide even if the control is not recognized), for delivery pre-checking and historical records. */
  readonly appBundleId: string | null;
  readonly appName: string | null;
  readonly appPid: number | null;
}

export type DeliveryBlockReason = 'pressay' | 'secure' | 'accessibility-denied' | 'no-external-app';

/** Converging the loose dictionary of platform helpers into a single, comparable metadata observation. */
export function parseFocusObservation(
  raw: Record<string, unknown>,
  ownPid: number,
  observedAt = Date.now(),
): FocusObservation {
  const appBundleId = stringValue(raw['appBundleId']) || null;
  const appName = stringValue(raw['appName']) || null;
  const appPid = numberValue(raw['appPid']);
  const targetId = stringValue(raw['focusTargetId']);
  const windowId = stringValue(raw['windowId']);
  const identity = { appBundleId, appName, appPid };

  if (isPressayBundleIdentifier(appBundleId) || appPid === ownPid) {
    return { target: null, reason: 'pressay', ...identity };
  }
  if (raw['accessibility'] === false) {
    return { target: null, reason: 'accessibility-denied', ...identity };
  }
  if (raw['secure'] === true) return { target: null, reason: 'secure', ...identity };
  if (raw['editable'] !== true) return { target: null, reason: 'not-editable', ...identity };
  if (!targetId || !appBundleId) return { target: null, reason: 'unidentified', ...identity };

  return {
    reason: 'valid',
    ...identity,
    target: {
      id: targetId,
      appBundleId,
      appName,
      appPid,
      windowId: windowId || null,
      observedAt,
    },
  };
}

/**
 * Hard blocking that is normally displayed only accepts explicit evidence. AX/UIA lacks fields, editable=false, or control identifiers.
 * Drift is common in Electron and custom editors. It can only reduce confidence, but cannot prove the danger of pasting.
 */
export function deliveryBlockReason(
  raw: Record<string, unknown>,
  ownPid: number,
): DeliveryBlockReason | null {
  const appBundleId = stringValue(raw['appBundleId']);
  const appPid = numberValue(raw['appPid']);
  if (isPressayBundleIdentifier(appBundleId || null) || appPid === ownPid) return 'pressay';
  if (raw['accessibility'] === false) return 'accessibility-denied';
  if (raw['secure'] === true) return 'secure';
  if (!appBundleId && appPid === null) return 'no-external-app';
  return null;
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
