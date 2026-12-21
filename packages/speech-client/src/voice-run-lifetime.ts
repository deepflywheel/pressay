/** One lifetime per press, including the candidate interval before confirmation. */
export class VoiceRunLifetime {
  private claimed = false;
  private released = false;

  get resultPending(): boolean {
    return !this.claimed && !this.released;
  }

  claim(
    state: { readonly runId: string | null; readonly confirmed: boolean },
    runId: string,
  ): 'accepted' | 'duplicate' | 'inactive' {
    if (this.released || state.runId !== runId || !state.confirmed) return 'inactive';
    if (this.claimed) return 'duplicate';
    // Claim synchronously before command execution, focus reads or clipboard work.
    this.claimed = true;
    return 'accepted';
  }

  release(cleanup: () => void): void {
    if (this.released) return;
    this.released = true;
    cleanup();
  }
}
