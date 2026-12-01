import type {
  DraftRevisionMachineOptions,
  DraftRevisionSnapshot,
} from './draft-revision-machine.js';

const SEGMENT_AUDIO_MS = 30_000;

export class SegmentedDraftMachine {
  private acceptedRawChars: number;
  private formattedText: string;
  private rawHistory = '';
  private pending: { raw: string; durationMs: number }[] = [];
  private rest = '';
  private revision = 0;
  private stopped = false;
  private closed = false;
  private active: { raw: string; controller: AbortController } | undefined;
  private quality: DraftRevisionSnapshot['quality'] = 'formatted';

  constructor(
    private readonly options: DraftRevisionMachineOptions,
    resume?: { acceptedRawChars: number; formattedText: string },
  ) {
    this.acceptedRawChars = resume?.acceptedRawChars ?? 0;
    this.formattedText = resume?.formattedText ?? '';
  }

  append(raw: string, durationMs = 0): void {
    if (!raw || this.closed) return;
    this.pending.push({ raw, durationMs });
    if (!this.stopped) this.drain();
  }

  stopRecording(): void {
    this.stopped = true;
  }

  current(): DraftRevisionSnapshot {
    return {
      revision: this.revision,
      rawHistory: this.rawHistory,
      formattedText: this.formattedText,
      acceptedRawChars: this.acceptedRawChars,
      rest: this.rest,
      quality: this.quality,
    };
  }

  pendingRawChars(): number {
    return (
      (this.active?.raw.length ?? 0) +
      this.rest.length +
      this.pending.reduce((length, item) => length + item.raw.length, 0)
    );
  }

  seal(): void {
    this.stopRecording();
    const previous = this.active;
    if (!previous) return;
    this.active = undefined;
    this.rest = previous.raw;
    previous.controller.abort();
  }

  async flush(options: {
    readonly recoverRaw: boolean;
    readonly onWaitComplete?: (ms: number) => void;
  }): Promise<DraftRevisionSnapshot> {
    this.seal();
    const raw = this.rest + this.pending.map((item) => item.raw).join('');
    this.pending = [];
    this.rest = '';
    options.onWaitComplete?.(0);
    if (raw) await this.run(raw, true);
    if (!this.closed && options.recoverRaw && this.rest) {
      this.formattedText += this.rest;
      this.rawHistory += this.rest;
      this.acceptedRawChars += this.rest.length;
      this.rest = '';
      this.revision += 1;
      this.quality = 'raw_recovery';
    }
    return this.current();
  }

  close(): void {
    this.closed = true;
    const request = this.active;
    this.active = undefined;
    request?.controller.abort();
  }

  private drain(): void {
    if (this.active || this.stopped || this.closed) return;
    let duration = 0;
    const boundary = this.pending.findIndex(
      (item) => (duration += item.durationMs) >= SEGMENT_AUDIO_MS,
    );
    if (boundary < 0) return;
    const raw =
      this.rest +
      this.pending
        .splice(0, boundary + 1)
        .map((item) => item.raw)
        .join('');
    this.rest = '';
    void this.run(raw, false).then(() => this.drain());
  }

  private async run(raw: string, finalTail: boolean): Promise<void> {
    const request = { raw, controller: new AbortController() };
    this.active = request;
    try {
      const result = await this.options.format({
        baseRevision: this.revision,
        rawHistory: this.rawHistory,
        formattedSnapshot: this.formattedText,
        newRaw: raw,
        tier: 'full',
        finalTail,
        signal: request.controller.signal,
        system: this.options.system,
        boundedSystem: this.options.boundedSystem,
      });
      if (this.active !== request) return;
      const rest = result.rest ?? '';
      const accepted = raw.length - rest.length;
      this.rest = rest;
      if (accepted === 0 && result.formattedText === this.formattedText) return;
      this.rawHistory += raw.slice(0, accepted);
      this.acceptedRawChars += accepted;
      this.formattedText = result.formattedText;
      this.revision += 1;
      if (!finalTail) this.options.onSnapshot(this.current(), result.metrics);
    } catch (error) {
      if (this.active !== request) return;
      this.rest = raw;
      this.options.onFormatFailure(error, this.pendingRawChars() - raw.length);
    } finally {
      if (this.active === request) this.active = undefined;
    }
  }
}
