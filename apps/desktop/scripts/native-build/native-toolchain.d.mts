export function rememberToolchain<T>(
  file: string,
  paths: readonly string[],
  probe: () => T,
  context?: Readonly<Record<string, unknown>>,
): T;

export function macToolchainPaths(kind: 'codec' | 'helper'): string[];
