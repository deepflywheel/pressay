import { afterEach, beforeEach, vi } from 'vitest';
import type { SpeechErrorCode } from '@deepflywheel/speech/client';
import type {
  AudioChannel,
  AudioChannelCallbacks,
} from '../../../src/renderer/audio/audio-channel.js';
import type {
  DesktopBridge,
  SpeechHostEvent,
  VoiceChannelTicket,
} from '../../../src/shared/ipc-contract.js';

const speech = {
  open: vi.fn<
    () => Promise<void | { supportsAudioProgress: boolean } | { errorCode: SpeechErrorCode }>
  >(),
  send: vi.fn(),
  finish: vi.fn<() => Promise<'finalized' | 'closed' | 'timeout'>>(),
  abort: vi.fn(),
  listener: null as ((event: SpeechHostEvent) => void) | null,
  emit(event: SpeechHostEvent) {
    this.listener?.(event);
  },
};

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readonly sent: unknown[] = [];
  readyState = FakeWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(value: unknown): void {
    if (this.readyState !== FakeWebSocket.OPEN) throw new Error('WebSocket 尚未打开');
    this.sent.push(value);
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
  }
}

function ticket(provider: 'soniox' | 'bailian' = 'soniox'): VoiceChannelTicket {
  return {
    url: `wss://pressay.invalid/ws/${provider}`,
    runId: 'run-1',
    serverRunId: 'wire-run-1',
    microphoneDeviceId: null,
    config: {
      mode: 'dictation',
      outputLanguage: 'auto',
      spokenLanguages: ['zh', 'en'],
      vocabulary: [{ word: 'DeepFlywheel', heardAs: ['deep fly wheel'] }],
    },
    speechProvider: provider,
  };
}

type MockedCallbacks = {
  [Key in keyof AudioChannelCallbacks]: ReturnType<typeof vi.fn>;
};

function callbacks(alternate: VoiceChannelTicket | null = null): MockedCallbacks {
  return {
    onTranscript: vi.fn(),
    onStableTranscript: vi.fn(),
    onDraft: vi.fn(),
    onRefining: vi.fn(),
    onAsrFinished: vi.fn(),
    onResult: vi.fn(),
    onError: vi.fn(),
    onLevel: vi.fn(),
    onCapturing: vi.fn(),
    onRuntime: vi.fn(),
    onContextReady: vi.fn(),
    onAlternateGrant: vi.fn().mockResolvedValue(alternate),
    onReconnectTicket: vi.fn().mockResolvedValue({ ticket: null, retryable: true }),
    onChannelReconnected: vi.fn(),
    onForcedStop: vi.fn(),
  };
}

async function establish(index = 0): Promise<FakeWebSocket> {
  const socket = FakeWebSocket.instances[index]!;
  socket.open();
  socket.onmessage?.({ data: JSON.stringify({ type: 'ready', runId: 'run-1' }) });
  await Promise.resolve();
  await Promise.resolve();
  return socket;
}

/** AudioChannel's system online events: AudioChannel only uses the online/offline listeners for the window. */
const network = {
  listeners: new Map<string, Set<() => void>>(),
  dispatch(event: 'online' | 'offline'): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener();
  },
  count(event: 'online' | 'offline'): number {
    return this.listeners.get(event)?.size ?? 0;
  },
};

let testNow = Date.now();

export function setupAudioChannelTest(): void {
  beforeEach(() => {
    vi.useFakeTimers();
    testNow += 120_000;
    vi.setSystemTime(testNow);
    FakeWebSocket.instances = [];
    network.listeners.clear();
    speech.open.mockReset().mockResolvedValue();
    speech.send.mockReset();
    speech.finish.mockReset().mockResolvedValue('finalized');
    speech.abort.mockReset();
    speech.listener = null;
    vi.stubGlobal('window', {
      addEventListener: (event: 'online' | 'offline', listener: () => void) => {
        network.listeners.set(event, new Set([...(network.listeners.get(event) ?? []), listener]));
      },
      removeEventListener: (event: 'online' | 'offline', listener: () => void) => {
        network.listeners.get(event)?.delete(listener);
      },
      pressay: {
        voice: {
          openSpeech: speech.open,
          sendSpeechAudio: speech.send,
          finishSpeech: speech.finish,
          abortSpeech: speech.abort,
          onSpeechEvent: (listener: (event: SpeechHostEvent) => void) => {
            speech.listener = listener;
            return () => {
              if (speech.listener === listener) speech.listener = null;
            };
          },
        },
      } as unknown as DesktopBridge,
    });
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
}

export { FakeWebSocket, callbacks, establish, network, speech, ticket };

export function pushPcmSamples(channel: AudioChannel, samples: Float32Array, rate: number): void {
  const { capture } = channel as unknown as {
    capture: { pcm: { push(input: Float32Array, rate: number): void } };
  };
  capture.pcm.push(samples, rate);
}

export function emitPcmFrame(channel: AudioChannel, sampleCount = 320): void {
  const { capture } = channel as unknown as {
    capture: { pcm: { emitFrame(samples: readonly number[]): void } };
  };
  capture.pcm.emitFrame(new Array<number>(sampleCount).fill(0.25));
}
