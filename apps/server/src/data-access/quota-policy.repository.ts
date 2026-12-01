import type { EntitlementSource } from '@pressay/contracts';
import { getServerEnv } from '../config/env.js';
import { betaProRepository } from './beta-pro.repository.js';
import { readPaidEntitlement } from './paid-entitlement.repository.js';

export interface EffectiveQuotaPolicy {
  readonly limit: number | null;
  readonly source: EntitlementSource;
}

export const quotaPolicyRepository = {
  async effectivePolicy(
    userId: string,
    _plan: string,
    now = new Date(),
  ): Promise<EffectiveQuotaPolicy> {
    if ((await readPaidEntitlement(userId, now)).active) return { limit: null, source: 'pro' };
    if (getServerEnv().PRESSAY_BETA_PRO_ENABLED && (await betaProRepository.isGranted(userId))) {
      return { limit: null, source: 'pro' };
    }
    return { limit: getServerEnv().PRESSAY_FREE_WEEKLY_WORD_LIMIT, source: 'free' };
  },
};
