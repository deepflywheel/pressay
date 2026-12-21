import { spawn, type ChildProcess } from 'node:child_process';

import { logger } from '../diagnostics/logger.js';
import { isHostNeutralRuntime } from '../runtime/runtime-profile.js';
import { resolveHelperBinaryPath } from './native-helper.js';

export class DictationOutputMute {
  private child: ChildProcess | null = null;
  private pendingFeedback: (() => void) | null = null;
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

  start(): void {
    if (this.requested) return;
    this.requested = true;
    this.pendingFeedback = null;
    this.startHelper();
  }

  /** A newer receipt supersedes a pending one, just as it would during playback. */
  afterRestore(play: () => void): void {
    if (this.child) this.pendingFeedback = play;
    else play();
  }

  stop(): void {
    this.requested = false;
    // EOF makes the helper restore its own changes, including when Electron exits unexpectedly.
    const input = this.child?.stdin;
    if (input && !input.writableEnded) input.end();
  }

  private startHelper(): void {
    if (!this.requested || this.child) return;
    let child: ChildProcess | null;
    try {
      child = this.launch();
    } catch (error) {
      this.report(String(error));
      return;
    }
    if (!child) return;
    this.child = child;
    child.stdin?.on('error', (error) => this.report(error.message));
    child.on('error', (error) => this.report(error.message));
    child.once('close', (code) => {
      const restoreRequested = child.stdin?.writableEnded === true;
      this.child = null;
      const play = this.pendingFeedback;
      this.pendingFeedback = null;
      if (code !== 0) this.report(`Output mute helper exited with status ${String(code)}`);
      // A rapid restart must wait for the previous helper to finish restoring the endpoint.
      if (restoreRequested && this.requested) this.startHelper();
      else if (!this.requested) play?.();
    });
  }
}
