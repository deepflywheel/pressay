import type { SpeechProvider, SpeechRegion } from './contract.js';

export type SpeechTransport = 'product-relay' | 'direct-grant';

/** The provider endpoint is internal knowledge within the package; the product environment is only covered during deployment and must remain within the provider domain name in production. */
export const PROVIDER_ENDPOINTS: Record<
  SpeechProvider,
  { readonly websocketUrl: string; readonly restApiBaseUrl?: string }
> = {
  soniox: {
    websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
    restApiBaseUrl: 'https://api.soniox.com',
  },
  bailian: {
    websocketUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
    restApiBaseUrl: 'https://dashscope.aliyuncs.com',
  },
};

/**
 * Fixed voice selection during product deployment period (DF_SPEECH_* environment parsing results).
 * product-relay: The product backend consumes audio, requiring models and language strategies.
 * direct-grant: The backend only issues short-term grants, with models and language strategies held by trusted client constants.
 */
export type SpeechProfile =
  | {
      readonly transport: 'product-relay';
      readonly provider: SpeechProvider;
      readonly model: string;
      readonly languageHintsStrict: boolean;
      readonly enableEndpointDetection: boolean;
    }
  | {
      readonly transport: 'direct-grant';
      readonly provider: SpeechProvider;
      readonly model: string;
      readonly region: SpeechRegion;
      /** The max_session_duration of grant shall not exceed it. */
      readonly maxSessionSeconds: number;
      readonly grantTtlSeconds: number;
    };

/** Determine whether the host belongs to a provider's own domain name; the client and production endpoint share this boundary. */
/**
 * Extract lowercase hostnames from the wss URL; return null for non-wss, credentials-bearing, or malformed authority cases.
 * Trusted client runs across Electron, browsers, and React Native; RN includes built-in URL polyfill
 * The protocol/hostname getter directly throws an error, so self-contained parsing is used for endpoint validation.
 */
export function parseWssHostname(raw: string): string | null {
  const authority = /^wss:\/\/([^/?#]+)(?:[/?#]|$)/i.exec(raw)?.[1];
  if (!authority || authority.includes('@')) return null;
  const hostname = authority.startsWith('[')
    ? authority.slice(0, authority.indexOf(']') + 1)
    : authority.split(':')[0];
  return hostname ? hostname.toLowerCase() : null;
}

export function isProviderHost(provider: SpeechProvider, hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (provider === 'soniox') {
    return host === 'soniox.com' || host.endsWith('.soniox.com');
  }
  return host === 'dashscope.aliyuncs.com';
}
