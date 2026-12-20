import { AUDIO_FORMAT } from '@pressay/contracts';

import type {
  VoiceCaptureTiming,
  VoiceCaptureClock,
  VoiceStopRequest,
} from '../../shared/ipc-contract.js';
import { DeviceLiveGate } from './device-live-gate.js';
import { MicrophoneCapture } from './microphone-capture.js';
import { PcmFramer } from './pcm-framer.js';

interface CaptureCallbacks {
  readCaptureClock?: (() => Promise<VoiceCaptureClock | null>) | undefined;
  isClosed(): boolean;
  onError(): void;
  onLevel(level: number, activity?: number): void;
  onCapturing(timing: VoiceCaptureTiming): void;
  onFrame(frame: Uint8Array, realSampleCount: number): void;
}

/** Manage the equipment for one-time audio capture, enable gate control, and perform PCM frame division and sealing. */
export class RunCapture {
  private microphone: MicrophoneCapture | null = null;
  private isSealed = true;
  private capturing = false;
  /** Audio capture device startup sample judgment at the beginning of the process; the sample is temporarily stored before being released as is. */
  private liveGate: DeviceLiveGate | null = null;
  /** The segment duration recorded when the first audio sample arrives will be reported together with the determination of the actual speaking point. */
  private startupTiming: { micOpenMs: number; firstSampleMs: number } | null = null;
  private captureSampleRate: number = AUDIO_FORMAT.sampleRateHz;
  private readonly pcm: PcmFramer;

  constructor(private readonly callbacks: CaptureCallbacks) {
    this.pcm = new PcmFramer((frame, realSampleCount) =>
      this.callbacks.onFrame(frame, realSampleCount),
    );
  }

  get sealed(): boolean {
    return this.isSealed;
  }

  get hasPendingSamples(): boolean {
    return this.pcm.hasPendingSamples;
  }

  seal(onSealed: () => void, request?: VoiceStopRequest): void {
    const complete = (): void => {
      this.isSealed = true;
      // Retain all temporary samples when stopping before judgment, without triggering an announcement for the speaker.
      const gate = this.liveGate;
      this.liveGate = null;
      if (gate) this.pushGated(gate.flush(), this.captureSampleRate);
      this.pcm.flush();
      this.releaseMicrophone();
      onSealed();
    };
    const microphone = this.microphone;
    if (microphone) {
      void microphone.seal(request).then(
        () => {
          if (this.callbacks.isClosed() || this.microphone !== microphone) return;
          complete();
        },
        () => this.callbacks.onError(),
      );
    } else {
      complete();
    }
  }

  discard(): void {
    this.pcm.discard();
    this.liveGate = null;
    this.releaseMicrophone();
  }

  private lastMeterAt = -Infinity;

  async open(deviceId: string | null): Promise<void> {
    const micOpenStartedAt = performance.now();
    this.isSealed = false;
    const liveGate = new DeviceLiveGate();
    this.liveGate = liveGate;
    const microphone = new MicrophoneCapture(
      (input, sampleRate) => {
        if (this.callbacks.isClosed() || this.microphone !== microphone) return;
        this.captureSampleRate = sampleRate;
        if (!this.startupTiming) {
          const blockMs = (input.length / sampleRate) * 1_000;
          this.startupTiming = {
            micOpenMs: microphone.micOpenMs,
            firstSampleMs: Math.max(0, Math.round(performance.now() - micOpenStartedAt - blockMs)),
          };
        }
        const meter = microphone.meter();
        const meterNow = performance.now();
        if (meterNow - this.lastMeterAt >= 50) {
          this.lastMeterAt = meterNow;
          this.callbacks.onLevel(meter.level, meter.activity);
        }
        this.pushGated(liveGate.push(input, sampleRate), sampleRate);
      },
      () => this.callbacks.onError(),
      this.callbacks.readCaptureClock,
    );
    this.microphone = microphone;
    try {
      await microphone.open(deviceId);
    } catch (error) {
      this.releaseMicrophone();
      throw error;
    }
  }

  /** The samples for gating release enter the frames in order; after the real microphone on/off point is determined, report `T_speak` times. */
  private pushGated(output: ReturnType<DeviceLiveGate['push']>, sampleRate: number): void {
    if (
      output.decision &&
      !this.capturing &&
      !this.callbacks.isClosed() &&
      output.release.length > 0
    ) {
      this.capturing = true;
      const startup = this.startupTiming ?? { micOpenMs: 0, firstSampleMs: 0 };
      this.callbacks.onCapturing({
        ...startup,
        deviceLiveMs: startup.firstSampleMs + output.decision.liveOffsetMs,
        liveReason: output.decision.reason,
        trimmedMs: output.decision.trimmedMs,
      });
    }
    for (const block of output.release) this.pcm.push(block, sampleRate);
  }

  private releaseMicrophone(): void {
    this.microphone?.dispose();
    this.microphone = null;
  }
}
