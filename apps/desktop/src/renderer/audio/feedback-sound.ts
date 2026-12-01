import type { FeedbackSound } from '../../shared/ipc-contract.js';

const SOUND_URLS: Record<FeedbackSound, string> = {
  'ready-to-speak': new URL('./sounds/ready-to-speak.wav', import.meta.url).href,
  'refinement-complete': new URL('./sounds/refinement-complete.wav', import.meta.url).href,
  'attention-required': new URL('./sounds/attention-required.wav', import.meta.url).href,
};

type SoundContext = Pick<
  AudioContext,
  'currentTime' | 'destination' | 'createGain' | 'createBufferSource' | 'decodeAudioData' | 'resume'
>;
type AssetLoader = (source: string) => Promise<ArrayBuffer>;

interface ActiveSound {
  readonly source: AudioBufferSourceNode;
  readonly gain: GainNode;
  readonly startedAt: number;
}

async function loadAsset(source: string): Promise<ArrayBuffer> {
  const response = await fetch(source);
  if (!response.ok) throw new Error('feedback sound asset unavailable');
  return response.arrayBuffer();
}

/** The main process has trigger semantics; this adapter preloads three tones and hands over according to the audio clock. */
export class FeedbackSoundPlayer {
  private readonly context: SoundContext;
  private readonly buffers: Record<FeedbackSound, Promise<AudioBuffer | null>>;
  private active: ActiveSound | null = null;
  private request = 0;

  constructor(
    contextFactory: () => SoundContext = () => new AudioContext(),
    load: AssetLoader = loadAsset,
  ) {
    this.context = contextFactory();
    this.buffers = Object.fromEntries(
      Object.entries(SOUND_URLS).map(([sound, source]) => [
        sound,
        load(source)
          .then((bytes) => this.context.decodeAudioData(bytes))
          .catch(() => null),
      ]),
    ) as Record<FeedbackSound, Promise<AudioBuffer | null>>;
  }

  play(sound: FeedbackSound): void {
    // The loading and recovery may be out of order, and old receipts cannot overwrite new receipts.
    const request = ++this.request;
    void this.playLatest(sound, request).catch(() => undefined);
  }

  private async playLatest(sound: FeedbackSound, request: number): Promise<void> {
    const [buffer] = await Promise.all([this.buffers[sound], this.context.resume()]);
    if (!buffer || request !== this.request) return;
    const now = this.context.currentTime;
    const source = this.context.createBufferSource();
    const gain = this.context.createGain();
    source.buffer = buffer;
    source.connect(gain);
    gain.connect(this.context.destination);
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1, now + 0.004);

    if (this.active) {
      const previous = this.active;
      // When the receipt is received again within 4ms, fade in and fade out continuously from the incomplete state.
      const level = Math.min(1, Math.max(0, (now - previous.startedAt) / 0.004));
      previous.gain.gain.cancelScheduledValues(now);
      previous.gain.gain.setValueAtTime(level, now);
      previous.gain.gain.linearRampToValueAtTime(0, now + 0.008);
      previous.source.stop(now + 0.008);
    }
    const active: ActiveSound = { source, gain, startedAt: now };
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      if (this.active === active) this.active = null;
    };
    source.start(now);
    this.active = active;
  }
}

let sharedPlayer: FeedbackSoundPlayer | null = null;

/** The sound rendering engine only launches one player; the purely visual surface does not create an audio context. */
export function getFeedbackSoundPlayer(): FeedbackSoundPlayer {
  sharedPlayer ??= new FeedbackSoundPlayer();
  return sharedPlayer;
}
