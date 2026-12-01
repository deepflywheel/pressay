import { AUDIO_FORMAT, SPEECH_FLOW_AUDIO_FRAME_MS } from '@pressay/contracts';

const FRAME_SAMPLES = (AUDIO_FORMAT.sampleRateHz * SPEECH_FLOW_AUDIO_FRAME_MS) / 1_000;

/** Continuous resampling to fixed-length PCM16 frames, reporting the actual number of samples at the same time of capping. */
export class PcmFramer {
  private residual: number[] = [];
  private resampleSource: number[] = [];
  private resamplePosition = 0;
  private resampleInputRate = 0;

  constructor(private readonly onFrame: (frame: Uint8Array, realSampleCount: number) => void) {}

  get hasPendingSamples(): boolean {
    return this.residual.length !== 0 || this.resampleSource.length !== 0;
  }

  discard(): void {
    this.residual = [];
    this.resampleSource = [];
    this.resamplePosition = 0;
    this.resampleInputRate = 0;
  }

  push(input: Float32Array, inputSampleRate: number): void {
    const ratio = inputSampleRate / AUDIO_FORMAT.sampleRateHz;
    if (ratio <= 1.001) {
      for (const sample of input) this.residual.push(sample);
    } else {
      if (this.resampleInputRate !== inputSampleRate) {
        this.resampleSource = [];
        this.resamplePosition = 0;
        this.resampleInputRate = inputSampleRate;
      }
      for (const sample of input) this.resampleSource.push(sample);
      while (this.resamplePosition + 1 < this.resampleSource.length) {
        const left = Math.floor(this.resamplePosition);
        const right = left + 1;
        const weight = this.resamplePosition - left;
        this.residual.push(
          (this.resampleSource[left] ?? 0) * (1 - weight) +
            (this.resampleSource[right] ?? 0) * weight,
        );
        this.resamplePosition += ratio;
      }
      const consumed = Math.min(
        Math.floor(this.resamplePosition),
        Math.max(0, this.resampleSource.length - 1),
      );
      if (consumed > 0) {
        this.resampleSource.splice(0, consumed);
        this.resamplePosition -= consumed;
      }
    }
    while (this.residual.length >= FRAME_SAMPLES) {
      this.emitFrame(this.residual.splice(0, FRAME_SAMPLES));
    }
  }

  private flushResampler(): void {
    if (this.resampleSource.length === 0 || this.resampleInputRate <= AUDIO_FORMAT.sampleRateHz)
      return;
    const ratio = this.resampleInputRate / AUDIO_FORMAT.sampleRateHz;
    while (this.resamplePosition < this.resampleSource.length) {
      const left = Math.floor(this.resamplePosition);
      const right = Math.min(left + 1, this.resampleSource.length - 1);
      const weight = this.resamplePosition - left;
      this.residual.push(
        (this.resampleSource[left] ?? 0) * (1 - weight) +
          (this.resampleSource[right] ?? 0) * weight,
      );
      this.resamplePosition += ratio;
    }
    this.resampleSource = [];
    this.resamplePosition = 0;
  }

  flush(): void {
    this.flushResampler();
    while (this.residual.length > 0) {
      const samples = this.residual.splice(0, FRAME_SAMPLES);
      // provider requires a complete 20ms frame; the added silence does not count towards the local recording.
      const realSampleCount = samples.length;
      while (samples.length < FRAME_SAMPLES) samples.push(0);
      this.emitFrame(samples, realSampleCount);
    }
  }

  private emitFrame(samples: readonly number[], realSampleCount = samples.length): void {
    const frame = new Uint8Array(samples.length * 2);
    const view = new DataView(frame.buffer);
    for (let index = 0; index < samples.length; index += 1) {
      const sample = Math.max(-1, Math.min(1, samples[index] ?? 0));
      view.setInt16(index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    }
    this.onFrame(frame, realSampleCount);
  }
}
