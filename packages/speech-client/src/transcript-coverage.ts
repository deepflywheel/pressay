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
  private previousSample = 0;
  private crossings = 0;
  private minCrossings = Infinity;
  private maxCrossings = 0;
  private lastActive = 0;
  private voicedWindows = 0;
  private stableUnits = 0;
  private readonly recent: number[] = [];
  private localActive = 0;
  private readonly spans: { start: number; end: number }[] = [];
  gapEvidence: { gapMs: number; activeMs: number } | undefined;
  private readonly voicedEnds: { ms: number; count: number }[] = [];
  private stableEnd = 0;
  private partialEnd = 0;
  private preview = '';
  private unresolved = false;

  constructor(private readonly leadingMs: number) {}

  audio(bytes: Uint8Array, count = bytes.byteLength / 2): void {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < count; i++) {
      const value = view.getInt16(i * 2, true);
      if (this.previousSample < 0 !== value < 0) this.crossings++;
      this.previousSample = value;
      this.sum += value;
      this.squares += value * value;
      if (++this.samples % p.frameSamples !== 0) continue;
      const power = this.squares / p.frameSamples - (this.sum / p.frameSamples) ** 2;
      this.sum = this.squares = 0;
      this.low = Math.min(this.low, power);
      this.high = Math.max(this.high, power);
      const active = power >= p.minRms ** 2;
      this.recent.push(active ? this.crossings : -1);
      if (this.recent.length > p.localFrames) this.recent.shift();
      if (active) {
        this.active++;
        const local = this.recent.filter((n) => n >= 0);
        const peak = Math.max(...local);
        if (
          local.length >= p.minLocalActive &&
          (peak - Math.min(...local) > p.crossingSpread || peak >= p.frameSamples - 1)
        ) {
          this.lastActive = this.samples / 16;
          this.localActive = local.length;
        }
        this.minCrossings = Math.min(this.minCrossings, this.crossings);
        this.maxCrossings = Math.max(this.maxCrossings, this.crossings);
      }
      this.crossings = 0;
      if (++this.frames !== p.framesPerWindow) continue;
      // A steady tone can vary in level. Require changing zero-crossing
      // rates, except when the counter saturates at the Nyquist limit.
      const varied =
        this.maxCrossings - this.minCrossings > p.crossingSpread ||
        this.maxCrossings >= p.frameSamples - 1;
      const voiced =
        varied && this.active >= p.minActiveFrames && this.high > this.low * p.energyRatio;
      if (voiced && this.localActive) this.voicedWindows++;
      if (voiced && this.previousActive && this.localActive) {
        this.voicedEnds.push({ ms: this.lastActive + this.leadingMs, count: this.localActive });
      }
      this.minCrossings = Infinity;
      this.maxCrossings = 0;
      this.localActive = 0;
      this.previousActive = voiced;
      this.frames = this.active = this.high = 0;
      this.low = Infinity;
    }
  }

  transcript(final: boolean, text: string, endMs?: number, startMs?: number): void {
    // A punctuation-only timestamp cannot prove that intervening speech was transcribed.
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    const end = endMs && Number.isFinite(endMs) ? endMs : 0;
    if (!final) {
      this.preview = text.trim();
      this.partialEnd = end;
      return;
    }
    // Reconcile timestamped repairs at finish, including out-of-order finals.
    if (end > 0) {
      const start =
        startMs !== undefined && startMs >= 0 && startMs <= end ? startMs : this.stableEnd;
      if (end > start) this.spans.push({ start, end });
    }
    this.stableUnits += text.trim().length;
    this.stableEnd = Math.max(this.stableEnd, end);
    // Preserve evidence even when the UI clears a whole preview for a shorter final.
    const prefix = text.trim();
    const sameWords =
      this.preview.replace(/[.!?。！？,，]+$/u, '') === prefix.replace(/[.!?。！？,，]+$/u, '');
    this.unresolved =
      Boolean(
        !sameWords &&
        this.partialEnd &&
        end &&
        this.partialEnd > this.stableEnd + p.timestampSlackMs,
      ) ||
      (this.preview.startsWith(prefix) && /[\p{L}\p{N}]/u.test(this.preview.slice(prefix.length)));
    if (!this.unresolved) this.partialEnd = 0;
    this.preview = '';
  }

  // A window can borrow most of its activity from the preceding word. Require
  // a cluster inside the gap itself, near the candidate, not just a final click.
  private supportedGap(from: number, to: number, tail: boolean): boolean {
    // localFrames spans less than timestampSlackMs, so no counted frame
    // overlaps the previous word. Keep only scalar counts per candidate.
    for (const candidate of this.voicedEnds) {
      if (candidate.ms <= from + p.timestampSlackMs) continue;
      if (!tail && candidate.ms >= to - p.timestampSlackMs) break;

      this.gapEvidence = {
        gapMs: Math.round(to - from),
        activeMs: (candidate.count * p.frameSamples) / 16,
      };
      return true;
    }
    return false;
  }

  private missingSpan(): boolean {
    let covered = 0;
    for (const span of this.spans.sort((a, b) => a.start - b.start)) {
      if (
        span.start > covered + 2 * p.timestampSlackMs &&
        this.supportedGap(covered, span.start, false)
      )
        return true;
      covered = Math.max(covered, span.end);
    }
    return false;
  }

  unsafe(deadline: boolean, pending = ''): boolean {
    return this.rejectionReason(deadline, pending) !== null;
  }

  rejectionReason(
    deadline: boolean,
    pending = '',
  ):
    | 'internal_gap'
    | 'pending_preview'
    | 'missing_timing'
    | 'voiced_tail'
    | 'deadline_tail'
    | null {
    this.gapEvidence = undefined;
    if (this.missingSpan()) return 'internal_gap';
    if (this.unresolved || pending.length > p.pendingLimit) return 'pending_preview';
    const includesPreview = deadline && !!pending.trim();
    if (this.preview && !includesPreview) return 'pending_preview';
    const covered = Math.max(this.stableEnd, includesPreview ? this.partialEnd : 0);
    // Missing timestamps alone are inconclusive. A tiny stable prefix
    // after several seconds of modulated input warrants file recovery.
    if (
      !covered &&
      !includesPreview &&
      this.stableUnits > 0 &&
      this.voicedWindows >= p.sparseWindows &&
      this.stableUnits <= this.voicedWindows
    )
      return 'missing_timing';
    if (covered && this.supportedGap(covered, this.samples / 16 + this.leadingMs, true))
      return 'voiced_tail';
    // Without a terminal acknowledgement an empty pending string is not proof of coverage.
    if (
      deadline &&
      !includesPreview &&
      this.samples > 0 &&
      (!covered || this.samples / 16 + this.leadingMs > covered + p.timestampSlackMs)
    )
      return covered ? 'deadline_tail' : 'missing_timing';
    return null;
  }
}
