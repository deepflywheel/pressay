import { createOwnerEpoch } from '@pressay/local-storage';
import { describe, expect, it } from 'vitest';

import { RequiredKeyboardResultDeliveryQueue } from './keyboard-result-delivery';
import { canLandAccountAsync } from './owner-scope';

describe('账户级异步落地门', () => {
  it('三条件齐备才开门：代次未变、目录属同 owner、装载已完成', () => {
    const epoch = createOwnerEpoch();
    epoch.bind('owner-a');
    const guard = epoch.guard();

    expect(canLandAccountAsync({ guard, loadedOwner: 'owner-a', accountLoaded: true })).toBe(true);
    expect(canLandAccountAsync({ guard, loadedOwner: 'owner-a', accountLoaded: false })).toBe(
      false,
    );
    expect(canLandAccountAsync({ guard, loadedOwner: 'owner-b', accountLoaded: true })).toBe(false);
    expect(canLandAccountAsync({ guard, loadedOwner: null, accountLoaded: true })).toBe(false);
  });

  it('未登录时暂存的 guard 永远不落地', () => {
    const epoch = createOwnerEpoch();
    const guard = epoch.guard();

    expect(canLandAccountAsync({ guard, loadedOwner: null, accountLoaded: false })).toBe(false);
    epoch.bind('owner-a');
    // Even if the login is completed later and the directory is loaded, the temporary storage of the null substitute is invalidated.
    expect(canLandAccountAsync({ guard, loadedOwner: 'owner-a', accountLoaded: true })).toBe(false);
  });

  it('同账户登出重登也关门：ownerId 相等挡不住，代次必须未变（J-M4 核心）', () => {
    const epoch = createOwnerEpoch();
    epoch.bind('owner-a');
    const guard = epoch.guard();
    // Log out and re-log in with the same account: The binding has changed twice, the disk copy has been reloaded, and the old snapshot must be discarded entirely.
    epoch.bind(null);
    epoch.bind('owner-a');

    expect(guard.ownerId).toBe('owner-a');
    expect(canLandAccountAsync({ guard, loadedOwner: 'owner-a', accountLoaded: true })).toBe(false);
    // The guard of the new generation is implemented properly.
    expect(
      canLandAccountAsync({ guard: epoch.guard(), loadedOwner: 'owner-a', accountLoaded: true }),
    ).toBe(true);
  });

  it('键盘 exact 重试跨代次不驱动词典收尾：换账户中途完成的异步不落地（J-M2 核心）', async () => {
    const epoch = createOwnerEpoch();
    epoch.bind('owner-a');
    const queue = new RequiredKeyboardResultDeliveryQueue();
    const finished: string[] = [];
    let persisted = 0;
    // Same as the stage of AppProvider: capture the guard at the moment of saving, and check three conditions before finishingExact.
    const stageGuard = epoch.guard();
    let loadedOwner: string | null = 'owner-a';
    queue.stage({
      requestId: 'req-1',
      refinedText: '甲的正文',
      persistExact: async () => {
        persisted += 1;
      },
      startPostDelivery: () => undefined,
      finishExact: async (refinedText) => {
        if (!canLandAccountAsync({ guard: stageGuard, loadedOwner, accountLoaded: true })) return;
        finished.push(refinedText);
      },
      onBlocked: () => undefined,
      onCompleted: () => undefined,
    });
    // Saved before replaying, logged in with account B (or logged in with the same account): guard invalid.
    epoch.bind(null);
    epoch.bind('owner-b');
    loadedOwner = 'owner-b';

    await expect(queue.flush('req-1')).resolves.toBe(true);
    expect(persisted).toBe(1);
    expect(finished).toEqual([]);
  });
});
