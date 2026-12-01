/**
 * Bounded PCM buffer before WebSocket handshake with upstream ASR is completed.
 *
 * The microphone must start recording immediately when the user presses the voice button; networking can only occur in parallel with the microphone operation, and cannot be a prerequisite for microphone operation.
 * Explicit failure when exceeding the limit, no silent deletion of the beginning or middle of the voice.
 */
export class AudioPrebuffer {
  private chunks: ArrayBuffer[] = [];
  private byteLength = 0;

  constructor(private readonly maxBytes: number) {}

  append(chunk: ArrayBuffer): void {
    if (this.byteLength + chunk.byteLength > this.maxBytes) {
      throw new Error('pre_ready_audio_overflow');
    }
    this.chunks.push(chunk);
    this.byteLength += chunk.byteLength;
  }

  flush(send: (chunk: ArrayBuffer) => void): void {
    for (const chunk of this.chunks) send(chunk);
    this.clear();
  }

  clear(): void {
    this.chunks = [];
    this.byteLength = 0;
  }

  get size(): number {
    return this.byteLength;
  }
}
