import { describe, expect, it } from 'vitest';

import { createOwnerEpoch } from './owner-epoch.js';

describe('createOwnerEpoch', () => {
  it('guard 在绑定不变时有效', () => {
    const epoch = createOwnerEpoch();
    epoch.bind('a');
    const guard = epoch.guard();

    expect(guard.ownerId).toBe('a');
    expect(guard.valid()).toBe(true);
  });

  it('换账户使旧 guard 失效', () => {
    const epoch = createOwnerEpoch();
    epoch.bind('a');
    const guard = epoch.guard();
    epoch.bind('b');

    expect(guard.valid()).toBe(false);
    expect(epoch.ownerId()).toBe('b');
  });

  it('登出使旧 guard 失效', () => {
    const epoch = createOwnerEpoch();
    epoch.bind('a');
    const guard = epoch.guard();
    epoch.bind(null);

    expect(guard.valid()).toBe(false);
  });

  it('同账户登出再重登也使旧 guard 失效——只比 ownerId 挡不住这条', () => {
    const epoch = createOwnerEpoch();
    epoch.bind('a');
    const staleGuard = epoch.guard();
    epoch.bind(null);
    epoch.bind('a');

    expect(epoch.ownerId()).toBe('a');
    expect(staleGuard.ownerId).toBe('a');
    expect(staleGuard.valid()).toBe(false);
  });

  it('重绑同一 owner（不经登出）同样递增代次', () => {
    const epoch = createOwnerEpoch();
    epoch.bind('a');
    const guard = epoch.guard();
    epoch.bind('a');

    expect(guard.valid()).toBe(false);
  });

  it('未登录时 guard 捕获 null owner', () => {
    const epoch = createOwnerEpoch();
    const guard = epoch.guard();

    expect(guard.ownerId).toBeNull();
    expect(guard.valid()).toBe(true);
    epoch.bind('a');

    expect(guard.valid()).toBe(false);
  });
});
