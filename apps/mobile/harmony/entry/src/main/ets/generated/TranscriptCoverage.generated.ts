// Generated from the shared speech client.
class Policy {
  static readonly frameSamples: number = 320;
  static readonly framesPerWindow: number = 25;
  static readonly minActiveFrames: number = 10;
  static readonly minRms: number = 64;
  static readonly crossingSpread: number = 2;
  static readonly localFrames: number = 10;
  static readonly minLocalActive: number = 5;
  static readonly sparseWindows: number = 8;
  static readonly energyRatio: number = 4;
  static readonly timestampSlackMs: number = 300;
  static readonly pendingLimit: number = 20000;
}

/** Keep scalar frame summaries only. The legacy fixed-window vote is diagnostic;
 * delivery is decided against the actual uncovered intervals after finalization. */
export class TranscriptCoverage {
  private referencePower: number | undefined;
  private samples = 0;
  private adjacent = 0;
  private first = 0;
  private readonly powerByFrame: number[] = [];
  private readonly shapeByFrame: number[] = [];
  private readonly previews: { start: number; end: number }[] = [];
  private previewStart = 0;
  private legacyGap = false;
  private legacyTail = false;
  private gapStart = 0;
  private gapEnd = 0;
  get comparison() {
    return {
      previousGap: this.legacyGap,
      previousTail: this.legacyTail,
      gapStartMs: this.gapStart,
      gapEndMs: this.gapEnd,
    };
  }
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
  private lastFinal = '';
  private lastStart = -1;
  private lastEnd = 0;
  get previewEvidence() {
    return {
      previewDeltaMs: Math.max(0, Math.round(this.partialEnd - this.stableEnd)),
      previewShortened: this.shortened,
    };
  }
  private shortened = false;

  constructor(private readonly leadingMs: number) {}

  audio(bytes: Uint8Array, count = bytes.byteLength / 2): void {
    this.referencePower = undefined;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < count; i++) {
      const value = view.getInt16(i * 2, true);
      if (this.previousSample < 0 !== value < 0) this.crossings++;
      if (this.samples % Policy.frameSamples === 0) this.first = value;
      else this.adjacent += this.previousSample * value;
      this.previousSample = value;
      this.sum += value;
      this.squares += value * value;
      if (++this.samples % Policy.frameSamples !== 0) continue;
      const power = this.squares / Policy.frameSamples - (this.sum / Policy.frameSamples) ** 2;
      // Center lag-one covariance within this frame. Uncorrelated impulses and
      // broadband hiss should not count as a sequence of voiced frames.
      const mean = this.sum / Policy.frameSamples;
      const covariance =
        (this.adjacent - mean * (2 * this.sum - this.first - value)) / (Policy.frameSamples - 1) +
        mean * mean;
      this.powerByFrame.push(power);
      this.shapeByFrame.push(Math.abs(covariance) * 2 > power ? this.crossings : -1);
      this.adjacent = 0;
      this.sum = this.squares = 0;
      this.low = Math.min(this.low, power);
      this.high = Math.max(this.high, power);
      const active = power >= Policy.minRms ** 2;
      this.recent.push(active ? this.crossings : -1);
      if (this.recent.length > Policy.localFrames) this.recent.shift();
      if (active) {
        this.active++;
        const local = this.recent.filter((n) => n >= 0);
        const peak = Math.max(...local);
        if (
          local.length >= Policy.minLocalActive &&
          (peak - Math.min(...local) > Policy.crossingSpread || peak >= Policy.frameSamples - 1)
        ) {
          this.lastActive = this.samples / 16;
          this.localActive = local.length;
        }
        this.minCrossings = Math.min(this.minCrossings, this.crossings);
        this.maxCrossings = Math.max(this.maxCrossings, this.crossings);
      }
      this.crossings = 0;
      if (++this.frames !== Policy.framesPerWindow) continue;
      // A steady tone can vary in level. Require changing zero-crossing
      // rates, except when the counter saturates at the Nyquist limit.
      const varied =
        this.maxCrossings - this.minCrossings > Policy.crossingSpread ||
        this.maxCrossings >= Policy.frameSamples - 1;
      const voiced =
        varied && this.active >= Policy.minActiveFrames && this.high > this.low * Policy.energyRatio;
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
      // A duplicated event is already covered only with identical wording AND
      // identical coordinates. Repeated words later in the recording still count.
      if (
        startMs !== undefined &&
        startMs >= 0 &&
        end > startMs &&
        startMs === this.lastStart &&
        end === this.lastEnd &&
        text === this.lastFinal
      )
        return;
      this.previewStart = startMs !== undefined && startMs >= 0 && end > startMs ? startMs : -1;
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
    this.lastFinal = text;
    this.lastStart = startMs ?? -1;
    this.lastEnd = end;
    this.stableUnits += text.trim().length;
    this.stableEnd = Math.max(this.stableEnd, end);
    // Preserve evidence even when the UI clears a whole preview for a shorter final.
    const prefix = text.trim();
    const before = this.preview.replace(/[.!?。！？,，]+$/u, '');
    const after = prefix.replace(/[.!?。！？,，]+$/u, '');
    const sameWords = before === after;
    // An incremental final can jump over a pending word. Remember only
    // its interval, not the preview text. A late final can still cover it.
    if (
      this.preview &&
      !sameWords &&
      this.previewStart >= 0 &&
      startMs !== undefined &&
      startMs >= this.partialEnd &&
      this.partialEnd > this.previewStart
    ) {
      this.previews.push({ start: this.previewStart, end: this.partialEnd });
    }
    let offset = 0;
    if (before.length === after.length + 1) {
      while (offset < after.length && before[offset] === after[offset]) offset++;
    }
    const lostNegation =
      this.previewStart >= 0 &&
      startMs === this.previewStart &&
      end === this.partialEnd &&
      before.length === after.length + 1 &&
      /[不没别未]/u.test(before.charAt(offset)) &&
      before.slice(offset + 1) === after.slice(offset);
    this.shortened =
      lostNegation ||
      (this.preview.startsWith(prefix) && /[\p{L}\p{N}]/u.test(this.preview.slice(prefix.length)));
    this.unresolved =
      Boolean(
        !sameWords &&
        this.partialEnd &&
        end &&
        this.partialEnd > this.stableEnd + Policy.timestampSlackMs,
      ) || this.shortened;
    if (!this.unresolved) this.partialEnd = 0;
    this.preview = '';
  }

  private supportedGap(from: number, to: number, tail: boolean): boolean {
    const innerStart = from + Policy.timestampSlackMs;
    const innerEnd = tail ? to : to - Policy.timestampSlackMs;
    const lostPreview = this.previews.some((span) => span.start >= from && span.end <= to);
    if (innerEnd <= innerStart && !lostPreview) return false;
    const candidate = this.voicedEnds.find(
      (candidate) => candidate.ms > innerStart && (tail || candidate.ms < innerEnd),
    );
    const legacy = candidate !== undefined;
    if (legacy && !this.legacyGap && !this.legacyTail) {
      this.gapStart = Math.max(0, Math.round(from - this.leadingMs));
      this.gapEnd = Math.max(0, Math.round(to - this.leadingMs));
    }
    if (tail) this.legacyTail = legacy;
    else this.legacyGap ||= legacy;

    // Bound the analysis to whole captured frames in the uncovered interval.
    // Never borrow an adjacent word or count protocol padding as a pause.
    const frameMs = Policy.frameSamples / 16;
    const first = Math.max(0, Math.ceil((from - this.leadingMs) / frameMs));
    const last = Math.min(this.powerByFrame.length, Math.floor((to - this.leadingMs) / frameMs));
    const support = lostPreview ? 0 : this.sustainedSpeech(first, last, tail, legacy);
    if (!lostPreview && !support) return false;
    const activeMs = support * frameMs;
    this.gapStart = Math.max(0, Math.round(from - this.leadingMs));
    this.gapEnd = Math.max(0, Math.round(to - this.leadingMs));
    this.gapEvidence = { gapMs: Math.round(to - from), activeMs };
    return true;
  }

  // Only independent, adjacent groups of speech frames *inside* a hole can
  // indicate a provider omission. A timestamp edge cannot vote on its own.
  private sustainedSpeech(first: number, last: number, tail: boolean, legacy: boolean): number {
    const slack = Math.ceil((Policy.timestampSlackMs * 16) / Policy.frameSamples);
    const limit = tail ? last : last - slack;
    // If most of the capture is unaccounted for, preserve short prefix
    // failures even when the timestamp allowance consumes the last word.
    // Measure from the first timed word, not from microphone activation.
    // Leading silence cannot make the recognized prefix look longer.
    const onset = Math.max(
      0,
      Math.floor((((this.spans[0]?.start ?? 0) - this.leadingMs) * 16) / Policy.frameSamples),
    );
    const prefixOnly = tail && last - first + 1 >= first - onset;
    const begin = prefixOnly ? first : first + slack;
    if (limit - begin < 2 * Policy.localFrames) return 0;
    const powers = this.powerByFrame.slice(first, last).sort((a, b) => a - b);
    const floor = powers[Math.floor(powers.length / 4)]! * Policy.energyRatio;
    if (this.referencePower === undefined) {
      const reference = this.powerByFrame.filter((power) => power > 0).sort((a, b) => a - b);
      this.referencePower = reference[Math.floor(reference.length / 2)] ?? 0;
    }
    // Use the recording median only where the gap contains normal-level
    // speech. A genuinely quiet phrase must be evaluated at its own level.
    const foreground = Math.min(floor, this.referencePower);
    const peakFloor =
      powers[powers.length - 1]! >= this.referencePower ? this.referencePower : foreground;

    const votes: boolean[] = [];

    for (let i = begin; i <= limit - Policy.localFrames; i++) {
      let count = 0;
      let low = Infinity;
      let high = 0;
      let min = Infinity;
      let max = 0;
      for (let j = i; j < i + Policy.localFrames; j++) {
        const power = this.powerByFrame[j]!;
        const shape = this.shapeByFrame[j]!;
        low = Math.min(low, power);
        high = Math.max(high, power);
        if (shape < 0 || !power || power < foreground) continue;
        min = Math.min(min, shape);
        max = Math.max(max, shape);
        count++;
      }
      const speech =
        count >= Policy.minLocalActive &&
        high >= peakFloor &&
        high > low * Policy.energyRatio &&
        (max - min > Policy.crossingSpread || max >= Policy.frameSamples - 1);
      if (
        speech &&
        (votes[i % Policy.localFrames] || (prefixOnly && legacy && i + Policy.localFrames >= first + slack))
      )
        return this.powerByFrame
          .slice(i, i + Policy.localFrames)
          .filter((power) => power > 0 && power >= Math.min(foreground, Policy.minRms ** 2)).length;
      votes[i % Policy.localFrames] = speech;
    }
    return 0;
  }

  private missingSpan(): boolean {
    let covered = 0;
    for (const span of this.spans.sort((a, b) => a.start - b.start)) {
      if (span.start > covered && this.supportedGap(covered, span.start, false)) return true;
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
    this.gapStart = this.gapEnd = 0;
    this.legacyGap = this.legacyTail = false;
    if (this.missingSpan()) return 'internal_gap';
    if (this.unresolved || pending.length > Policy.pendingLimit) return 'pending_preview';
    const includesPreview = deadline && !!pending.trim();
    if (this.preview && !includesPreview) return 'pending_preview';
    const covered = Math.max(this.stableEnd, includesPreview ? this.partialEnd : 0);
    // Missing timestamps alone are inconclusive. A tiny stable prefix
    // after several seconds of modulated input warrants file recovery.
    if (
      !covered &&
      !includesPreview &&
      this.stableUnits > 0 &&
      this.voicedWindows >= Policy.sparseWindows &&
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
      (!covered || this.samples / 16 + this.leadingMs > covered + Policy.timestampSlackMs)
    )
      return covered ? 'deadline_tail' : 'missing_timing';
    return null;
  }
}
