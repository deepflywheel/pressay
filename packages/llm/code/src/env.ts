// DF_LLM_* environment convention:
// Default blocks DF_LLM_PROVIDER / DF_LLM_MODEL / DF_LLM_TIMEOUT_MS
// Bailian also requires DF_LLM_API_KEY (DF_LLM_BASE_URL is optional, host allowlist).
// Bedrock uses AWS credential chain, requiring DF_LLM_REGION as well.
// Multi-model requirements of the same app are expressed using DF_LLM_<PROFILE>_<KEY> blocks. Keys that are not covered are defaulted to the default block.

import { LlmError, type LlmProvider, type LlmRuntime } from './contract.js';
import {
  BAILIAN_CAPABILITIES,
  BAILIAN_DEFAULT_BASE_URL,
  createBailianAdapter,
} from './providers/bailian.js';
import { bedrockCapabilities, createBedrockAdapter } from './providers/bedrock.js';
import {
  OPENAI_COMPATIBLE_CAPABILITIES,
  createOpenAICompatibleAdapter,
} from './providers/openai-compatible.js';

export interface LlmFromEnvOptions {
  /** env covers the namespace; only letters, digits, and underscores are allowed, case-insensitive. */
  readonly profile?: string;
  readonly env?: Record<string, string | undefined>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const PROFILE_PATTERN = /^[a-z][a-z0-9_]*$/i;

function invalidConfig(message: string): LlmError {
  return new LlmError('invalid_config', message, false);
}

type ResolvedConfig =
  | {
      readonly provider: 'openai-compatible';
      readonly model: string;
      readonly timeoutMs: number;
      readonly baseUrl: string;
      readonly apiKey?: string;
    }
  | {
      readonly provider: 'bailian';
      readonly model: string;
      readonly timeoutMs: number;
      readonly apiKey: string;
      readonly baseUrl: string;
    }
  | {
      readonly provider: 'bedrock';
      readonly model: string;
      readonly timeoutMs: number;
      readonly region: string;
      readonly reasoningEffort?: 'none' | 'low';
      readonly inferenceProfileArn?: string;
    };

function createReader(
  env: Record<string, string | undefined>,
  profile: string | undefined,
): (key: string) => string | undefined {
  const prefix = profile ? `DF_LLM_${profile.toUpperCase()}_` : 'DF_LLM_';
  return (key) => {
    if (profile) {
      const override = env[`${prefix}${key}`]?.trim();
      if (override) return override;
    }
    return env[`DF_LLM_${key}`]?.trim() || undefined;
  };
}

function resolveConfig(options: LlmFromEnvOptions): ResolvedConfig {
  const env = options.env ?? process.env;
  if (options.profile !== undefined && !PROFILE_PATTERN.test(options.profile)) {
    throw invalidConfig('profile 只允许字母数字与下划线，且以字母开头');
  }
  const read = createReader(env, options.profile);
  const reasoningEffort = read('REASONING_EFFORT');
  const inferenceProfileArn = read('INFERENCE_PROFILE_ARN');
  if (reasoningEffort !== undefined && reasoningEffort !== 'none' && reasoningEffort !== 'low') {
    throw invalidConfig('DF_LLM_REASONING_EFFORT 必须是 none 或 low');
  }

  const provider = read('PROVIDER')?.toLowerCase();
  if (!provider) throw invalidConfig('缺少 DF_LLM_PROVIDER');
  if (provider !== 'bailian' && provider !== 'bedrock' && provider !== 'openai-compatible') {
    throw invalidConfig('DF_LLM_PROVIDER must be bailian, bedrock, or openai-compatible');
  }

  const model = read('MODEL');
  if (!model) throw invalidConfig('缺少 DF_LLM_MODEL');

  const rawTimeout = read('TIMEOUT_MS');
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (rawTimeout) {
    const value = Number(rawTimeout);
    if (!Number.isInteger(value) || value <= 0) {
      throw invalidConfig('DF_LLM_TIMEOUT_MS 必须是正整数');
    }
    timeoutMs = value;
  }

  if (provider === 'openai-compatible') {
    const baseUrl = read('BASE_URL');
    if (!baseUrl) throw invalidConfig('Missing DF_LLM_BASE_URL');
    const url = URL.parse(baseUrl);
    if (
      !url ||
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw invalidConfig(
        'DF_LLM_BASE_URL must be an HTTP(S) base URL without credentials, query or fragment',
      );
    }
    if (inferenceProfileArn !== undefined || reasoningEffort !== undefined)
      throw invalidConfig('Bedrock inference options are unavailable for openai-compatible');
    const apiKey = read('API_KEY');
    return { provider, model, timeoutMs, baseUrl, ...(apiKey === undefined ? {} : { apiKey }) };
  }

  if (provider === 'bailian') {
    if (inferenceProfileArn !== undefined) throw invalidConfig('百炼不接受应用推理配置 ARN');
    if (reasoningEffort !== undefined)
      throw invalidConfig('百炼不接受 DF_LLM_REASONING_EFFORT 覆盖');
    const apiKey = read('API_KEY');
    if (!apiKey) throw invalidConfig('缺少 DF_LLM_API_KEY');
    return {
      provider,
      model,
      timeoutMs,
      apiKey,
      baseUrl: read('BASE_URL') ?? BAILIAN_DEFAULT_BASE_URL,
    };
  }
  const region = read('REGION');
  if (!region) throw invalidConfig('缺少 DF_LLM_REGION');
  return {
    provider,
    model,
    timeoutMs,
    region,
    ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(inferenceProfileArn !== undefined ? { inferenceProfileArn } : {}),
  };
}

function createRuntime(config: ResolvedConfig, profile: string | undefined): LlmRuntime {
  const identity = {
    provider: config.provider as LlmProvider,
    model: config.model,
    ...(profile !== undefined ? { profile } : {}),
    // The capability matrix is declared by the adapter itself; the caller makes a decision using unsupported().
    // For missed readings, use an empty citation / conservative false security downgrade.
    capabilities:
      config.provider === 'bailian'
        ? BAILIAN_CAPABILITIES
        : config.provider === 'bedrock'
          ? bedrockCapabilities(config.model)
          : OPENAI_COMPATIBLE_CAPABILITIES,
  };
  const adapter =
    config.provider === 'bailian'
      ? createBailianAdapter(config)
      : config.provider === 'bedrock'
        ? createBedrockAdapter(config)
        : createOpenAICompatibleAdapter(config);
  return {
    identity,
    generate: (request) => adapter.generate(request),
    stream: (request) => adapter.stream(request),
    ground: (request) => adapter.ground(request),
  };
}

const cachedRuntimes = new Map<
  string,
  { readonly fingerprint: string; readonly runtime: LlmRuntime }
>();

/**
 * Assemble the model runtime (memorization) of the current product according to the DF_LLM_* environment convention.
 * Providers, models, endpoints, secrets, and timeouts are fixed during the deployment phase by the product environment, and cannot be selected or overridden in requests.
 * Throw `invalid_config` fail-fast when configuration or credentials are missing, no pseudo-runtime is generated.
 * Automated testing injection of LlmRuntime dummy, without using this entry point.
 */
export function getLlmFromEnv(options: LlmFromEnvOptions = {}): LlmRuntime {
  const config = resolveConfig(options);
  const cacheKey = options.profile?.toUpperCase() ?? '';
  const fingerprint = JSON.stringify(config);
  const cached = cachedRuntimes.get(cacheKey);
  if (cached && cached.fingerprint === fingerprint) {
    return cached.runtime;
  }
  const runtime = createRuntime(config, options.profile);
  cachedRuntimes.set(cacheKey, { fingerprint, runtime });
  return runtime;
}
