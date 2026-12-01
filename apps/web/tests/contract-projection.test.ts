import { defineProjectionSuite } from '../../../packages/contracts/testing/client-projection.js';

/** The inline scripts on the official Astro website are also projections; `/api/health` type unregistered paths are displayed here. */
defineProjectionSuite({ client: 'web', sourceRoot: 'apps/web/src', realtime: false });
