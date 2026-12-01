import {
  isDfDevTestAccountEmail,
  resolveDfDevTestAccountOtp,
  type DfRuntimeModeSignals,
} from '@deepflywheel/dev-account';

import type { ServerEnv } from '../../config/env.js';

type PressayRuntimeEnv = Pick<ServerEnv, 'RUN_MODE' | 'NODE_ENV' | 'DF_ENVIRONMENT'>;

export function getPressayRuntimeSignals(env: PressayRuntimeEnv): DfRuntimeModeSignals {
  return {
    runMode: env.RUN_MODE,
    nodeEnv: env.NODE_ENV,
    environment: env.DF_ENVIRONMENT,
  };
}

export function isPressayDevTestAccountEmail(email: string, env: PressayRuntimeEnv): boolean {
  return isDfDevTestAccountEmail({ email, signals: getPressayRuntimeSignals(env) });
}

export function resolvePressayDevTestAccountOtp(
  email: string,
  env: PressayRuntimeEnv,
): string | null {
  return resolveDfDevTestAccountOtp({
    email,
    allowBillingTestAccount: true,
    signals: getPressayRuntimeSignals(env),
  });
}
