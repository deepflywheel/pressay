import type { PlatformInfo } from '../native/mobile-runtime';

export type PermissionRecoveryAction = 'none' | 'request' | 'open-settings';

/** Whether the account has conducted product introductions cannot replace the current system permissions of this device. */
export function permissionRecoveryAction(
  status: PlatformInfo['microphone'],
): PermissionRecoveryAction {
  if (status === 'granted') return 'none';
  return status === 'not-determined' ? 'request' : 'open-settings';
}
