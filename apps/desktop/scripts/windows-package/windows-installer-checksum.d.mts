export interface WindowsInstallerManifestEvidence {
  readonly installerSha256: string;
  readonly installerBytes: number;
}

export function writeCurrentWindowsInstallerChecksum(options: {
  readonly installer: string;
  readonly assertPackage: () => WindowsInstallerManifestEvidence;
  readonly checksumPath?: string;
}): string;
