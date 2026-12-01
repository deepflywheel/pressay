import type { DeviceState } from './mobile-store';

/** Size the consent record to the same limit as `MOBILE_DEVICE_FILE_SCHEMA.consentOwnerIds`. */
const CONSENT_OWNER_LIMIT = 64;

type ConsentRecord = Pick<DeviceState, 'consentOwnerIds' | 'consentOwnerId'>;

/**
 * The current account has agreed to data transmission on this device.
 *
 * The criterion is "Account × Device": If an account has been agreed upon, it can be logged in with another account, and then back to the original account without further questioning.
 * Only the most recently agreed-upon version is recorded in the old version (`consentOwnerId`). Upgrading to the new version is considered as agreeing with it.
 */
export function consentGiven(device: ConsentRecord, ownerId: string | null): boolean {
  if (ownerId === null) return false;
  return device.consentOwnerIds.includes(ownerId) || device.consentOwnerId === ownerId;
}

/** Record that the current account has agreed: incorporated into the old records, and the earliest one will be removed when the quota is full. */
export function recordConsent(
  device: ConsentRecord,
  ownerId: string | null,
): Pick<DeviceState, 'consentOwnerIds'> {
  if (ownerId === null) return { consentOwnerIds: device.consentOwnerIds };
  const known = [
    ...device.consentOwnerIds,
    ...(device.consentOwnerId ? [device.consentOwnerId] : []),
  ];
  const merged = [...new Set([...known.filter((id) => id !== ownerId), ownerId])];
  return { consentOwnerIds: merged.slice(-CONSENT_OWNER_LIMIT) };
}
