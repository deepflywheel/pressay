export type AsarPlatform = 'darwin' | 'win32';

export interface AsarEntry {
  readonly path: string;
  readonly size: number;
  readonly unpacked: boolean;
}

export interface AsarScopeViolation {
  readonly path: string;
  readonly size: number;
  readonly reason: string;
}

export interface AsarAfterPackContext {
  readonly appOutDir: string;
  readonly electronPlatformName: string;
  readonly packager: {
    getResourcesDir?(appOutDir: string): string;
    readonly appInfo?: { readonly productFilename: string };
  };
}

export const KOFFI_TRIPLETS: Readonly<Record<AsarPlatform, readonly string[]>>;

export function readAsarEntries(asarPath: string): AsarEntry[];

export function asarScopeViolations(
  entries: readonly AsarEntry[],
  platform: string,
): AsarScopeViolation[];

export function assertAsarScope(asarPath: string, platform: string): void;

export function assertPackagedAsarScope(context: AsarAfterPackContext): void;
