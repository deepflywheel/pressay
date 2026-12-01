import { defineProjectionSuite } from '../../../../packages/contracts/testing/client-projection.js';

/**
 * Mobile only scans React Native source code; `android/`, `ios/` native clients cannot reference the contract package.
 * Enter the reconciliation collection by recording samples (located in the same directory as recorded-samples.test.ts).
 */
defineProjectionSuite({ client: 'mobile', sourceRoot: 'apps/mobile/src', realtime: true });
