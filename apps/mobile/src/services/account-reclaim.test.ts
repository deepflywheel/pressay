import { beforeEach, describe, expect, it, vi } from 'vitest';

import { reclaimPendingAccountDeletions } from './account-reclaim';
import { recentDevlog, resetDevlogForTests } from './devlog';

beforeEach(() => {
  resetDevlogForTests();
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
});

describe('注销待删目录的启动补删', () => {
  it('只删带待删标记的目录；登出未标记的目录一个都不碰', async () => {
    const deleteAccountData = vi.fn(async (_ownerId: string) => undefined);
    await reclaimPendingAccountDeletions(
      {
        // The native API only returns the marked directories: The directories for logging out and leaving the device are not included in this list.
        listPendingAccountDeletions: async () => ['user-a', 'user-b'],
        deleteAccountData,
      },
      () => null,
    );

    expect(deleteAccountData.mock.calls.map(([id]) => id)).toEqual(['user-a', 'user-b']);
    expect(recentDevlog()).toEqual([]);
  });

  it('跳过当前登录账户，保留它的待处理状态', async () => {
    const deleteAccountData = vi.fn(async (_ownerId: string) => undefined);
    const pending = await reclaimPendingAccountDeletions(
      {
        listPendingAccountDeletions: async () => ['user-current', 'user-orphan'],
        deleteAccountData,
      },
      () => 'user-current',
    );

    expect(deleteAccountData.mock.calls.map(([id]) => id)).toEqual(['user-orphan']);
    expect(pending).toBe('pending');
  });

  it('单个目录删失败记 Devlog 并继续删其余；下次启动标记还在', async () => {
    const deleteAccountData = vi.fn(async (ownerId: string) => {
      if (ownerId === 'user-a') throw new Error('disk busy');
    });
    await reclaimPendingAccountDeletions(
      {
        listPendingAccountDeletions: async () => ['user-a', 'user-b'],
        deleteAccountData,
      },
      () => null,
    );

    expect(deleteAccountData).toHaveBeenCalledTimes(2);
    const [entry] = recentDevlog();

    expect(entry?.level).toBe('error');
    expect(entry?.event).toBe('account.reclaim.delete_failed');
  });

  it('清单读取失败只记警告，不打断启动', async () => {
    await expect(
      reclaimPendingAccountDeletions(
        {
          listPendingAccountDeletions: async () => {
            throw new Error('native detached');
          },
          deleteAccountData: async () => undefined,
        },
        () => null,
      ),
    ).resolves.toBe('unavailable');
    expect(recentDevlog().map((entry) => entry.event)).toEqual(['account.reclaim.list_failed']);
  });
});
