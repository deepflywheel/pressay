import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = fileURLToPath(new URL('.', import.meta.url));

/**
 * Two vitest configurations share the same Profile dummy entry.
 *
 * Only sharing aliases, not `test.include`: The scope must be declared separately for each configuration.
 * Inheriting with mergeConfig will concatenate the include array, and thus the Tier 3 configuration will be silently applied.
 * Bring the default acceptance into the host-exclusive round as well—the layering mechanism becomes ineffective at this step.
 */
export const testAliases = {
  '@runtime-profile-definition': path.resolve(appRoot, 'src/shared/runtime-profile-definition.ts'),
  '@runtime-profile-data-definition': path.resolve(
    appRoot,
    'src/main/runtime/runtime-profile-data-definition.ts',
  ),
  '@runtime-profile-input-coordinator': path.resolve(
    appRoot,
    'src/main/runtime/input-coordinators/testing.ts',
  ),
  '@runtime-profile-ui': path.resolve(
    appRoot,
    'src/renderer/shared/runtime-profile-ui/production.tsx',
  ),
};
