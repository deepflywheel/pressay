export interface MacUpdateSmokeOptions {
  readonly lane: 'old' | 'new';
  readonly version: string;
  readonly output: string;
}

export function createMacUpdateSmokeConfig<T>(
  baseConfiguration: T,
  options: MacUpdateSmokeOptions,
): T & {
  readonly extraMetadata: { readonly version: string };
  readonly directories: { readonly output: string };
  readonly mac: {
    readonly target: readonly { readonly target: string; readonly arch: readonly string[] }[];
    readonly timestamp: string;
    readonly notarize: boolean;
    readonly artifactName: string;
    readonly publish: { readonly provider: string; readonly url: string; readonly channel: string };
  };
  readonly dmg: { readonly artifactName: string };
};
