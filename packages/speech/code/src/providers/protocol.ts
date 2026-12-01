import type {
  SpeechErrorCode,
  SpeechFinalEvent,
  SpeechPartialEvent,
  SpeechProvider,
  SpeechRecognitionContext,
} from '../contract.js';

/** Standard events decoded from the provider agreement; the order refers to the delivery sequence. */
export type ProviderEvent =
  | { readonly type: 'ready' }
  | { readonly type: 'audio_progress'; readonly processedAudioMs: number }
  | ({ readonly type: 'partial' } & SpeechPartialEvent)
  | ({ readonly type: 'final' } & SpeechFinalEvent)
  | { readonly type: 'finalized' }
  | {
      readonly type: 'error';
      readonly code: SpeechErrorCode;
      readonly message: string;
      readonly retryable: boolean;
    };

export interface ProviderSessionConfig {
  readonly provider: SpeechProvider;
  readonly model: string;
  readonly languageHintsStrict?: boolean;
  readonly enableEndpointDetection?: boolean;
  readonly credentialSecret: string;
  readonly websocketUrl: string;
  readonly sampleRateHz: number;
  readonly languageHints: readonly string[];
  readonly context?: SpeechRecognitionContext;
}

/**
 * A provider agreement state machine with one instance per flow.
 * Only protocol encoding and decoding; queues, timeouts, final states, and event suppression are handled by the shared stream.
 */
export interface ProviderSession {
  /** The Adapter for handling progress declares an input sampling rate for verifying the upper bound of progress. */
  readonly audioProgressSampleRateHz?: number;
  readonly binaryMessages?: boolean;
  /**
   * Return the complete connection URL string. Trusted clients can interact across Electron, browsers, and React Native.
   * Run; the property getter built into RN's URL polyfill directly throws an error, hence the protocol layer
   * Do not rely on WHATWG URL objects.
   */
  buildUrl(): string;
  headers(): Record<string, string> | undefined;
  /**
   * Unable to set the runtime (browser) connection header to carry a list of sub-protocols for the same credential.
   * The absence indicates that this provider does not have a handshake authentication mechanism for this type of runtime; runtime environments that can set headers do not read it.
   */
  subprotocols?(): readonly string[] | undefined;
  /** Initialization message sent immediately after WebSocket connection is open. */
  openMessages(): readonly string[];
  /** true indicates that the system is ready as soon as the initialization message is sent; false indicates waiting for the decode process to produce a ready event. */
  readyOnOpen(): boolean;
  /** null indicates that the provider protocol adapter is merging too short client frames. */
  encodeAudio(frame: Uint8Array): Uint8Array | string | null;
  /** Finish emptying the audio tail frame from the provider adapter before completion. */
  flushAudio?(): Uint8Array | string | null;
  /** Finish: The sequence of provider messages that need to be sent as a barrier. */
  finishMessages(): readonly (string | Uint8Array)[];
  /** Parse a provider message; the provider payload must not cross this boundary. */
  decode(value: unknown): readonly ProviderEvent[];
  /** Only the provider agreement can interpret whether a normal shutdown represents an end confirmation. */
  decodeClose?(code?: number): readonly ProviderEvent[];
}
