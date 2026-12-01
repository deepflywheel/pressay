export const MAC_UPDATE_INPUT_ROOTS: readonly string[];
export const macUpdateAppRoot: string;
export const macUpdateGitRoot: string;
export const macUpdateSmokeRoot: string;
export const macUpdateManifestPath: string;

export interface MacUpdateArtifactProof {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface MacUpdateArtifact {
  readonly lane: 'old' | 'new';
  readonly version: string;
  readonly zip: MacUpdateArtifactProof;
  readonly metadata: MacUpdateArtifactProof;
  readonly dmg?: MacUpdateArtifactProof;
}

export interface MacUpdateManifest {
  readonly schemaVersion: 2;
  readonly sourceInputSha256: string;
  readonly artifacts: readonly MacUpdateArtifact[];
}

export function currentMacUpdateInputDigest(): string;
export function macUpdateFileProof(file: string): MacUpdateArtifactProof;
export function writeMacUpdateManifest(artifacts: readonly MacUpdateArtifact[]): MacUpdateManifest;
export function assertCurrentMacUpdatePackage(): MacUpdateManifest;
