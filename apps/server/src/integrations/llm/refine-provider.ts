// Model access for text rewriting. Providers, models, endpoints, credentials, and timeouts are all denoted by DF_LLM_*.env
// Decision made (@deepflywheel/llm); full context: The third path only projects the Bailian configuration, and the two paths of Bedrock are independent. For Realm binding to facts, see the product behavior.

import {
  getLlmFromEnv,
  LlmError,
  unsupported,
  type LlmRequest,
  type LlmRuntime,
  type LlmUsage,
} from '@deepflywheel/llm';

import { readServerEnvironment } from '../../config/environment-names.js';
import {
  applyRegionFallback,
  LLM_FALLBACK_REGION_ENV,
  LlmFallbackConfigError,
} from './region-fallback.js';

export interface RefineRuntimeIdentity {
  readonly provider: string;
  readonly model: string;
}

type EnvSource = Record<string, string | undefined>;

/**
 * Pressay's Regional Invariant Guard:
 * The Bedrock calls fixed inference spaces within the United States, while other environments are only allowed for American geographical inference configurations.
 * Shared package @deepflywheel/llm's host allowlist service covers all products, intentionally wider than this—
 * It allows simultaneous release of international sites and localized MAAS, minimizing the impact on products in other Realms.
 * Therefore, the geographical boundaries can only be guarded by this product itself at its own level; without this guard,
 * The regional commitments for Control Plane are just documents. During the deployment period, the env can direct requests to other legitimate regions.
 */
const BAILIAN_US_WORKSPACES = {
  development: 'ws-8l2l258lf5qrkzwt',
  production: 'ws-8wm8wsyap1zsei1j',
} as const;

export class LlmRegionViolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LlmRegionViolationError';
  }
}

function readLlmEnv(env: EnvSource, key: string, profile?: string): string | undefined {
  if (profile) {
    const override = env[`DF_LLM_${profile.toUpperCase()}_${key}`]?.trim();
    if (override) return override;
  }
  return env[`DF_LLM_${key}`]?.trim() || undefined;
}

/** Bailian must explicitly specify the US location, preventing the Beijing default address from falling into shared packages. */
export function assertLlmRegion(source: EnvSource = process.env, profile?: string): void {
  assertNormalizedLlmRegion(readServerEnvironment(source), profile);
}

function assertNormalizedLlmRegion(env: EnvSource, profile?: string): void {
  const provider = readLlmEnv(env, 'PROVIDER', profile)?.toLowerCase();
  if (provider === 'bailian') {
    const baseUrl = readLlmEnv(env, 'BASE_URL', profile);
    const workspace =
      env['NODE_ENV'] === 'production'
        ? BAILIAN_US_WORKSPACES.production
        : BAILIAN_US_WORKSPACES.development;
    const expected = `https://${workspace}.us-east-1.maas.aliyuncs.com/compatible-mode/v1`;
    let url: URL;
    try {
      url = new URL(baseUrl ?? '');
    } catch {
      throw new LlmRegionViolationError('百炼必须显式配置美国业务空间的 HTTPS Base URL');
    }
    if (baseUrl !== expected || url.username || url.password || url.port) {
      throw new LlmRegionViolationError('百炼 endpoint 必须与当前环境的美国境内推理业务空间一致');
    }
    return;
  }
  if (provider === 'bedrock') {
    const region = readLlmEnv(env, 'REGION', profile);
    if (!region) return;
    if (!region.toLowerCase().startsWith('us-')) {
      throw new LlmRegionViolationError(`Bedrock 只允许美国地理推理配置，当前为 ${region}`);
    }
  }
}

export class RefineNotConfiguredError extends Error {
  constructor() {
    super('当前 Realm 未配置文本改写模型（DF_LLM_*）');
    this.name = 'RefineNotConfiguredError';
  }
}

// The US channel does not provide managed retrieval; the consumer and the guard before sending use the same limited capabilities.
const usRuntimes = new WeakMap<LlmRuntime, LlmRuntime>();
function bindUsCapabilities(runtime: LlmRuntime): LlmRuntime {
  if (runtime.identity.provider !== 'bailian') return runtime;
  const cached = usRuntimes.get(runtime);
  if (cached) return cached;
  const capabilities = {
    ...runtime.identity.capabilities,
    search: false,
    vision: runtime.identity.capabilities?.vision ?? false,
    searchWithTools: false,
    searchWithVision: false,
  };
  const validate = (request: LlmRequest): void => {
    const reason = unsupported(capabilities, request);
    if (reason) throw new LlmError('invalid_request', reason, false);
  };
  const bound: LlmRuntime = {
    identity: { ...runtime.identity, capabilities },
    async generate(request) {
      validate(request);
      return runtime.generate(request);
    },
    async *stream(request) {
      validate(request);
      yield* runtime.stream(request);
    },
    async ground() {
      throw new LlmError('invalid_request', '美国百炼通道不支持托管检索', false);
    },
  };
  usRuntimes.set(runtime, bound);
  return bound;
}

export class NumberedLlmConfigError extends LlmError {
  constructor(message: string) {
    super('invalid_config', message, false);
  }
}

function numberedRefineEnvironments(env: EnvSource): [string, EnvSource][] {
  const branches = new Map<string, EnvSource>();
  for (const [name, value] of Object.entries(env)) {
    const match = /^DF_LLM_(\d+)_([A-Z0-9_]+)$/u.exec(name);
    if (!match || value === undefined) continue;
    const number = match[1]!;
    const field = match[2]!;
    if (number.startsWith('0')) {
      throw new NumberedLlmConfigError(
        `PRESSAY_LLM_${number}_* requires a positive number without leading zeros`,
      );
    }
    let branch = branches.get(number);
    if (!branch) {
      branch = { NODE_ENV: env.NODE_ENV };
      branches.set(number, branch);
    }
    branch[`DF_LLM_${field}`] = value;
  }
  // Compare decimal strings by length first so large numbers keep their exact order.
  return [...branches].sort(([a], [b]) => a.length - b.length || a.localeCompare(b));
}

export function getNumberedRefineRuntimes(
  source: EnvSource = process.env,
): readonly LlmRuntime[] | null {
  const env = readServerEnvironment(source);
  const branches = numberedRefineEnvironments(env);
  if (branches.length === 0) return null;
  return branches.map(([number, branch]) => {
    const prefix = `PRESSAY_LLM_${number}_`;
    const provider = branch.DF_LLM_PROVIDER?.trim().toLowerCase();
    if (provider === 'bedrock') {
      // Deployments may inject a shared Bedrock region for all instances in a given region.
      branch.DF_LLM_REGION ??= env.DF_LLM_REGION;
      branch[LLM_FALLBACK_REGION_ENV] = env[LLM_FALLBACK_REGION_ENV];
    }
    const required = ['PROVIDER', 'MODEL'];
    if (provider === 'bedrock') required.push('REGION');
    if (provider === 'bailian') required.push('BASE_URL', 'API_KEY');
    if (provider === 'openai-compatible') required.push('BASE_URL');
    const missing = required.filter((field) => !branch[`DF_LLM_${field}`]?.trim());
    if (missing.length)
      throw new NumberedLlmConfigError(
        `Missing ${missing.map((field) => prefix + field).join(', ')}`,
      );
    // Use a distinct runtime cache slot per branch, with its own environment and credentials.
    const profile = `branch_${number}`;
    try {
      assertNormalizedLlmRegion(branch);
      return applyRegionFallback(
        bindUsCapabilities(getLlmFromEnv({ env: branch, profile })),
        branch,
        profile,
      );
    } catch (error) {
      if (
        error instanceof LlmError ||
        error instanceof LlmRegionViolationError ||
        error instanceof LlmFallbackConfigError
      ) {
        throw new NumberedLlmConfigError(`Invalid ${prefix}* configuration`);
      }
      throw error;
    }
  });
}

export function getRefineRuntime(source: EnvSource = process.env): LlmRuntime | null {
  const numbered = getNumberedRefineRuntimes(source);
  if (numbered) return numbered[0]!;
  const env = readServerEnvironment(source);
  assertNormalizedLlmRegion(env);
  try {
    return applyRegionFallback(bindUsCapabilities(getLlmFromEnv({ env })), env);
  } catch (error) {
    if (error instanceof LlmError && error.code === 'invalid_config') return null;
    throw error;
  }
}

/**
 * Limited Context Rotation (Sentence-Level) Model: `DF_LLM_BOUNDED_*` covers small models specified by blocks;
 * Uncovered keys fall back to the default block, so when not configured separately, the limited context round is the same model as the full context round.
 */
export function getBoundedRuntime(source: EnvSource = process.env): LlmRuntime | null {
  let env = readServerEnvironment(source);
  const first = numberedRefineEnvironments(env)[0]?.[1];
  if (first) {
    const overrides = Object.entries(env).filter(([key]) => key.startsWith('DF_LLM_BOUNDED_'));
    if (!overrides.length) return getNumberedRefineRuntimes(source)![0]!;
    const provider = first.DF_LLM_PROVIDER?.trim().toLowerCase();
    const override = env.DF_LLM_BOUNDED_PROVIDER?.trim().toLowerCase() || provider;
    env = {
      NODE_ENV: env.NODE_ENV,
      ...(override === provider ? first : {}),
      ...Object.fromEntries(overrides),
      ...(override === 'bedrock'
        ? {
            DF_LLM_REGION: first.DF_LLM_REGION ?? env.DF_LLM_REGION,
            [LLM_FALLBACK_REGION_ENV]: env[LLM_FALLBACK_REGION_ENV],
          }
        : {}),
    };
  }
  assertNormalizedLlmRegion(env, 'bounded');
  try {
    return applyRegionFallback(
      bindUsCapabilities(getLlmFromEnv({ env, profile: 'bounded' })),
      env,
      'bounded',
    );
  } catch (error) {
    if (error instanceof LlmError && error.code === 'invalid_config') return null;
    throw error;
  }
}

/** Explicit configuration is required to enable the second full branch, to avoid repeated calls of the same model due to profile fallback. */
export function getFullRaceRuntime(source: EnvSource = process.env): LlmRuntime | null {
  const env = readServerEnvironment(source);
  if (!env['DF_LLM_FULL_RACE_MODEL']?.trim()) return null;
  assertNormalizedLlmRegion(env, 'full_race');
  return applyRegionFallback(
    bindUsCapabilities(getLlmFromEnv({ env, profile: 'full_race' })),
    env,
    'full_race',
  );
}

/** The third path only projects the Bailin field, does not inherit the Bedrock inference parameters or regional retries. */
export function getFullBailianRuntime(source: EnvSource = process.env): LlmRuntime | null {
  const env = readServerEnvironment(source);
  const prefix = 'DF_LLM_FULL_RACE_BAILIAN_';
  const model = env[`${prefix}MODEL`]?.trim();
  if (!model) return null;
  const baseUrl = env[`${prefix}BASE_URL`]?.trim();
  if (!baseUrl) throw new LlmError('invalid_config', '百炼第三路必须显式配置美国 BASE_URL', false);
  const scoped: EnvSource = {
    NODE_ENV: env['NODE_ENV'],
    [`${prefix}PROVIDER`]: 'bailian',
    [`${prefix}MODEL`]: model,
    [`${prefix}BASE_URL`]: baseUrl,
    [`${prefix}API_KEY`]: readLlmEnv(env, 'API_KEY', 'full_race_bailian'),
    [`${prefix}TIMEOUT_MS`]: readLlmEnv(env, 'TIMEOUT_MS', 'full_race_bailian'),
  };
  assertNormalizedLlmRegion(scoped, 'full_race_bailian');
  return bindUsCapabilities(getLlmFromEnv({ env: scoped, profile: 'full_race_bailian' }));
}

export function getFullRefineRuntimes(source: EnvSource = process.env): readonly LlmRuntime[] {
  return (
    getNumberedRefineRuntimes(source) ??
    [getRefineRuntime(source), getFullRaceRuntime(source), getFullBailianRuntime(source)].filter(
      (runtime): runtime is LlmRuntime => runtime !== null,
    )
  );
}

export function isRefineProviderConfigured(env: EnvSource = process.env): boolean {
  return getRefineRuntime(env) !== null;
}

export function getRefineRuntimeIdentity(
  env: EnvSource = process.env,
): RefineRuntimeIdentity | null {
  const runtime = getRefineRuntime(env);
  if (!runtime) return null;
  return { provider: runtime.identity.provider, model: runtime.identity.model };
}

interface RefineCompletionInput {
  readonly messages: LlmRequest['messages'];
  readonly signal?: AbortSignal;
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly search?: LlmRequest['search'];
  /** provider-reported token usage; the metering layer generates the cost record accordingly. */
  readonly onUsage?: (usage: LlmUsage, model: string) => void;
}

export async function completeRefinePrompt(
  input: RefineCompletionInput,
  runtime: LlmRuntime | null = getRefineRuntime(),
): Promise<string> {
  if (!runtime) throw new RefineNotConfiguredError();
  input.signal?.throwIfAborted();
  let usage: LlmUsage = {};
  try {
    const result = await runtime.generate({
      messages: input.messages,
      temperature: input.temperature ?? 0.2,
      maxOutputTokens: input.maxTokens ?? 4096,
      ...(input.search ? { search: input.search } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    });
    usage = result.usage;
    return result.text.trim();
  } finally {
    input.onUsage?.(usage, runtime.identity.model);
  }
}

/** Minimum valid probe: Verify that the model pointed to by the current deployment environment is indeed available and outputs according to the instructions. */
export async function probeRefineProvider(
  runtime: LlmRuntime | null = getRefineRuntime(),
): Promise<RefineRuntimeIdentity> {
  if (!runtime) throw new RefineNotConfiguredError();
  const marker = 'PRESSAY_REFINE_MODEL_VERIFIED';
  const output = await completeRefinePrompt(
    {
      messages: [
        { role: 'system', content: `只输出 ${marker}，不要添加任何其他内容。` },
        { role: 'user', content: `请原样输出：${marker}` },
      ],
      temperature: 0,
      maxTokens: 64,
    },
    runtime,
  );
  if (output.replace(/^["']|["']$/gu, '').trim() !== marker) {
    throw new Error(`文本模型探测返回了意外内容：${output.slice(0, 120)}`);
  }
  return { provider: runtime.identity.provider, model: runtime.identity.model };
}
