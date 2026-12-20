import type { VoiceCaptureClock, VoiceStopRequest } from '../../shared/ipc-contract.js';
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
  private readonly pending: Extract<CaptureMessage, { type: 'samples' }>[] = [];
  private stoppedByOwner = false;
  private clockRead: Promise<void> | null = null;
  private anchor: { frame: number; clock: VoiceCaptureClock } | null = null;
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
    private readonly readClock?: () => Promise<VoiceCaptureClock | null>,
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
        if (this.readClock) {
          // Worklet messages and the stop IPC travel over independent queues. Keep an uncommitted
          // tail until a later ordered key snapshot proves it precedes any stop gesture.
          this.pending.push(data);
          const end = data.startFrame + data.samples.length;
          if (end - this.pending[0]!.startFrame > audioContext.sampleRate * 2) {
            this.onError();
            return;
          }
          if (!this.sealing && !this.stoppedByOwner && this.anchor) {
            const frame = this.anchor.frame;
            this.release(frame, false);
            if (end - frame >= audioContext.sampleRate / 25) this.sampleClock(node);
          }
          return;
        }
        const length = Math.min(data.samples.length, Math.max(0, this.stopFrame - data.startFrame));
        if (length > 0) this.onSamples(data.samples.subarray(0, length), audioContext.sampleRate);
      };
      this.sampleClock(node);
      this.source = audioContext.createMediaStreamSource(stream);
      this.source.connect(node);
      this.meterSource = new VoiceMeter(audioContext, this.source);
      node.connect(audioContext.destination);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  private sampleClock(node: AudioWorkletNode): void {
    if (!this.readClock || this.clockRead || this.closed) return;
    // Pair the native observation with the last frame already produced *before* the IPC. Never
    // advance to the receipt time, which could be arbitrarily late if either process is busy.
    const frame = Math.floor(node.context.currentTime * node.context.sampleRate);
    this.clockRead = this.readClock()
      .then((clock) => {
        if (this.closed || this.node !== node) return;
        if (!clock) throw new Error('Capture clock unavailable');
        if (!clock.capturing) this.stoppedByOwner = true;
        if (!this.anchor || (!this.sealing && clock.capturing)) this.anchor = { frame, clock };
        if (!this.sealing && clock.capturing) this.release(frame, false);
      })
      .catch(() => {
        if (!this.closed && !this.sealing) this.onError();
      })
      .finally(() => {
        this.clockRead = null;
      });
  }

  private release(through: number, final: boolean): void {
    while (!this.closed && this.pending.length) {
      const block = this.pending[0]!;
      if (!final && block.startFrame + block.samples.length > through) return;
      this.pending.shift();
      const count = Math.min(block.samples.length, through - block.startFrame);
      if (count > 0)
        this.onSamples(block.samples.subarray(0, count), this.node!.context.sampleRate);
    }
  }

  private async drain(request?: VoiceStopRequest): Promise<void> {
    if (!this.readClock) return;
    if (request) {
      if (!this.anchor) await this.clockRead;
      if (this.closed || !this.node) return;
      const anchor = this.anchor;
      if (!anchor) throw new Error('Capture clock unavailable');
      const observed =
        request.clockId === 'main-monotonic'
          ? anchor.clock.mainAtTicks
          : anchor.clock.native?.clockId === request.clockId
            ? anchor.clock.native.atTicks
            : null;
      if (observed === null || !Number.isFinite(request.stopAtTicks))
        throw new Error('Capture clock changed');
      const elapsed = request.stopAtTicks - observed;
      const through = anchor.frame + Math.floor((elapsed * this.node.context.sampleRate) / 1000);
      this.stopFrame = Math.min(this.stopFrame, through);
    }
    this.release(this.stopFrame, true);
  }

  /** The shutdown takes effect immediately; sealing the downstream PCM is allowed only after the message port is empty. */
  seal(request?: VoiceStopRequest): Promise<void> {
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
        this.sealed = null;
        void this.drain(request)
          .finally(() => {
            clearTimeout(timer);
            this.dispose();
          })
          .then(resolve, reject);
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
    this.pending.length = 0;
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
