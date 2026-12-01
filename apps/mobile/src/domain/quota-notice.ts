import type { UsageQuota } from '@pressay/contracts';
import type { MobileDeviceFile } from '@pressay/local-storage';
import type { MobileQuotaNoticeAckCommand } from '../native/quota-notice-command';

export type QuotaNoticeLevel = Exclude<UsageQuota['noticeLevel'], 'none'>;
export type QuotaNoticeAcknowledgment = MobileDeviceFile['quotaNoticeAcknowledgment'];

export interface ActiveQuotaNotice {
  ownerId: string;
  level: QuotaNoticeLevel;
  periodEndsAt: string;
  remaining?: number;
}

const NOTICE_RANK: Record<QuotaNoticeLevel, number> = { low: 1, exhausted: 2 };

/**
 * The client only consumes the server's data; the usage is displayed as a progress bar, without any reminders or semantic indication of depletion.
 * For cards of the same or higher grade within the same cycle, only those during idle periods are suppressed; higher grades will still appear again.
 */
export function activeQuotaNotice(
  quota: UsageQuota | null | undefined,
  currentOwnerId: string | null,
  acknowledgment: QuotaNoticeAcknowledgment,
): ActiveQuotaNotice | null {
  if (!quota || !currentOwnerId || quota.noticeLevel === 'none') return null;
  const level = quota.noticeLevel;
  if (
    acknowledgment?.ownerId === currentOwnerId &&
    acknowledgment?.periodEndsAt === quota.periodEndsAt &&
    NOTICE_RANK[acknowledgment.level] >= NOTICE_RANK[level]
  ) {
    return null;
  }
  return { ownerId: currentOwnerId, level, periodEndsAt: quota.periodEndsAt };
}

export function acknowledgeQuotaNotice(
  notice: ActiveQuotaNotice,
): NonNullable<QuotaNoticeAcknowledgment> {
  return { ownerId: notice.ownerId, periodEndsAt: notice.periodEndsAt, level: notice.level };
}

/** The host app consumes typed acknowledgments; different owners refuse, and lower-tier instances in the same cycle cannot cover higher-tier instances that have already been confirmed. */
export function quotaNoticeAcknowledgmentFromCommand(
  command: MobileQuotaNoticeAckCommand,
  currentOwnerId: string | null,
  current: QuotaNoticeAcknowledgment,
): NonNullable<QuotaNoticeAcknowledgment> | null {
  if (!currentOwnerId || command.ownerId !== currentOwnerId) return null;
  if (
    current?.ownerId === command.ownerId &&
    current.periodEndsAt === command.periodEndsAt &&
    NOTICE_RANK[current.level] >= NOTICE_RANK[command.level]
  ) {
    return current;
  }
  return { ownerId: command.ownerId, periodEndsAt: command.periodEndsAt, level: command.level };
}

/** Keyboard one-line receipt after successful delivery: Only occurs when the server-side version is upgraded relative to the snapshot before running. */
export function quotaNoticeAfterDelivery(
  before: UsageQuota | null | undefined,
  quota: UsageQuota | null | undefined,
  currentOwnerId: string | null,
  acknowledgment: QuotaNoticeAcknowledgment,
): ActiveQuotaNotice | null {
  if (!before || !quota || before.periodEndsAt !== quota.periodEndsAt) return null;
  const active = activeQuotaNotice(quota, currentOwnerId, acknowledgment);
  if (!active) return null;
  const previousRank = before.noticeLevel === 'none' ? 0 : NOTICE_RANK[before.noticeLevel];
  return NOTICE_RANK[active.level] > previousRank ? active : null;
}

/**
 * The final state is the main path; the quota refresh is just an enhancement after delivery: wait for the final text to be properly placed in the native result before proceeding.
 * Post `/me`, but the detached chain must not delay the completion of the delivery by the caller, regardless of how slow the before/post process is.
 */
export async function deliverKeyboardResultBeforeQuota(options: {
  deliverResult(): Promise<void>;
  before: Promise<UsageQuota | null>;
  loadAfter(): Promise<UsageQuota | null>;
  ownerId: string | null;
  acknowledgment: QuotaNoticeAcknowledgment;
  realtime?: boolean;
  publish(notice: ActiveQuotaNotice): Promise<void>;
}): Promise<void> {
  await options.deliverResult();
  startKeyboardQuotaEnhancement(options);
}

/** result.json has been submitted and a post-/me enhancement has been initiated once; no waiting for the network, and failure does not reverse the final state of the text. */
export function startKeyboardQuotaEnhancement(options: {
  before: Promise<UsageQuota | null>;
  loadAfter(): Promise<UsageQuota | null>;
  ownerId: string | null;
  acknowledgment: QuotaNoticeAcknowledgment;
  realtime?: boolean;
  publish(notice: ActiveQuotaNotice): Promise<void>;
}): void {
  const after = options.loadAfter();
  void Promise.all([options.before, after])
    .then(async ([before, latest]) => {
      const notice = quotaNoticeAfterDelivery(
        before,
        latest,
        options.ownerId,
        options.acknowledgment,
      );
      if (!notice) return;
      if (options.realtime) {
        if (notice.level !== 'low' || latest?.wordsLimitPerPeriod == null) return;
        const remaining = latest.wordsLimitPerPeriod - latest.wordsUsedThisPeriod;
        if (remaining > 0) await options.publish({ ...notice, remaining });
        return;
      }
      await options.publish(notice);
    })
    .catch(() => undefined);
}
