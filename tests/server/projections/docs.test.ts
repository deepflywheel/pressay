import { defineProjectionSuite } from '../../../packages/contracts/testing/client-projection.js';

/** The developer docs site is static content; it must not hand-write API paths or branch on error codes. */
defineProjectionSuite({ client: 'docs', sourceRoot: 'apps/docs/src', realtime: false });
