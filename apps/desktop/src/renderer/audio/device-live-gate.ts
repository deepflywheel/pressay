/**
 * Determination of the actual microphone activation point of the device.
 *
 * The built-in microphone on macOS outputs a startup beep at every cold start. The beep decays exponentially to below -100 dBFS and lasts for approximately 100 ms.
 * The real signal only starts to fade in after approximately 200 ms after the first sample. This content is neither the user's voice nor the actual silence in the room.
 * (The true background noise is more than 60 dB higher than the others). The gating stores samples at the beginning of the audio stream, and after determining the true speaking point, it discards the samples.
 * Previous device startup samples remain unchanged.
 *
 * The real starting point of the speaking segment is the first "continuous and non-decaying" silent segment:
 * The startup pop noise reaches a peak as soon as it starts, decaying by about an order of magnitude every 10 ms, and then returns to silence without being confirmed.
 * Background noise or voice fade-in is continuous or rising, with a full confirmation duration, and the latest window remains no less than half of the peak value within the segment; thus, it is confirmed.
 * The sound starts as soon as the device is turned on. The first continuous segment is calculated from the beginning of the stream, and only the beginning silence of the rendering layer is removed.
 * - After experiencing "non-silent segment → silent not shorter than the startup silent window", the startup pop noise has passed, and the subsequent non-silent segment
 *   Just quickly confirm the duration; the judgment point is the same as the slow confirmation, but it is made earlier, resulting in a prompt sound occurring earlier.
 *
 * Identify the beginning of device forgery, preferring to retain more than delete the authentic voice:
 * Consider the audio as real if the level of the area being cut is significant, and retain the entire segment.
 * Full judgment limit or early stop without judgment results in full release.
 */

import type { VoiceDeviceLiveReason } from '../../shared/ipc-contract.js';

/** Decision window: 10 ms. */
const WINDOW_MS = 10;
/** Windows peak values below this value are considered as device mute (≈ -100 dBFS); the actual microphone noise floor is much higher than this. */
export const DEVICE_SILENCE_PEAK = 1e-5;
/**
 * The non-muted segment is considered a true signal if it lasts for the specified duration without attenuation. There may be a platform of approximately 20 ms at the beginning of the burst noise.
 * The value has decayed to about one-tenth of the peak value in 50 ms; the actual fade-in has reached the platform by this time.
 */
export const LIVE_CONFIRM_MS = 50;
/**
 * The confirmation duration occurs after the burst noise and before the start of the silent window. The burst noise appears only once at the beginning of the stream, and any non-silent segments that follow are likely to be...
 * Background noise or voice fade-in, confirmation can be achieved with a single window without attenuation.
 */
export const FAST_CONFIRM_MS = 10;
/** During confirmation, the latest peak value of the window must not be lower than the specified percentage of the maximum peak value within that segment. Otherwise, it will be considered as a “decreasingly loud noise”. */
export const DECAY_RATIO = 0.5;
/** When the cut-off area contains a silent segment of no less than the specified duration, the determination is based on the device's silent window start. */
export const STARTUP_MUTE_MIN_MS = 60;
/** Decision threshold: If the audio stream has not been determined within this duration, the entire segment is allowed to pass. */
export const DEVICE_LIVE_DEADLINE_MS = 600;
/** Any window in the cut-out area where the RMS value reaches this value is considered the true sound (≈ -30 dBFS; actual measurement of start-up noise is much lower than this). */
export const REAL_SIGNAL_RMS = 0.03;

/** The criteria for judgment and the definition for IPC reporting are shared. */
export type DeviceLiveReason = VoiceDeviceLiveReason;

export interface DeviceLiveDecision {
  readonly reason: DeviceLiveReason;
  /** Location of the real microphone in the audio capture stream (the first sample is 0). */
  readonly liveOffsetMs: number;
  /** Discarded device startup duration. */
  readonly trimmedMs: number;
}

export interface DeviceLiveGateOutput {
  /** Sample to be processed in sequence; empty before determination. */
  readonly release: readonly Float32Array[];
  /** The decision made by this call; each gate is activated only once. */
  readonly decision?: DeviceLiveDecision;
}

export class DeviceLiveGate {
  private sampleRate = 0;
  private windowSamples = 0;
  /** Pre-stored audio stream before judgment; lasts for approximately the maximum judgment duration. */
  private buffer = new Float32Array(0);
  private heldSamples = 0;
  /** Number of scanned samples, always an integer. */
  private scanned = 0;
  /** The starting point of the current non-mute segment and the maximum window peak within the segment; -1 indicates being in mute mode. */
  private runStart = -1;
  private runMaxPeak = 0;
  /** Longest silent segment that has occurred. */
  private silentRun = 0;
  private longestSilentRun = 0;
  /** Has a non-silent segment occurred (candidate for startup noise)? */
  private sawRun = false;
  /** Whether the current non-mute section is applicable for quick confirmation. */
  private fastConfirm = false;
  private decided = false;

  push(block: Float32Array, sampleRate: number): DeviceLiveGateOutput {
    if (this.decided) return { release: [block] };
    if (this.sampleRate === 0) {
      this.sampleRate = sampleRate;
      this.windowSamples = Math.max(1, Math.round((sampleRate * WINDOW_MS) / 1_000));
    }
    if (block.length > 0) this.append(block);
    while (this.scanned + this.windowSamples <= this.heldSamples) {
      const live = this.scanWindow(this.scanned);
      this.scanned += this.windowSamples;
      if (live !== null) return this.decide(live);
      if (this.ms(this.scanned) >= DEVICE_LIVE_DEADLINE_MS) return this.keepAll('timeout');
    }
    return { release: [] };
  }

  /** Release all temporary samples when stopping or sealing. */
  flush(): DeviceLiveGateOutput {
    if (this.decided) return { release: [] };
    if (this.heldSamples === 0) {
      this.decided = true;
      return { release: [] };
    }
    return this.keepAll('stopped');
  }

  /** Return the confirmed real microphone point (sample number), null if not confirmed yet. */
  private scanWindow(start: number): number | null {
    let peak = 0;
    for (let index = start; index < start + this.windowSamples; index += 1) {
      peak = Math.max(peak, Math.abs(this.buffer[index]!));
    }
    if (peak < DEVICE_SILENCE_PEAK) {
      this.runStart = -1;
      this.runMaxPeak = 0;
      this.silentRun += this.windowSamples;
      this.longestSilentRun = Math.max(this.longestSilentRun, this.silentRun);
      return null;
    }
    if (this.runStart < 0) {
      this.runStart = start;
      // There is a loud noise before this section, followed by silence until the start silence window: The device has passed the start period.
      this.fastConfirm = this.sawRun && this.ms(this.silentRun) >= STARTUP_MUTE_MIN_MS;
      this.sawRun = true;
    }
    this.silentRun = 0;
    this.runMaxPeak = Math.max(this.runMaxPeak, peak);
    const runMs = this.ms(start + this.windowSamples - this.runStart);
    const confirmMs = this.fastConfirm ? FAST_CONFIRM_MS : LIVE_CONFIRM_MS;
    if (runMs >= confirmMs && peak >= this.runMaxPeak * DECAY_RATIO) return this.runStart;
    return null;
  }

  private decide(live: number): DeviceLiveGateOutput {
    if (live > 0 && this.maxWindowRms(live) >= REAL_SIGNAL_RMS) return this.keepAll('real_signal');
    const reason: DeviceLiveReason =
      this.ms(this.longestSilentRun) >= STARTUP_MUTE_MIN_MS ? 'startup_mute' : 'immediate';
    return this.release(live, reason);
  }

  private keepAll(reason: DeviceLiveReason): DeviceLiveGateOutput {
    return this.release(0, reason);
  }

  private release(live: number, reason: DeviceLiveReason): DeviceLiveGateOutput {
    const kept = this.buffer.slice(live, this.heldSamples);
    this.decided = true;
    this.buffer = new Float32Array(0);
    this.heldSamples = 0;
    const offset = Math.round(this.ms(live));
    return {
      release: kept.length > 0 ? [kept] : [],
      decision: { reason, liveOffsetMs: offset, trimmedMs: offset },
    };
  }

  private append(block: Float32Array): void {
    const needed = this.heldSamples + block.length;
    if (needed > this.buffer.length) {
      const grown = new Float32Array(Math.max(needed, this.buffer.length * 2, 4_096));
      grown.set(this.buffer.subarray(0, this.heldSamples));
      this.buffer = grown;
    }
    this.buffer.set(block, this.heldSamples);
    this.heldSamples = needed;
  }

  /** `[0, end)` The maximum RMS value in each judgment window. */
  private maxWindowRms(end: number): number {
    let max = 0;
    for (let window = 0; window < end; window += this.windowSamples) {
      const stop = Math.min(end, window + this.windowSamples);
      let sum = 0;
      for (let index = window; index < stop; index += 1)
        sum += this.buffer[index]! * this.buffer[index]!;
      max = Math.max(max, Math.sqrt(sum / Math.max(1, stop - window)));
    }
    return max;
  }

  private ms(samples: number): number {
    return this.sampleRate > 0 ? (samples * 1_000) / this.sampleRate : 0;
  }
}
