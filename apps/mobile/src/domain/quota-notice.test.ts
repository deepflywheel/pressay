import type { UsageQuota } from '@pressay/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  acknowledgeQuotaNotice,
  activeQuotaNotice,
  quotaNoticeAcknowledgmentFromCommand,
  quotaNoticeAfterDelivery,
  deliverKeyboardResultBeforeQuota,
} from './quota-notice';

function quota(overrides: Partial<UsageQuota>): UsageQuota {
  return {
    wordsUsedThisPeriod: 10,
    wordsLimitPerPeriod: 100,
    periodEndsAt: '2026-08-31T00:00:00.000Z',
    noticeLevel: 'none',
    ...overrides,
  };
}

describe('quota notice', () => {
  it('[me.quota-notice-client-owner] 提示与耗尽只读 noticeLevel，不从 ratio 推导', () => {
    expect(
      activeQuotaNotice(quota({ wordsUsedThisPeriod: 100, noticeLevel: 'none' }), 'owner-1', null),
    ).toBeNull();
    expect(
      activeQuotaNotice(quota({ wordsUsedThisPeriod: 1, noticeLevel: 'low' }), 'owner-1', null),
    ).toEqual({
      ownerId: 'owner-1',
      level: 'low',
      periodEndsAt: '2026-08-31T00:00:00.000Z',
    });
    expect(
      activeQuotaNotice(
        quota({ wordsUsedThisPeriod: 1, noticeLevel: 'exhausted' }),
        'owner-1',
        null,
      )?.level,
    ).toBe('exhausted');
  });

  it('同设备同周期同档只主动提醒一次，升级档与新周期重新出现', () => {
    const low = activeQuotaNotice(quota({ noticeLevel: 'low' }), 'owner-1', null)!;
    const acknowledgment = acknowledgeQuotaNotice(low);

    expect(activeQuotaNotice(quota({ noticeLevel: 'low' }), 'owner-1', acknowledgment)).toBeNull();
    expect(
      activeQuotaNotice(quota({ noticeLevel: 'exhausted' }), 'owner-1', acknowledgment)?.level,
    ).toBe('exhausted');
    expect(
      activeQuotaNotice(
        quota({
          noticeLevel: 'low',
          periodEndsAt: '2026-09-07T00:00:00.000Z',
        }),
        'owner-1',
        acknowledgment,
      )?.level,
    ).toBe('low');
  });

  it('确认 exhausted 后不因服务端临时降档重复 low 卡片', () => {
    const acknowledgment = acknowledgeQuotaNotice(
      activeQuotaNotice(quota({ noticeLevel: 'exhausted' }), 'owner-1', null)!,
    );

    expect(activeQuotaNotice(quota({ noticeLevel: 'low' }), 'owner-1', acknowledgment)).toBeNull();
  });

  it('device.json 跨登出保留时，不用 A 账户的同周期已读压掉 B', () => {
    const acknowledgment = acknowledgeQuotaNotice(
      activeQuotaNotice(quota({ noticeLevel: 'exhausted' }), 'owner-a', null)!,
    );

    expect(
      activeQuotaNotice(quota({ noticeLevel: 'exhausted' }), 'owner-a', acknowledgment),
    ).toBeNull();
    expect(
      activeQuotaNotice(quota({ noticeLevel: 'exhausted' }), 'owner-b', acknowledgment),
    ).toMatchObject({
      ownerId: 'owner-b',
      level: 'exhausted',
    });
  });

  it('交付回执只在服务端档位升级时出现，已确认档不重复', () => {
    const exhausted = quota({ noticeLevel: 'exhausted' });

    expect(
      quotaNoticeAfterDelivery(quota({ noticeLevel: 'low' }), exhausted, 'owner-1', null)?.level,
    ).toBe('exhausted');
    expect(quotaNoticeAfterDelivery(exhausted, exhausted, 'owner-1', null)).toBeNull();
    expect(
      quotaNoticeAfterDelivery(quota({ noticeLevel: 'low' }), exhausted, 'owner-1', {
        ownerId: 'owner-1',
        periodEndsAt: exhausted.periodEndsAt,
        level: 'exhausted',
      }),
    ).toBeNull();
    expect(quotaNoticeAfterDelivery(null, exhausted, 'owner-1', null)).toBeNull();
    expect(
      quotaNoticeAfterDelivery(
        quota({
          noticeLevel: 'none',
          periodEndsAt: '2026-08-24T00:00:00.000Z',
        }),
        exhausted,
        'owner-1',
        null,
      ),
    ).toBeNull();
  });

  it('run 的 fresh before 不可被另一设备留下的缓存或上一周期快照替代', () => {
    const after = quota({ noticeLevel: 'exhausted' });
    const staleFromAnotherDevice = quota({ noticeLevel: 'exhausted' });
    const freshForThisRun = quota({ noticeLevel: 'low' });

    expect(quotaNoticeAfterDelivery(staleFromAnotherDevice, after, 'owner-1', null)).toBeNull();
    expect(quotaNoticeAfterDelivery(freshForThisRun, after, 'owner-1', null)?.level).toBe(
      'exhausted',
    );
    expect(
      quotaNoticeAfterDelivery(
        quota({
          noticeLevel: 'none',
          periodEndsAt: '2026-08-24T00:00:00.000Z',
        }),
        after,
        'owner-1',
        null,
      ),
    ).toBeNull();
  });

  it('键盘确认按 owner 隔离且不能把同周期档位降级', () => {
    const command = {
      action: 'ack-quota-notice' as const,
      commandId: 'command-1',
      ownerId: 'owner-1',
      periodEndsAt: '2026-08-31T00:00:00.000Z',
      level: 'low' as const,
      hostSessionGeneration: 2,
      shownAt: '2026-08-25T12:00:00.000Z',
    };

    expect(quotaNoticeAcknowledgmentFromCommand(command, 'owner-2', null)).toBeNull();
    expect(quotaNoticeAcknowledgmentFromCommand(command, 'owner-1', null)).toEqual({
      ownerId: 'owner-1',
      periodEndsAt: command.periodEndsAt,
      level: 'low',
    });
    expect(
      quotaNoticeAcknowledgmentFromCommand(command, 'owner-1', {
        ownerId: 'owner-1',
        periodEndsAt: command.periodEndsAt,
        level: 'exhausted',
      }),
    ).toEqual({ ownerId: 'owner-1', periodEndsAt: command.periodEndsAt, level: 'exhausted' });
  });

  it('交付正文不等待永不返回的 before/post 额度增强', async () => {
    const never = new Promise<UsageQuota | null>(() => undefined);
    const calls: string[] = [];
    await deliverKeyboardResultBeforeQuota({
      deliverResult: async () => {
        calls.push('delivered');
      },
      before: never,
      loadAfter: () => {
        calls.push('post-started');
        return never;
      },
      ownerId: 'owner-1',
      acknowledgment: null,
      publish: async () => {
        calls.push('published');
      },
    });

    expect(calls).toEqual(['delivered', 'post-started']);
  });

  it('交付后服务端档位升级才经独立 typed notice 出口发布', async () => {
    const calls: string[] = [];
    await deliverKeyboardResultBeforeQuota({
      deliverResult: async () => {
        calls.push('delivered');
      },
      before: Promise.resolve(quota({ noticeLevel: 'low' })),
      loadAfter: async () => quota({ noticeLevel: 'exhausted' }),
      ownerId: 'owner-1',
      acknowledgment: null,
      publish: async (notice) => {
        calls.push(`notice:${notice.level}`);
      },
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(calls).toEqual(['delivered', 'notice:exhausted']);
  });

  it.each([
    ['low', 4200, true],
    ['exhausted', 5200, false],
  ] as const)(
    '新版额度交付后首次到达 %s 仅在有余额时发布',
    async (noticeLevel, wordsUsedThisPeriod, expected) => {
      const publish = vi.fn(async () => undefined);
      await deliverKeyboardResultBeforeQuota({
        deliverResult: async () => undefined,
        before: Promise.resolve(quota({ noticeLevel: 'none' })),
        loadAfter: async () =>
          quota({ noticeLevel, wordsUsedThisPeriod, wordsLimitPerPeriod: 5000 }),
        ownerId: 'owner-1',
        acknowledgment: null,
        realtime: true,
        publish,
      });
      await Promise.resolve();
      if (expected)
        expect(publish).toHaveBeenCalledWith(
          expect.objectContaining({ level: 'low', remaining: 800 }),
        );
      else expect(publish).not.toHaveBeenCalled();
    },
  );

  it('正文 required write 拒绝时不启动额度增强，更不能伪装已交付', async () => {
    const loadAfter = vi.fn(async () => quota({ noticeLevel: 'exhausted' }));

    await expect(
      deliverKeyboardResultBeforeQuota({
        deliverResult: async () => {
          throw new Error('run_result_write_failed');
        },
        before: Promise.resolve(quota({ noticeLevel: 'low' })),
        loadAfter,
        ownerId: 'owner-1',
        acknowledgment: null,
        publish: vi.fn(async () => undefined),
      }),
    ).rejects.toThrow('run_result_write_failed');
    expect(loadAfter).not.toHaveBeenCalled();
  });
});
