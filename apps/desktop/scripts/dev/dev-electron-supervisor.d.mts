import type { SpawnOptions } from 'node:child_process';
import type { EventEmitter } from 'node:events';

export interface SupervisedElectronProcess {
  readonly connected: boolean;
  readonly exitCode: number | null;
  readonly signalCode: NodeJS.Signals | null;
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  once(event: 'error', listener: (error: Error) => void): this;
  send(message: unknown): boolean;
  kill(signal?: NodeJS.Signals): boolean;
}

export interface ElectronSupervisorOptions {
  electronExecutable: string;
  argv: string[];
  spawnProcess?: (
    executable: string,
    argv: string[],
    options: SpawnOptions,
  ) => SupervisedElectronProcess;
  schedule?: (callback: () => void, delay: number) => NodeJS.Timeout;
  cancelSchedule?: (timer: NodeJS.Timeout) => void;
  restartDelayMs?: number;
  onStartupFailure?: () => void;
  log?: (message: string) => void;
}

export interface ElectronSupervisor {
  launch(): void;
  forwardMessage(message: unknown): void;
  stop(signal?: NodeJS.Signals): void;
}

export interface DebouncedElectronStartupOptions {
  getBuildFingerprint?: () => string | undefined;
  validateBuild?: () => void | Promise<void>;
  getElectronApp?: () => Pick<EventEmitter, 'on'> | undefined;
  delayMs?: number;
  schedule?: (callback: () => void, delay: number) => NodeJS.Timeout;
  cancelSchedule?: (timer: NodeJS.Timeout) => void;
  onError?: (error: unknown) => void;
}

export interface GuardedPreloadReloadOptions {
  hasElectronApp?: () => boolean;
  log?: (message: string) => void;
}

export function createGuardedPreloadReload(
  options?: GuardedPreloadReloadOptions,
): (reload: () => void) => void;
export function createDebouncedElectronStartup(
  options?: DebouncedElectronStartupOptions,
): (startup: () => void | Promise<void>) => void;
export function createElectronSupervisor(options: ElectronSupervisorOptions): ElectronSupervisor;
