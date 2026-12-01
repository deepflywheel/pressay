import type { SpeechProfile } from './profile.js';
import {
  SpeechError,
  speechClientGrantSchema,
  type SpeechClientGrant,
  type SpeechRecognitionContext,
  type SpeechStream,
  type SpeechStreamHandlers,
} from './contract.js';
import { createProviderSession } from './providers/factory.js';
import { InternalSpeechStream, validateStreamOptions } from './stream.js';
import { createNodeSocket } from './transport/node-socket.js';

export interface SpeechOpenStreamOptions {
  readonly sampleRateHz: number;
  readonly languageHints?: readonly string[];
  readonly context?: SpeechRecognitionContext;
  readonly handlers: SpeechStreamHandlers;
  readonly maxPendingFrames?: number;
  readonly connectTimeoutMs?: number;
}

export interface SpeechIssueGrantOptions {
  /** Product-generated irreversible opaque hash, should not contain the original IDs of users, sessions, or business objects. */
  readonly clientReference: string;
  /** Must not exceed DF_SPEECH_MAX_SESSION_SECONDS; the grant of TTL is fixed by the environment deployment period and cannot be overridden. */
  readonly maxSessionSeconds: number;
  readonly fetch?: typeof globalThis.fetch;
}

export interface SpeechRuntime {
  /** product-relay: The product backend directly consumes the audio stream. */
  openStream(options: SpeechOpenStreamOptions): SpeechStream;
  /** direct-grant: Issuing short-term, one-time, time-limited grants to trusted clients. */
  issueClientGrant(options: SpeechIssueGrantOptions): Promise<SpeechClientGrant>;
}

export interface ResolvedSpeechConfig {
  readonly profile: SpeechProfile;
  readonly apiKey: string;
  readonly websocketUrl: string;
  readonly restApiBaseUrl?: string;
  readonly timeoutMs: number;
}

export function createSpeechRuntime(config: ResolvedSpeechConfig): SpeechRuntime {
  const { profile } = config;
  return {
    openStream(options) {
      if (profile.transport !== 'product-relay') {
        throw new SpeechError(
          'invalid_config',
          'direct-grant 传输的产品后端不直接消费语音流',
          false,
        );
      }
      validateStreamOptions(options);
      return new InternalSpeechStream({
        session: createProviderSession({
          provider: profile.provider,
          model: profile.model,
          languageHintsStrict: profile.languageHintsStrict,
          enableEndpointDetection: profile.enableEndpointDetection,
          credentialSecret: config.apiKey,
          websocketUrl: config.websocketUrl,
          sampleRateHz: options.sampleRateHz,
          languageHints: options.languageHints ?? [],
          ...(options.context ? { context: options.context } : {}),
        }),
        handlers: options.handlers,
        ...(options.maxPendingFrames !== undefined
          ? { maxPendingFrames: options.maxPendingFrames }
          : {}),
        connectTimeoutMs: options.connectTimeoutMs ?? config.timeoutMs,
        socketFactory: createNodeSocket,
      });
    },

    async issueClientGrant(options) {
      if (profile.transport !== 'direct-grant') {
        throw new SpeechError('grant_unsupported', '当前语音配置不支持签发客户端临时凭据', false);
      }
      if (
        !options.clientReference.trim() ||
        !Number.isInteger(options.maxSessionSeconds) ||
        options.maxSessionSeconds <= 0 ||
        options.maxSessionSeconds > profile.maxSessionSeconds
      ) {
        throw new SpeechError('invalid_config', 'grant 请求超出部署声明的 session 限制', false);
      }
      switch (profile.provider) {
        case 'soniox':
          return issueSonioxGrant(config, profile.grantTtlSeconds, options);
        case 'bailian':
          return issueBailianGrant(config, profile.grantTtlSeconds, options);
      }
    },
  };
}

async function issueSonioxGrant(
  config: ResolvedSpeechConfig,
  grantTtlSeconds: number,
  options: SpeechIssueGrantOptions,
): Promise<SpeechClientGrant> {
  const request = options.fetch ?? globalThis.fetch;
  const baseUrl = (config.restApiBaseUrl ?? 'https://api.soniox.com').replace(/\/+$/, '');
  let response: Response;
  try {
    response = await request(`${baseUrl}/v1/auth/temporary-api-key`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        'content-type': 'application/json',
      },
      signal: AbortSignal.timeout(config.timeoutMs),
      body: JSON.stringify({
        usage_type: 'transcribe_websocket',
        expires_in_seconds: grantTtlSeconds,
        client_reference_id: options.clientReference,
        single_use: true,
        max_session_duration_seconds: options.maxSessionSeconds,
      }),
    });
  } catch (error) {
    const timeout =
      error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new SpeechError(
      timeout ? 'connect_timeout' : 'unavailable',
      timeout ? '语音供应商临时凭据请求超时' : '语音供应商临时凭据请求失败',
      true,
    );
  }
  const payload = (await response.json().catch(() => null)) as {
    api_key?: unknown;
    expires_at?: unknown;
  } | null;
  if (!response.ok) {
    const code =
      response.status === 429
        ? 'rate_limited'
        : response.status === 401 || response.status === 403
          ? 'unauthorized'
          : 'unavailable';
    throw new SpeechError(code, '语音供应商拒绝临时凭据请求', code !== 'unauthorized');
  }
  const parsed = speechClientGrantSchema.safeParse({
    version: 1,
    provider: 'soniox',
    model: config.profile.transport === 'direct-grant' ? config.profile.model : '',
    region: config.profile.transport === 'direct-grant' ? config.profile.region : 'us',
    credentialSecret: payload?.api_key,
    websocketUrl: config.websocketUrl,
    expiresAt: payload?.expires_at,
    maxSessionSeconds: options.maxSessionSeconds,
  });
  if (!parsed.success) {
    throw new SpeechError('unavailable', '语音供应商临时凭据响应无效', true);
  }
  return parsed.data;
}

async function issueBailianGrant(
  config: ResolvedSpeechConfig,
  grantTtlSeconds: number,
  options: SpeechIssueGrantOptions,
): Promise<SpeechClientGrant> {
  const request = options.fetch ?? globalThis.fetch;
  const baseUrl = (config.restApiBaseUrl ?? 'https://dashscope.aliyuncs.com').replace(/\/+$/, '');
  const url = new URL(`${baseUrl}/api/v1/tokens`);
  url.searchParams.set('expire_in_seconds', String(Math.min(grantTtlSeconds, 1_800)));
  let response: Response;
  try {
    response = await request(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.apiKey}` },
      signal: AbortSignal.timeout(config.timeoutMs),
    });
  } catch (error) {
    const timeout =
      error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    throw new SpeechError(
      timeout ? 'connect_timeout' : 'unavailable',
      timeout ? '语音供应商临时凭据请求超时' : '语音供应商临时凭据请求失败',
      true,
    );
  }
  const payload = (await response.json().catch(() => null)) as {
    token?: unknown;
    expires_at?: unknown;
  } | null;
  if (!response.ok) {
    const code =
      response.status === 429
        ? 'rate_limited'
        : response.status === 401 || response.status === 403
          ? 'unauthorized'
          : 'unavailable';
    throw new SpeechError(code, '语音供应商拒绝临时凭据请求', code !== 'unauthorized');
  }
  const expiresAtSeconds =
    typeof payload?.expires_at === 'number' ? payload.expires_at : Number.NaN;
  const parsed = speechClientGrantSchema.safeParse({
    version: 1,
    provider: 'bailian',
    model: config.profile.transport === 'direct-grant' ? config.profile.model : '',
    region: config.profile.transport === 'direct-grant' ? config.profile.region : 'cn',
    credentialSecret: payload?.token,
    websocketUrl: config.websocketUrl,
    expiresAt: Number.isFinite(expiresAtSeconds)
      ? new Date(expiresAtSeconds * 1_000).toISOString()
      : undefined,
    maxSessionSeconds: options.maxSessionSeconds,
  });
  if (!parsed.success) {
    throw new SpeechError('unavailable', '语音供应商临时凭据响应无效', true);
  }
  return parsed.data;
}
