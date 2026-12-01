import { isProviderHost, parseWssHostname } from './profile.js';
import {
  legacySpeechClientGrantSchema,
  SpeechError,
  speechClientGrantSchema,
  type LegacySpeechClientGrant,
  type SpeechClientGrant,
  type SpeechProvider,
  type SpeechRecognitionContext,
  type SpeechStream,
  type SpeechStreamHandlers,
} from './contract.js';
import { createProviderSession } from './providers/factory.js';
import { InternalSpeechStream, validateStreamOptions } from './stream.js';
import { createBrowserSocket } from './transport/browser-socket.js';
import { createReactNativeSocket, isReactNativeRuntime } from './transport/react-native-socket.js';
import type { SpeechSocketFactory } from './transport/socket.js';

const CLOCK_SKEW_TOLERANCE_MS = 30_000;

interface CommonConnectOptions {
  readonly languageHintsStrict?: boolean;
  readonly enableEndpointDetection?: boolean;
  readonly sampleRateHz: number;
  readonly languageHints?: readonly string[];
  readonly context?: SpeechRecognitionContext;
  readonly handlers: SpeechStreamHandlers;
  readonly maxPendingFrames?: number;
  readonly connectTimeoutMs?: number;
}

export type ConnectSpeechClientGrantOptions = CommonConnectOptions &
  (
    | { readonly grant: SpeechClientGrant; readonly provider?: never; readonly model?: never }
    | {
        /** Legacy caller compatibility phase; new callers must use self-descriptive grants. */
        readonly grant: LegacySpeechClientGrant;
        readonly provider: SpeechProvider;
        readonly model: string;
      }
  );

/**
 * Trusted client runtime entry for direct-grant product:
 * Self-described short-term grant issued by the product backend, directly connected to the provider. Provider, model, region, and endpoint.
 * All are bound by grant; business calls only provide the language and explicit context of this recognition.
 */
export function connectSpeechStreamWithGrant(
  options: ConnectSpeechClientGrantOptions,
): SpeechStream {
  // RN's WebSocket support handles connection headers, capable of carrying providers that require Authorization;
  // The browser runtime has no header, and only follows the list of sub-protocols declared by the vendor. If neither is available, a fail-fast mechanism is triggered.
  return connectSpeechStreamWithGrantUsingSocket(
    options,
    isReactNativeRuntime() ? createReactNativeSocket : createBrowserSocket,
  );
}

/** Shared verification and protocol entry; the platform runtime only injects its own WebSocket transport. */
export function connectSpeechStreamWithGrantUsingSocket(
  options: ConnectSpeechClientGrantOptions,
  socketFactory: SpeechSocketFactory,
): SpeechStream {
  const fullGrant = speechClientGrantSchema.safeParse(options.grant);
  const legacyGrant = legacySpeechClientGrantSchema.safeParse(options.grant);
  let grant: SpeechClientGrant | LegacySpeechClientGrant;
  let provider: SpeechProvider | undefined;
  let model: string | undefined;
  if (fullGrant.success) {
    grant = fullGrant.data;
    provider = fullGrant.data.provider;
    model = fullGrant.data.model;
  } else if (legacyGrant.success) {
    grant = legacyGrant.data;
    provider = options.provider;
    model = options.model;
  } else {
    throw new SpeechError('invalid_grant', '语音连接授权无效', false);
  }
  // The local clock only performs a rough screening and tolerates deviations; the provider is the ultimate authority for determining expiration.
  if (Date.parse(grant.expiresAt) <= Date.now() - CLOCK_SKEW_TOLERANCE_MS) {
    throw new SpeechError('invalid_grant', '语音连接授权已过期', false);
  }
  // Audio should only flow to the declared provider's domain name; tampered or incorrectly issued grants will be rejected before connection.
  // Endpoint resolution does not use WHATWG URLs: The URL polyfill property getter in RN will throw an error directly.
  const websocketHost = parseWssHostname(grant.websocketUrl);
  if (!provider || !model || !websocketHost || !isProviderHost(provider, websocketHost)) {
    throw new SpeechError('invalid_grant', '语音连接授权的 endpoint 不属于声明的供应商', false);
  }
  validateStreamOptions(options);
  return new InternalSpeechStream({
    session: createProviderSession({
      provider,
      model,
      ...(options.languageHintsStrict !== undefined
        ? { languageHintsStrict: options.languageHintsStrict }
        : {}),
      ...(options.enableEndpointDetection !== undefined
        ? { enableEndpointDetection: options.enableEndpointDetection }
        : {}),
      credentialSecret: grant.credentialSecret,
      websocketUrl: grant.websocketUrl,
      sampleRateHz: options.sampleRateHz,
      languageHints: options.languageHints ?? [],
      ...(options.context ? { context: options.context } : {}),
    }),
    handlers: options.handlers,
    ...(options.maxPendingFrames !== undefined
      ? { maxPendingFrames: options.maxPendingFrames }
      : {}),
    ...(options.connectTimeoutMs !== undefined
      ? { connectTimeoutMs: options.connectTimeoutMs }
      : {}),
    socketFactory,
  });
}
