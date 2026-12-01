import { defineProjectionSuite } from '../../../packages/contracts/testing/client-projection.js';

/** The Admin application only calls `*_ENDPOINT` metadata; the keys in the error code mapping table should also be within the document enumeration. */
defineProjectionSuite({ client: 'admin', sourceRoot: 'apps/admin/src', realtime: false });
