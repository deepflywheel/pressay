export const macPackageRoot: string;

export interface MacPackageArtifacts {
  readonly dmg: string;
  readonly zip: string;
  readonly blockmaps: readonly string[];
  readonly feed: string;
  readonly app: string;
}

export function macPackageArtifacts(version: string): MacPackageArtifacts;

export function cleanMacPackageOutput(options: {
  readonly packageRoot?: string;
  readonly version: string;
}): void;
