import { createHash, randomUUID } from 'node:crypto';

import {
  SPEECH_CLIENT_GRANT_SCHEMA,
  SPEECH_FLOW_PROVIDER_SESSION_MAX_MS,
  type CreateSpeechRunResponse,
  type SpeechProvider,
} from '@pressay/contracts';

import { getServerEnv } from '../../config/env.js';
import {
  mutateSpeechGrantPool,
  type SpeechGrantPoolState,
} from '../../data-access/speech-grant-pool.repository.js';
import { speechPolicyRepository } from '../../data-access/speech-policy.repository.js';
import { logServerEvent } from '../../platform/logger.js';
import { openPayload, sealPayload } from '../../platform/sealed-payload.js';
import { findSupportedSpeechProvider } from '../speech/provider-directory.js';

const WINDOW_MS = 60_000;
const providers = ['soniox', 'bailian'] as const;

type SpeechClientGrant = NonNullable<CreateSpeechRunResponse['providerGrant']>;
type Mint = (clientReference: string) => Promise<SpeechClientGrant>;
export class SharedGrantBudgetExhausted extends Error {
  readonly code = 'rate_limited';
}

export type GrantPoolConfig = {
  provider: SpeechProvider;
  capability: string;
  rpm: number;
  timeoutMs: number;
  minimum: number;
  maximum: number;
  minRemainingSeconds: number;
  backgroundRpm: number;
};

export function sharedGrantConfig(provider: SpeechProvider): GrantPoolConfig | null {
  const env = getServerEnv();
  const rpm =
    provider === 'soniox' ? env.DF_SPEECH_SONIOX_POOL_RPM : env.DF_SPEECH_BAILIAN_POOL_RPM;
  const parent =
    provider === 'soniox' ? env.DF_SPEECH_SONIOX_API_KEY : env.DF_SPEECH_BAILIAN_API_KEY;
  const entry = findSupportedSpeechProvider(provider);
  if (!rpm || !parent || !entry) return null;
  const policy =
    provider === 'soniox' ? env.DF_SPEECH_SONIOX_POOL_POLICY : env.DF_SPEECH_BAILIAN_POOL_POLICY;
  const capability = createHash('sha256')
    .update(
      JSON.stringify([
        provider,
        entry.dataRegion,
        entry.model,
        SPEECH_FLOW_PROVIDER_SESSION_MAX_MS,
        parent,
      ]),
    )
    .digest('hex');
  return { provider, capability, rpm, timeoutMs: env.DF_SPEECH_TIMEOUT_MS, ...policy };
}

function transact<T>(
  config: GrantPoolConfig,
  update: (state: SpeechGrantPoolState, now: number) => T,
): Promise<T> {
  return mutateSpeechGrantPool(config.provider, (state, now) => {
    state.inventory = state.inventory.filter((entry) => entry.expiresAt > now);
    state.attempts = state.attempts.filter((entry) => entry.at > now - WINDOW_MS);
    return update(state, now);
  });
}

function reserve(
  state: SpeechGrantPoolState,
  now: number,
  config: GrantPoolConfig,
  background: boolean,
): boolean {
  if (state.retryAt > now || state.attempts.length >= config.rpm) return false;
  if (
    background &&
    state.attempts.filter((attempt) => attempt.background).length >=
      Math.min(config.backgroundRpm, config.rpm - 1)
  )
    return false;
  state.attempts.push({ at: now, background });
  return true;
}

function purpose(config: GrantPoolConfig): string {
  return `speech-grant-pool:${config.capability}`;
}

function isReady(
  entry: SpeechGrantPoolState['inventory'][number],
  config: GrantPoolConfig,
  now: number,
): boolean {
  return (
    entry.capability === config.capability &&
    entry.expiresAt - now >= config.minRemainingSeconds * 1_000
  );
}

async function postpone(
  config: GrantPoolConfig,
  error: unknown,
  background: boolean,
): Promise<void> {
  const limited = error instanceof Error && 'code' in error && error.code === 'rate_limited';
  if (!limited && !background) return;
  await transact(config, (state, now) => {
    // The current SDK does not provide Retry-After. After a provider 429, all instances will collectively backoff for a window and add jitter.
    const delay = (limited ? WINDOW_MS : 10_000) + Math.floor(Math.random() * 5_000);
    if (limited) state.retryAt = Math.max(state.retryAt, now + delay);
    else state.refillAfter = Math.max(state.refillAfter, now + delay);
  });
}

export async function takeSharedGrant(
  config: GrantPoolConfig,
): Promise<{ grant: SpeechClientGrant; reference: string } | null> {
  return transact(config, (state, now) => {
    const index = state.inventory.findIndex((entry) => isReady(entry, config, now));
    if (index === -1) return null;
    const entry = state.inventory.splice(index, 1)[0]!;
    try {
      return {
        grant: SPEECH_CLIENT_GRANT_SCHEMA.parse(
          openPayload<unknown>(purpose(config), entry.sealed),
        ),
        reference: entry.reference,
      };
    } catch {
      // Records of key rotation or damage are no longer available and will not be re-pooled.
      return null;
    }
  });
}

export async function mintBudgetedGrant(
  config: GrantPoolConfig,
  mint: () => Promise<SpeechClientGrant>,
  background: boolean,
): Promise<SpeechClientGrant> {
  if (!(await transact(config, (state, now) => reserve(state, now, config, background)))) {
    logServerEvent('warn', {
      eventName: 'voice.grant.issuance_budget_exhausted',
      attrs: { provider: config.provider },
    });
    throw new SharedGrantBudgetExhausted('语音凭据签发预算暂不可用');
  }
  try {
    return await mint();
  } catch (error) {
    await postpone(config, error, background);
    throw error;
  }
}

export async function refillSharedGrant(config: GrantPoolConfig, mint: Mint): Promise<void> {
  const id = randomUUID();
  const shouldRefill = await transact(config, (state, now) => {
    if (state.refillAfter > now || (state.refill && state.refill.until > now)) return false;
    const ready = state.inventory.filter((entry) => isReady(entry, config, now));
    if (ready.length >= config.minimum || !reserve(state, now, config, true)) return false;
    if (state.inventory.length >= config.maximum) state.inventory = ready;
    state.refill = { id, until: now + config.timeoutMs + 5_000 };
    return true;
  });
  if (!shouldRefill) return;

  let grant: SpeechClientGrant | undefined;
  try {
    grant = await mint(id);
  } catch (error) {
    await postpone(config, error, true);
    throw error;
  } finally {
    await transact(config, (state, now) => {
      if (state.refill?.id !== id) return;
      state.refill = null;
      if (!grant || grant.provider !== config.provider || state.inventory.length >= config.maximum)
        return;
      const expiresAt = Date.parse(grant.expiresAt);
      if (expiresAt - now < config.minRemainingSeconds * 1_000) return;
      state.inventory.push({
        expiresAt,
        capability: config.capability,
        sealed: sealPayload(purpose(config), grant),
        reference: id,
      });
    });
  }
}

export async function replenishSharedGrants(
  mint: (provider: SpeechProvider, reference: string) => Promise<SpeechClientGrant>,
): Promise<void> {
  const enabled = providers.map(sharedGrantConfig).filter((config) => config !== null);
  if (!enabled.length) return;
  const policy = await speechPolicyRepository.get();
  await Promise.all(
    enabled
      .filter((config) => policy.enabledProviderIds.includes(config.provider))
      .map(async (config) => {
        try {
          await refillSharedGrant(config, (reference) => mint(config.provider, reference));
        } catch {
          logServerEvent('warn', {
            eventName: 'voice.grant.pool_refill_failed',
            attrs: { provider: config.provider },
          });
        }
      }),
  );
}
