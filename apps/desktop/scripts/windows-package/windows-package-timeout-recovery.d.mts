export interface WindowsPackageProbeOwnership {
  readonly workDirectoryName: string;
  readonly progressLogName: string;
}

export function windowsPackageProbeOwnership(probeId: string): WindowsPackageProbeOwnership;
export function windowsPackageTimeoutRecoveryScript(options: {
  readonly probeId: string;
  readonly pid: string | null;
}): string;
