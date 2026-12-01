import { VoiceMeter } from './voice-meter.js';

import { AUDIO_FORMAT } from '@pressay/contracts';
import processorUrl from './capture-processor.js?url&no-inline';

let sharedContext: AudioContext | null = null;
const modules = new WeakMap<AudioContext, Promise<void>>();

function context(): AudioContext {
  if (!sharedContext || sharedContext.state === 'closed') {
    sharedContext = new AudioContext({ sampleRate: AUDIO_FORMAT.sampleRateHz });
  }
  return sharedContext;
}

type CaptureMessage =
  | { type: 'samples'; samples: Float32Array; startFrame: number }
  | { type: 'sealed' };

/** Each audio capture uses its own input and message ports; the shared context does not hold any run data. */
export class MicrophoneCapture {
  private closed = false;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private stopFrame = Infinity;
  private sealing: Promise<void> | null = null;
  private sealed: (() => void) | null = null;
  private openedMs = 0;
  private meterSource: VoiceMeter | null = null;

  meter(): { level: number; activity: number } {
    return this.meterSource?.read() ?? { level: 0, activity: 0 };
  }

  get micOpenMs(): number {
    return this.openedMs;
  }

  constructor(
    private readonly onSamples: (samples: Float32Array, sampleRate: number) => void,
    private readonly onError: () => void,
  ) {}

  async open(deviceId: string | null): Promise<void> {
    const audioContext = context();
    let loaded = modules.get(audioContext);
    if (!loaded) {
      loaded = audioContext.audioWorklet.addModule(processorUrl).catch((error: unknown) => {
        modules.delete(audioContext);
        throw error;
      });
      modules.set(audioContext, loaded);
    }
    // Load and restore first to avoid leaving tracks returned by getUserMedia in parallel in case of any failure.
    await Promise.all([
      loaded,
      audioContext.state === 'suspended' ? audioContext.resume() : undefined,
    ]);
    if (this.closed) return;
    const openingAt = performance.now();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });
    this.openedMs = Math.round(performance.now() - openingAt);
    if (this.closed) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    this.stream = stream;
    try {
      const node = new AudioWorkletNode(audioContext, 'pressay-capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: 'explicit',
      });
      this.node = node;
      node.onprocessorerror = () => {
        if (!this.closed) this.onError();
      };
      node.port.onmessage = ({ data }: MessageEvent<CaptureMessage>) => {
        if (this.closed) return;
        if (data.type === 'sealed') {
          this.sealed?.();
          return;
        }
        const length = Math.min(data.samples.length, Math.max(0, this.stopFrame - data.startFrame));
        if (length > 0) this.onSamples(data.samples.subarray(0, length), audioContext.sampleRate);
      };
      this.source = audioContext.createMediaStreamSource(stream);
      this.source.connect(node);
      this.meterSource = new VoiceMeter(audioContext, this.source);
      node.connect(audioContext.destination);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  /** The shutdown takes effect immediately; sealing the downstream PCM is allowed only after the message port is empty. */
  seal(): Promise<void> {
    if (this.sealing) return this.sealing;
    const node = this.node;
    if (!node || this.closed) {
      this.dispose();
      return Promise.resolve();
    }
    this.stopFrame = Math.floor(node.context.currentTime * node.context.sampleRate);
    this.stopInput();
    this.sealing = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.sealed = null;
        this.dispose();
        reject(new Error('采音封口超时'));
      }, 1_000);
      this.sealed = () => {
        clearTimeout(timer);
        this.sealed = null;
        this.dispose();
        resolve();
      };
      node.port.postMessage({ type: 'seal' });
    });
    return this.sealing;
  }

  private stopInput(): void {
    this.meterSource?.dispose();
    this.meterSource = null;
    this.source?.disconnect();
    this.source = null;
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
  }

  dispose(): void {
    this.closed = true;
    this.stopInput();
    if (this.node) {
      this.node.onprocessorerror = null;
      this.node.port.onmessage = null;
      // It is necessary to terminate the active state of the processor, not just disconnect the graph on the renderer side.
      this.node.port.postMessage({ type: 'seal' });
      this.node.port.close();
      this.node.disconnect();
      this.node = null;
    }
    this.sealed?.();
  }
}
