import { describe, expect, it } from 'vitest';

import { RUNTIME_PROFILE_DEFINITION as e2eProfile } from '../../src/shared/runtime-profiles/e2e.js';
import { RUNTIME_PROFILE_DEFINITION as devProfile } from '../../src/shared/runtime-profiles/development.js';
import { RUNTIME_PROFILE_DEFINITION as productionProfile } from '../../src/shared/runtime-profiles/production.js';

/* The capsule is not a permanent surface, and Profile space avoidance is not applicable: three profiles at the same landing point. */
describe('胶囊落点不分 Profile', () => {
  it('Profile 定义里没有任何落点偏移字段', () => {
    for (const profile of [productionProfile, devProfile, e2eProfile]) {
      expect(Object.keys(profile).some((key) => /lane|offset/i.test(key))).toBe(false);
    }
  });
});
