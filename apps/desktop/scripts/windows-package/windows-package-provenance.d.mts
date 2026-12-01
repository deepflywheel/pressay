export function digestWindowsPackageFiles(files: readonly string[], relativeTo: string): string;

export function windowsPackageInputRelativePaths(
  mode?: 'production' | 'offline-test',
): readonly string[];

export function windowsTestPreparationArguments(
  argv: readonly string[],
  currentHead: string,
): { phase: 'all' | 'prepare' | 'check' | 'verify'; head: string };

export interface WindowsPackageCandidateOptions {
  readonly mode: 'production' | 'offline-test';
  readonly installer: string;
  readonly manifestPath: string;
  readonly version: string;
  readonly currentInputSha256: () => string;
  readonly x64PayloadArchive?: string;
  readonly updateCandidate?: {
    readonly version: string;
    readonly installer: string;
    readonly metadata: string;
    readonly blockmap: string;
  };
}

export interface WindowsPackageManifest {
  readonly schemaVersion: number;
  readonly version: string;
  readonly signingMode: string;
  readonly inputSha256: string;
  readonly installerSha256: string;
  readonly installerBytes: number;
  readonly [key: string]: unknown;
}

export function assertWindowsPackageCandidate(
  options: WindowsPackageCandidateOptions,
): WindowsPackageManifest;

export interface WindowsReleaseReceiptOptions {
  readonly head: string;
  readonly version?: string;
  readonly receipt?: string;
  readonly manifestPath?: string;
  readonly installer?: string;
  readonly files?: readonly string[];
}

export function writeWindowsReleaseReceipt(options: {
  readonly head: string;
  readonly manifest: WindowsPackageManifest;
  readonly files?: readonly string[];
  readonly receipt?: string;
}): unknown;

export function assertWindowsReleaseReceipt(
  options: WindowsReleaseReceiptOptions,
): WindowsPackageManifest;
