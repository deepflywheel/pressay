// Testing identity and fixed verification codes
export {
  DF_DEV_BILLING_TEST_ACCOUNT_EMAIL,
  DF_DEV_TEST_ACCOUNT_EMAIL,
  DF_DEV_TEST_ACCOUNT_OTP,
  DF_DEV_TEST_ACCOUNT_PHONE,
} from './test-accounts.js';

// Environmental Access Control and Credential Verification
export {
  isDfDevTestAccountCredential,
  isDfDevTestAccountEmail,
  isDfDevTestAccountEnabled,
  resolveDfDevTestAccountOtp,
} from './test-accounts.js';
export type { DfRuntimeModeSignals } from './test-accounts.js';
