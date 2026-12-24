import { tailPolicy as p } from './tail-policy.js';

/**
 * Conservative evidence of missing speech. Never retain audio, promote a preview to
 * a final, or infer a gap just from elapsed time. Track two adjacent modulated
 * half-seconds so a trailing click, DC offset or sustained hum cannot force upload.
 */
export class TranscriptCoverage {
  private samples = 0;
  private sum = 0;
  private squares = 0;
  private frames = 0;
  private active = 0;
  private low = Infinity;
  private high = 0;
  private previousActive = false;
  private uncoveredFrom = -Infinity;
  private stableEnd = 0;
  private partialEnd = 0;
  private preview = '';
  private unresolved = false;

  constructor(private readonly leadingMs: number) {}

  audio(bytes: Uint8Array, count = bytes.byteLength / 2): void {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < count; i++) {
      const value = view.getInt16(i * 2, true);
      this.sum += value;
      this.squares += value * value;
      if (++this.samples % p.frameSamples !== 0) continue;
      const power = this.squares / p.frameSamples - (this.sum / p.frameSamples) ** 2;
      this.sum = this.squares = 0;
      if (power >= p.minRms ** 2) this.active++;
      this.low = Math.min(this.low, power);
      this.high = Math.max(this.high, power);
      if (++this.frames !== p.framesPerWindow) continue;
      const voiced = this.active >= p.minActiveFrames && this.high > this.low * p.energyRatio;
      if (voiced && this.previousActive)
        this.uncoveredFrom = (this.samples - 2 * p.framesPerWindow * p.frameSamples) / 16;
      this.previousActive = voiced;
      this.frames = this.active = this.high = 0;
      this.low = Infinity;
    }
  }

  transcript(final: boolean, text: string, endMs?: number): void {
    // A punctuation-only timestamp cannot prove that intervening speech was transcribed.
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    const end = endMs && Number.isFinite(endMs) ? endMs : 0;
    if (!final) {
      this.preview = text.trim();
      this.partialEnd = end;
      return;
    }
    this.stableEnd = Math.max(this.stableEnd, end);
    // Preserve evidence even when the UI clears a whole preview for a shorter final.
    const prefix = text.trim();
    this.unresolved =
      this.partialEnd && end
        ? this.partialEnd > this.stableEnd + p.timestampSlackMs
        : this.preview.startsWith(prefix) &&
          /[\p{L}\p{N}]/u.test(this.preview.slice(prefix.length));
    if (!this.unresolved) this.partialEnd = 0;
    this.preview = '';
  }

  unsafe(deadline: boolean, pending = ''): boolean {
    if (this.unresolved || pending.length > p.pendingLimit) return true;
    const includesPreview = deadline && !!pending.trim();
    if (this.preview && !includesPreview) return true;
    const covered = Math.max(this.stableEnd, includesPreview ? this.partialEnd : 0);
    if (covered && this.uncoveredFrom + this.leadingMs > covered + p.timestampSlackMs) return true;
    // Without a terminal acknowledgement an empty pending string is not proof of coverage.
    return (
      deadline &&
      !includesPreview &&
      this.samples > 0 &&
      (!covered || this.samples / 16 + this.leadingMs > covered + p.timestampSlackMs)
    );
  }
}
