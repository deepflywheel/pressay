/** A soft hint for the next automatic run. Never store a token or force a particular alternate. */
export class ProviderCooldown<P extends string> {
  private failure: { owner: string; provider: P; until: number } | null = null;

  constructor(private readonly durationMs: number) {}

  remember(owner: string | null | undefined, provider: P): void {
    if (owner) this.failure = { owner, provider, until: Date.now() + this.durationMs };
  }

  current(owner: string | null | undefined, preference = 'auto'): P | undefined {
    if (this.failure && Date.now() >= this.failure.until) this.clear();
    if (!owner || this.failure?.owner !== owner || preference !== 'auto') return undefined;
    return this.failure.provider;
  }

  clear(): void {
    this.failure = null;
  }
}
