import { SPEECH_FLOW_AUDIO_FRAME_MS, SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS } from '@pressay/contracts';

const MAX_CANDIDATE_FRAMES = SPEECH_FLOW_PRE_READY_AUDIO_MAX_MS / SPEECH_FLOW_AUDIO_FRAME_MS;
const MAX_PENDING_WRITES = 250;

interface RecordingOutput {
  onRecordingFrame?(sequence: number, frame: Uint8Array): Promise<void>;
  onRecordingSeal?(complete: boolean, frames: number, samples: number): Promise<void>;
}

/** Manage the memory recording of a single task, write it after confirmation, and seal the file. */
export class RunRecording {
  private isConfirmed = false;
  private sequence = 0;
  private sampleCount = 0;
  private candidate: Uint8Array[] = [];
  private readonly writes = new Set<Promise<void>>();
  private sealedWrite: Promise<void> | null = null;

  constructor(
    private readonly output: RecordingOutput,
    private readonly onError: (message: string, stage: 'write' | 'seal') => void,
  ) {}

  get confirmed(): boolean {
    return this.isConfirmed;
  }

  get samples(): number {
    return this.sampleCount;
  }

  get sealed(): boolean {
    return this.sealedWrite !== null;
  }

  confirm(onConfirmed: () => void): boolean {
    if (this.isConfirmed) return false;
    this.isConfirmed = true;
    onConfirmed();
    for (const frame of this.candidate) this.persist(frame);
    this.discardCandidate();
    return true;
  }

  push(frame: Uint8Array, realSampleCount: number): void {
    if (!this.output.onRecordingFrame) return;
    if (this.isConfirmed) {
      this.persist(frame.slice(0, realSampleCount * 2));
    } else if (this.candidate.length >= MAX_CANDIDATE_FRAMES) {
      this.onError('candidate recording capacity exceeded', 'write');
    } else {
      this.candidate.push(frame.slice(0, realSampleCount * 2));
    }
  }

  discardCandidate(): void {
    this.candidate = [];
  }

  seal(complete: boolean): Promise<void> {
    if (!this.isConfirmed) return Promise.resolve();
    this.sealedWrite ??= Promise.all([...this.writes]).then(() =>
      this.output.onRecordingSeal?.(complete, this.sequence, this.sampleCount),
    );
    // Even without the caller waiting, the sealing error must prevent automatic recovery.
    void this.sealedWrite.catch(() => this.onError('recording persistence failed', 'seal'));
    return this.sealedWrite;
  }

  private persist(frame: Uint8Array): void {
    if (!this.output.onRecordingFrame) return;
    if (this.writes.size >= MAX_PENDING_WRITES) {
      this.onError('recording writer stalled', 'write');
      return;
    }
    this.sampleCount += frame.byteLength / 2;
    const write = this.output.onRecordingFrame(this.sequence++, frame);
    this.writes.add(write);
    void write
      .catch(() => this.onError('recording persistence failed', 'write'))
      .finally(() => this.writes.delete(write));
  }
}
