import { DEFAULT_MY_PREFERENCES, GET_ME_RESPONSE_SCHEMA } from '@pressay/contracts';
import { describe, expect, it } from 'vitest';

import { offlineQaMe } from './offline-qa-me';

const user = {
  id: '00000000-0000-4000-8000-00000000a11e',
  email: 'demo@pressay.invalid',
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('断网 fixture 的 /v1/me 替身', () => {
  it('满足 Me 契约，身份与偏好取本机账户缓存', () => {
    const preferences = { ...DEFAULT_MY_PREFERENCES, onboardingCompleted: true };
    const me = offlineQaMe({ user, preferences });

    expect(GET_ME_RESPONSE_SCHEMA.parse(me)).toEqual(me);
    expect(me?.user).toEqual(user);
    expect(me?.preferences).toEqual(preferences);
    expect(me?.quota.noticeLevel).toBe('none');
  });

  it('账户还没有偏好回执时不编造偏好', () => {
    expect(offlineQaMe({ user })).toBeNull();
  });
});
