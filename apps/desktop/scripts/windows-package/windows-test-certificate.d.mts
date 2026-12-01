export interface WindowsTestCertificateIdentity {
  readonly commonName: string;
  readonly distinguishedName: string;
}

export interface WindowsTestCertificateInventoryItem {
  readonly subject: string;
  readonly thumbprint: string;
}

export const WINDOWS_TEST_AUTHENTICODE_STATUSES: readonly ['Valid', 'NotTrusted', 'UnknownError'];

export function createWindowsTestCertificateIdentity(
  runId?: string,
): WindowsTestCertificateIdentity;
export function createWindowsTestCertificatePowerShell(
  identity: Pick<WindowsTestCertificateIdentity, 'distinguishedName'>,
  options?: { legacySubject?: boolean },
): string;
export function cleanupWindowsTestCertificatePowerShell(
  identity: Pick<WindowsTestCertificateIdentity, 'distinguishedName'>,
): string;
export function ownedWindowsTestCertificatePaths(thumbprint: string): readonly string[];
export function removeOwnedCertificateFromInventory<T extends WindowsTestCertificateInventoryItem>(
  certificates: readonly T[],
  ownedThumbprint: string,
): T[];
