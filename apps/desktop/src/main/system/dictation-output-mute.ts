import { spawn, type ChildProcess } from 'node:child_process';

import { logger } from '../diagnostics/logger.js';
import { isHostNeutralRuntime } from '../runtime/runtime-profile.js';
import { resolveHelperBinaryPath } from './native-helper.js';

export class DictationOutputMute {
  private child: ChildProcess | null = null;
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private requested = false;

  constructor(
    private readonly launch = (): ChildProcess | null => {
      if (isHostNeutralRuntime() || (process.platform !== 'darwin' && process.platform !== 'win32'))
        return null;
      return spawn(resolveHelperBinaryPath(), ['--mute-during-dictation'], {
        stdio: ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
      });
    },
    private readonly report = (message: string): void => logger.log('audio', message),
  ) {}

  start(delayMs = 0): void {
    if (this.requested) return;
    this.requested = true;
    if (delayMs > 0) {
      this.startTimer = setTimeout(() => {
        this.startTimer = null;
        this.startHelper();
      }, delayMs);
    } else {
      this.startHelper();
    }
  }

  stop(): void {
    this.requested = false;
    if (this.startTimer) clearTimeout(this.startTimer);
    this.startTimer = null;
    // EOF makes the helper restore its own changes, including when Electron exits unexpectedly.
    const input = this.child?.stdin;
    if (input && !input.writableEnded) input.end();
  }

  private startHelper(): void {
    if (!this.requested || this.child || this.startTimer) return;
    const child = this.launch();
    if (!child) return;
    this.child = child;
    child.stdin?.on('error', (error) => this.report(error.message));
    child.on('error', (error) => this.report(error.message));
    child.once('close', (code) => {
      const restoreRequested = child.stdin?.writableEnded === true;
      this.child = null;
      if (code !== 0) this.report(`Output mute helper exited with status ${String(code)}`);
      // A rapid restart must wait for the previous helper to finish restoring the endpoint.
      if (restoreRequested) this.startHelper();
    });
  }
}
