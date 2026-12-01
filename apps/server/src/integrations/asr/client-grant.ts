import { getSpeechFromEnv, SpeechError, type SpeechClientGrant } from '@deepflywheel/speech';
import { SPEECH_FLOW_PROVIDER_SESSION_MAX_MS } from '@pressay/contracts';

import { getServerEnv } from '../../config/env.js';
import { findSupportedSpeechProvider } from '../../modules/speech/provider-directory.js';
import {
  mintBudgetedGrant,
  sharedGrantConfig,
  SharedGrantBudgetExhausted,
} from '../../modules/speech-runs/shared-grants.js';
import { recordAlarmMetric } from '../../platform/alarm-metrics.js';
import { logServerEvent } from '../../platform/logger.js';

const PROVIDER_SESSION_SECONDS = SPEECH_FLOW_PROVIDER_SESSION_MAX_MS / 1_000;
const GRANT_TTL_SECONDS = 10 * 60;
const BAILIAN_GRANT_TTL_SECONDS = 2 * 60;
type DirectProvider = 'soniox' | 'bailian';

/**
 * Reissue the direct grant in the resolved candidate order. Candidate resolution (account preference ∩ Admin whitelist ∩
 * Client declaration ∩ runtime ∩ data domain is uniquely defined in modules/speech/resolve.ts;
 * This function is responsible for attempting each case one by one and throwing an error if all attempts fail.
 */
export async function issuePressaySpeechGrant(input: {
  readonly candidates: readonly string[];
  readonly clientReference: string;
  readonly issuance?: 'background' | 'reserved';
}): Promise<SpeechClientGrant> {
  let lastError: unknown;
  for (const candidate of input.candidates) {
    const provider = candidate as DirectProvider;
    // Skipping is a silent dead end: the same mistake made when not trying anything, as opposed to "failing when trying everything".
    // Afterwards, only "upstream_unavailable" remained. All candidates that were not tried must be documented.
    if (!['soniox', 'bailian'].includes(provider)) {
      logServerEvent('warn', {
        eventName: 'voice.grant.candidate_skipped',
        attrs: { provider: candidate, reason: 'no_direct_adapter' },
      });
      continue;
    }
    const runtime = runtimeFor(provider);
    if (!runtime) {
      logServerEvent('warn', {
        eventName: 'voice.grant.candidate_skipped',
        attrs: { provider, reason: 'credential_missing' },
      });
      continue;
    }
    try {
      const mint = () =>
        runtime.issueClientGrant({
          clientReference: input.clientReference,
          maxSessionSeconds: PROVIDER_SESSION_SECONDS,
        });
      const pool = input.issuance === 'reserved' ? null : sharedGrantConfig(provider);
      const grant = pool
        ? await mintBudgetedGrant(pool, mint, input.issuance === 'background')
        : await mint();
      recordAlarmMetric('SpeechGrant', { Outcome: 'issued' });
      return grant;
    } catch (error) {
      lastError = error;
      logServerEvent('warn', {
        eventName: 'voice.grant.provider_failed',
        attrs: {
          provider,
          error_code:
            error instanceof SpeechError || error instanceof SharedGrantBudgetExhausted
              ? error.code
              : 'unknown',
        },
      });
    }
  }
  // All candidates not signed out: No backup provider for production, this oral presentation will definitely fail.
  recordAlarmMetric('SpeechGrant', { Outcome: 'failed' });
  throw lastError instanceof Error
    ? lastError
    : new SpeechError('unavailable', '语音服务暂时不可用', true);
}

/** One of the prerequisites for Admin enablement: whether the Realm credentials of this provider are properly configured for the current deployment. */
export function hasSpeechProviderCredential(provider: string): boolean {
  const env = getServerEnv();
  if (provider === 'soniox') return Boolean(env.DF_SPEECH_SONIOX_API_KEY);
  if (provider === 'bailian') return Boolean(env.DF_SPEECH_BAILIAN_API_KEY);
  return false;
}

function runtimeFor(provider: DirectProvider) {
  const env = getServerEnv();
  // The Hundred Refinement Short-term key inherits all permissions from the parent key and cannot be narrowed down during issuance. The permission domain of the parent key is the one that is issued.
  // The permission domain of the client's credentials. Therefore, only the dedicated ASR Key is recognized here: if it is absent, the provider cannot issue the certificate.
  // Do not revert to the DF_LLM_API_KEY that allows text reasoning.
  const apiKey =
    provider === 'soniox' ? env.DF_SPEECH_SONIOX_API_KEY : env.DF_SPEECH_BAILIAN_API_KEY;
  if (!apiKey) return null;
  return getSpeechFromEnv({
    env: {
      NODE_ENV: env.NODE_ENV,
      DF_SPEECH_PROVIDER: provider,
      DF_SPEECH_TRANSPORT: 'direct-grant',
      // The unique model fact is located in modules/speech/provider-directory.ts, and it is displayed by Admin in the same origin.
      DF_SPEECH_MODEL: findSupportedSpeechProvider(provider)?.model ?? '',
      DF_SPEECH_REGION: provider === 'bailian' ? 'cn' : 'us',
      DF_SPEECH_MAX_SESSION_SECONDS: String(PROVIDER_SESSION_SECONDS),
      DF_SPEECH_GRANT_TTL_SECONDS: String(
        provider === 'bailian' ? BAILIAN_GRANT_TTL_SECONDS : GRANT_TTL_SECONDS,
      ),
      // The single adapter credential slot of Speech Package maintains vendor neutrality; the external configuration of Pressay has been separated by vendor.
      DF_SPEECH_PROVIDER_API_KEY: apiKey,
      DF_SPEECH_TIMEOUT_MS: String(env.DF_SPEECH_TIMEOUT_MS),
    },
  });
}
