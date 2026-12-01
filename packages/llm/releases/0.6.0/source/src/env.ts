// DF_LLM_* env 公约（packages/llm/control-plane/env.md）：
// 默认块 DF_LLM_PROVIDER / DF_LLM_MODEL / DF_LLM_TIMEOUT_MS，
// 百炼另需 DF_LLM_API_KEY（DF_LLM_BASE_URL 可选、host 白名单），
// Bedrock 走 AWS credential chain 另需 DF_LLM_REGION。
// 同一 App 的多模型需求用 DF_LLM_<PROFILE>_<KEY> 覆盖块表达，未覆盖的键回落默认块。

import { LlmError, type LlmProvider, type LlmRuntime } from './contract.js';
import {
  BAILIAN_CAPABILITIES,
  BAILIAN_DEFAULT_BASE_URL,
  createBailianAdapter,
} from './providers/bailian.js';
import {
  bedrockCapabilities,
  createBedrockAdapter,
} from './providers/bedrock.js';

export interface LlmFromEnvOptions {
  /** env 覆盖块命名空间；只允许字母数字与下划线，大小写不敏感。 */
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
  if (provider !== 'bailian' && provider !== 'bedrock') {
    throw invalidConfig('DF_LLM_PROVIDER 必须是 bailian 或 bedrock');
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

  if (provider === 'bailian') {
    if (inferenceProfileArn !== undefined) throw invalidConfig('百炼不接受应用推理配置 ARN');
    if (reasoningEffort !== undefined) throw invalidConfig('百炼不接受 DF_LLM_REASONING_EFFORT 覆盖');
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
  return { provider, model, timeoutMs, region, ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    ...(inferenceProfileArn !== undefined ? { inferenceProfileArn } : {}) };
}

function createRuntime(
  config: ResolvedConfig,
  profile: string | undefined,
): LlmRuntime {
  const identity = {
    provider: config.provider as LlmProvider,
    model: config.model,
    ...(profile !== undefined ? { profile } : {}),
    // 能力矩阵由 adapter 自己声明；调用方经 unsupported() 决策，
    // 漏读时按空 citation / 保守 false 安全降级（calls.md）。
    capabilities:
      config.provider === 'bailian' ? BAILIAN_CAPABILITIES : bedrockCapabilities(config.model),
  };
  const adapter =
    config.provider === 'bailian'
      ? createBailianAdapter(config)
      : createBedrockAdapter(config);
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
 * 按 DF_LLM_* env 公约组装当前产品的模型 runtime（记忆化）。
 * provider、模型、endpoint、凭据与超时由产品 env 在部署期固定，请求不能选择或覆盖。
 * 缺配置或凭据时抛 `invalid_config` fail-fast，不生成伪 runtime；
 * 自动化测试注入 LlmRuntime 替身，不走本入口。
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
