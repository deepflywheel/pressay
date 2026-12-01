import {
  isProviderHost,
  PROVIDER_ENDPOINTS,
  type SpeechProfile,
  type SpeechTransport,
} from './profile.js';
import { SpeechError, type SpeechProvider, type SpeechRegion } from './contract.js';
import { createSpeechRuntime, type SpeechRuntime } from './runtime.js';

export interface SpeechFromEnvOptions {
  readonly env?: Record<string, string | undefined>;
}

function isProductionRuntime(env: Record<string, string | undefined>): boolean {
  return env['NODE_ENV']?.trim().toLowerCase() === 'production';
}

function invalidConfig(message: string): SpeechError {
  return new SpeechError('invalid_config', message, false);
}

function readEnum<T extends string>(
  env: Record<string, string | undefined>,
  name: string,
  allowed: readonly T[],
): T {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) throw invalidConfig(`缺少 ${name}`);
  if (!(allowed as readonly string[]).includes(raw)) {
    throw invalidConfig(`${name} 必须是 ${allowed.join(' 或 ')}`);
  }
  return raw as T;
}

function readBoolean(
  env: Record<string, string | undefined>,
  name: string,
): boolean {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return false;
  if (raw !== 'true' && raw !== 'false') {
    throw invalidConfig(`${name} 必须是 true 或 false`);
  }
  return raw === 'true';
}

function readPositiveInt(
  env: Record<string, string | undefined>,
  name: string,
  fallback?: number,
): number {
  const raw = env[name]?.trim();
  if (!raw) {
    if (fallback !== undefined) return fallback;
    throw invalidConfig(`缺少 ${name}`);
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw invalidConfig(`${name} 必须是正整数`);
  }
  return value;
}

function readProfile(env: Record<string, string | undefined>): SpeechProfile {
  const provider = readEnum<SpeechProvider>(env, 'DF_SPEECH_PROVIDER', [
    'soniox',
    'bailian',
  ]);
  const transport = readEnum<SpeechTransport>(env, 'DF_SPEECH_TRANSPORT', [
    'product-relay',
    'direct-grant',
  ]);
  if (transport === 'direct-grant') {
    const model = env['DF_SPEECH_MODEL']?.trim()
      ?? (provider === 'soniox'
        ? 'stt-rt-v4'
        : 'qwen-audio-3.0-asr-flash-streaming');
    return {
      transport,
      provider,
      model,
      region: readEnum<SpeechRegion>(
        { ...env, DF_SPEECH_REGION: env['DF_SPEECH_REGION'] ?? 'us' },
        'DF_SPEECH_REGION',
        ['us', 'eu', 'apac', 'cn'],
      ),
      maxSessionSeconds: readPositiveInt(env, 'DF_SPEECH_MAX_SESSION_SECONDS'),
      grantTtlSeconds: readPositiveInt(env, 'DF_SPEECH_GRANT_TTL_SECONDS', 120),
    };
  }
  const model = env['DF_SPEECH_MODEL']?.trim();
  if (!model) throw invalidConfig('缺少 DF_SPEECH_MODEL');
  return {
    transport,
    provider,
    model,
    languageHintsStrict: readBoolean(env, 'DF_SPEECH_LANGUAGE_HINTS_STRICT'),
    enableEndpointDetection: readBoolean(
      env,
      'DF_SPEECH_ENABLE_ENDPOINT_DETECTION',
    ),
  };
}

function readProviderUrl(input: {
  readonly env: Record<string, string | undefined>;
  readonly name: string;
  readonly fallback: string | undefined;
  readonly provider: SpeechProvider;
  readonly production: boolean;
}): string | undefined {
  const override = input.env[input.name]?.trim();
  if (!override) return input.fallback;
  let url: URL;
  try {
    url = new URL(override);
  } catch {
    throw invalidConfig(`${input.name} 不是合法 URL`);
  }
  const expectedProtocol = input.name === 'DF_SPEECH_WEBSOCKET_URL' ? 'wss:' : 'https:';
  if (input.production && url.protocol !== expectedProtocol) {
    throw invalidConfig(`生产环境 ${input.name} 必须使用 ${expectedProtocol.slice(0, -1)}`);
  }
  if (input.production && !isProviderHost(input.provider, url.hostname)) {
    throw invalidConfig(`生产环境 ${input.name} 必须属于声明的供应商`);
  }
  return override;
}

function readTimeoutMs(env: Record<string, string | undefined>): number {
  return readPositiveInt(env, 'DF_SPEECH_TIMEOUT_MS', 10_000);
}

/**
 * 按 DF_SPEECH_* env 公约组装当前产品的语音 runtime。
 * provider、传输形态与模型由产品 env 在部署期固定：
 * `DF_SPEECH_PROVIDER`、`DF_SPEECH_TRANSPORT`（必填）、
 * `DF_SPEECH_MODEL` / `DF_SPEECH_LANGUAGE_HINTS_STRICT` /
 * `DF_SPEECH_ENABLE_ENDPOINT_DETECTION`（product-relay）、
 * `DF_SPEECH_MODEL` / `DF_SPEECH_REGION` / `DF_SPEECH_MAX_SESSION_SECONDS` /
 * `DF_SPEECH_GRANT_TTL_SECONDS`（direct-grant）、
 * `DF_SPEECH_PROVIDER_API_KEY`（必填）、
 * `DF_SPEECH_WEBSOCKET_URL` / `DF_SPEECH_REST_API_BASE_URL`（仅部署期覆盖，
 * 生产必须留在供应商域名内）、`DF_SPEECH_TIMEOUT_MS`（默认 10000）。
 * 缺配置或凭据时 fail-fast；业务请求不能选择或覆盖任何字段。
 */
export function getSpeechFromEnv(
  options: SpeechFromEnvOptions = {},
): SpeechRuntime {
  const env = options.env ?? process.env;
  const production = isProductionRuntime(env);
  const profile = readProfile(env);
  const apiKey = env['DF_SPEECH_PROVIDER_API_KEY']?.trim();
  if (!apiKey) {
    throw invalidConfig('缺少 DF_SPEECH_PROVIDER_API_KEY');
  }
  const endpoints = PROVIDER_ENDPOINTS[profile.provider];
  const websocketUrl = readProviderUrl({
    env,
    name: 'DF_SPEECH_WEBSOCKET_URL',
    fallback: endpoints.websocketUrl,
    provider: profile.provider,
    production,
  });
  const restApiBaseUrl = readProviderUrl({
    env,
    name: 'DF_SPEECH_REST_API_BASE_URL',
    fallback: endpoints.restApiBaseUrl,
    provider: profile.provider,
    production,
  });
  return createSpeechRuntime({
    profile,
    apiKey,
    websocketUrl: websocketUrl ?? endpoints.websocketUrl,
    ...(restApiBaseUrl ? { restApiBaseUrl } : {}),
    timeoutMs: readTimeoutMs(env),
  });
}
