export const electronBuilderCli: string;

export function buildWindowsSources(): void;

export function windowsBuilderEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined>;

export function withoutWindowsAppsAliases(pathValue: string): string;

export function step(label: string, args: readonly string[]): void;
