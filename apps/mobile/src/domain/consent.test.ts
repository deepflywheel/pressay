import { describe, expect, it } from 'vitest';

import { consentGiven, recordConsent } from './consent';

describe('数据发送同意记录', () => {
  it('判据是账户 × 设备：没同意过的账户要问，同意过的不再问', () => {
    expect(consentGiven({ consentOwnerIds: [], consentOwnerId: null }, 'u1')).toBe(false);
    expect(consentGiven({ consentOwnerIds: ['u2'], consentOwnerId: null }, 'u1')).toBe(false);
    expect(consentGiven({ consentOwnerIds: ['u2', 'u1'], consentOwnerId: null }, 'u1')).toBe(true);
  });

  it('旧版只记最近同意的那一个账户：升级上来视同已同意，再有人同意时并入新记录', () => {
    const legacy = { consentOwnerIds: [], consentOwnerId: 'u1' };

    expect(consentGiven(legacy, 'u1')).toBe(true);
    expect(recordConsent(legacy, 'u2')).toEqual({ consentOwnerIds: ['u1', 'u2'] });
  });

  it('重复同意不重复记；满额时挤掉最早的一个', () => {
    expect(recordConsent({ consentOwnerIds: ['u1', 'u2'], consentOwnerId: 'u1' }, 'u1')).toEqual({
      consentOwnerIds: ['u2', 'u1'],
    });
    const full = {
      consentOwnerIds: Array.from({ length: 64 }, (_, index) => `u${index}`),
      consentOwnerId: null,
    };
    const next = recordConsent(full, 'new').consentOwnerIds;

    expect(next).toHaveLength(64);
    expect(next).not.toContain('u0');
    expect(next.at(-1)).toBe('new');
  });
});
