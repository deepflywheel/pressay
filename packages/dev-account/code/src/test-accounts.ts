// Testing identity and fixed verification codes
export const DF_DEV_TEST_ACCOUNT_EMAIL = 'dev@df.test';
export const DF_DEV_BILLING_TEST_ACCOUNT_EMAIL = 'billing@df.test';
export const DF_DEV_TEST_ACCOUNT_PHONE = '19900000000';
export const DF_DEV_TEST_ACCOUNT_OTP = '123456';

// Environmental signals and activation of access control
export interface DfRuntimeModeSignals {
  readonly runMode?: string | undefined;
  readonly nodeEnv?: string | undefined;
  readonly environment?: string | undefined;
}

const normalize = (value: string | undefined): string | null => {
  const normalized = value?.trim().toLowerCase();
  return normalized ? normalized : null;
};

/**
 * All signals are enabled only when explicitly set to development.
 * Production, staging, unknown values, missing or conflicting values all result in a fail-closed.
 */
export function isDfDevTestAccountEnabled(signals: DfRuntimeModeSignals): boolean {
  const values = [
    normalize(signals.runMode),
    normalize(signals.nodeEnv),
    normalize(signals.environment),
  ].filter((value): value is string => value !== null);

  return values.length > 0 && values.every((value) => value === 'development');
}

// Test account identification and credential verification
interface DfDevTestAccountEmailInput {
  readonly email: string;
  readonly allowBillingTestAccount?: boolean;
}

export function isDfDevTestAccountEmail(
  input: DfDevTestAccountEmailInput & {
    readonly signals: DfRuntimeModeSignals;
  },
): boolean {
  const email = input.email.trim().toLowerCase();
  return (
    isDfDevTestAccountEnabled(input.signals) &&
    (email === DF_DEV_TEST_ACCOUNT_EMAIL ||
      (input.allowBillingTestAccount === true && email === DF_DEV_BILLING_TEST_ACCOUNT_EMAIL))
  );
}

export function resolveDfDevTestAccountOtp(
  input: (
    | DfDevTestAccountEmailInput
    | {
        readonly phone: string;
      }
  ) & {
    readonly signals: DfRuntimeModeSignals;
  },
): string | null {
  if ('phone' in input) {
    const phone = input.phone.trim();
    return isDfDevTestAccountEnabled(input.signals) &&
      (phone === DF_DEV_TEST_ACCOUNT_PHONE || phone === `+86${DF_DEV_TEST_ACCOUNT_PHONE}`)
      ? DF_DEV_TEST_ACCOUNT_OTP
      : null;
  }
  return isDfDevTestAccountEmail(input) ? DF_DEV_TEST_ACCOUNT_OTP : null;
}

export function isDfDevTestAccountCredential(
  input: DfDevTestAccountEmailInput & {
    readonly otp: string;
    readonly signals: DfRuntimeModeSignals;
  },
): boolean {
  return isDfDevTestAccountEmail(input) && input.otp === DF_DEV_TEST_ACCOUNT_OTP;
}
