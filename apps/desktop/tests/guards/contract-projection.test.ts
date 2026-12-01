import { defineProjectionSuite } from '../../../../packages/contracts/testing/client-projection.js';

/** Desktop (Electron main + renderer) is a projection of the contract document; paths and error codes should not contain facts. */
defineProjectionSuite({ client: 'desktop', sourceRoot: 'apps/desktop/src', realtime: true });
