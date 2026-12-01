export interface VoiceDrive {
  level: number;
  activity: number;
}

/** Mean byte spectrum of the overall vocal range; position does not correspond to the vocal column. */
export function vocalStrength(data: Uint8Array, sampleRate: number, fftSize: number): number {
  const first = Math.max(1, Math.round((((14 * 16000) / 2048) * fftSize) / sampleRate));
  const last = Math.min(
    data.length - 1,
    Math.round((((140 * 16000) / 2048) * fftSize) / sampleRate),
  );
  let sum = 0;
  for (let i = first; i <= last; i++) sum += data[i]!;
  return sum / Math.max(1, last - first + 1) / 255;
}
const clamp = (value: number, low = 0, high = 1): number => Math.min(high, Math.max(low, value));

/** Three observations averaged, background noise following, and human voice enhancement, with the lifecycle bound to one voice activation. */
export class VoiceEnvelope {
  private floor = 0;
  private height = 2;
  private observations: number[] = [];
  private previous = -Infinity;
  private drive: VoiceDrive = { level: 0, activity: 0 };
  constructor(private readonly random: () => number = Math.random) {}
  sample(raw: number, now: number): VoiceDrive {
    this.observations.push(Number.isFinite(raw) ? clamp(raw) : 0);
    if (this.observations.length > 3) this.observations.shift();
    if (now - this.previous < 50) return this.drive;
    const dt = this.previous === -Infinity ? 50 : Math.min(200, now - this.previous);
    this.previous = now;
    const average =
      this.observations.reduce((sum, value) => sum + value, 0) / this.observations.length;
    const follow = average <= this.floor + 0.01 ? 0.06 : 0.002;
    this.floor = Math.min(
      0.35,
      this.floor + (average - this.floor) * (1 - Math.pow(1 - follow, dt / 50)),
    );
    const activity = Math.max(0, average - this.floor - 0.006);
    let enhanced = 0;
    if (activity > 0) {
      const jitter = (amount: number): number => (this.random() * 2 - 1) * amount;
      if (activity < 0.03) enhanced = 0.12 + (activity / 0.03) * 0.18 + this.random() * 0.03;
      else if (activity < 0.1)
        enhanced = clamp(0.36 + ((activity - 0.03) / 0.07) * 0.42 + jitter(0.1), 0.31, 0.79);
      else {
        const voice = clamp((activity - 0.1) / 0.9);
        let strength = clamp(Math.pow(voice, 0.25) + jitter(Math.max(0.15, voice * 0.25)));
        if (voice > 0.4) strength = clamp(strength * (1.4 + jitter(0.2)));
        enhanced = clamp(0.55 + 0.4 * strength + jitter(0.1), 0.45, 1);
      }
      enhanced = Math.max(0.12, enhanced);
    }
    this.height += (2 + Math.round(16 * enhanced) - this.height) * 0.85;
    this.drive = { level: (Math.round(this.height) - 2) / 16, activity };
    return this.drive;
  }
}

export class VoiceMeter {
  private readonly analyser: AnalyserNode;
  private readonly data: Uint8Array<ArrayBuffer>;
  private readonly envelope = new VoiceEnvelope();
  private previous = -Infinity;
  private drive: VoiceDrive = { level: 0, activity: 0 };
  constructor(context: AudioContext, source: AudioNode) {
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0.7;
    this.data = new Uint8Array(this.analyser.frequencyBinCount);
    source.connect(this.analyser);
  }
  read(): VoiceDrive {
    const now = performance.now();
    if (now - this.previous >= 16) {
      this.previous = now;
      this.analyser.getByteFrequencyData(this.data);
      this.drive = this.envelope.sample(
        vocalStrength(this.data, this.analyser.context.sampleRate, this.analyser.fftSize),
        now,
      );
    }
    return this.drive;
  }
  dispose(): void {
    this.analyser.disconnect();
  }
}
