export interface WindowsPackageOutputOptions {
  readonly packageRoot: string;
  readonly installer: string;
  readonly manifest: string;
  readonly extraArtifacts?: readonly string[];
}

export function cleanWindowsPackageOutput(options: WindowsPackageOutputOptions): void;

export function prepareSignedWindowsPackageBuild<T>(
  options: WindowsPackageOutputOptions,
  resolveSigningCertificate: () => T,
): T;

export function assertPortableWindowsPayloadArchive(entries: readonly string[]): void;
