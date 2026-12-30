import { EventEmitter } from 'node:events';
import type { SpeechFlowServerMessage, SpeechRunConfig } from '@pressay/contracts';
import type { FlowTransport } from './speech-flow-session.js';

type Result = Extract<SpeechFlowServerMessage, { type: 'refined' }>;

// Keep admission, context decryption, formatting, revocation and settlement in the
// same session as the WebSocket flow. Only the terminal message leaves this request.
export class FileResponseTransport extends EventEmitter implements FlowTransport {
  readonly OPEN = 1;
  closed = false;
  reason?: string;
  private resolve!: (value: Result | null) => void;
  private readonly result = new Promise<Result | null>((resolve) => {
    this.resolve = resolve;
  });
  get readyState() {
    return this.closed ? 3 : this.OPEN;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.resolve(null);
    this.emit('close');
  }

  send(data: string, callback?: (error?: Error) => void): void {
    if (this.closed) return callback?.(new Error('File response closed'));
    const message: SpeechFlowServerMessage = JSON.parse(data);
    if (message.type === 'ready') {
      // Let handleStart install the complete transcript before stopping.
      queueMicrotask(() => {
        if (!this.closed) this.emit('message', Buffer.from('{"type":"stop"}'), false);
      });
    } else if (message.type === 'refined') this.resolve(message);
    else if (message.type === 'error') {
      this.reason = message.reason;
      this.resolve(null);
    }
    callback?.();
  }

  refine(config: SpeechRunConfig): Promise<Result | null> {
    this.emit('message', Buffer.from(JSON.stringify({ type: 'start', config })), false);
    return this.result;
  }
}
