import type { spawnSync } from 'node:child_process';

export function createPressayGuestRunCommand(runToken?: string): string[];
export function createPressayChannelRunArgs(gitRoot: string, runToken?: string): string[];
export function createPressayE2EBuildCommand(): string;
export function assertPressayRunToken(runToken: string): void;
export function assertPressayGuestContext(context: { gitMetadataPresent: boolean }): void;
export function assertPressayDesktopExecution(
  channel: 'df-macos-host' | 'df-macos-e2e',
  repositoryRoot: string,
  options?: { run?: typeof spawnSync; platform?: NodeJS.Platform },
): void;
