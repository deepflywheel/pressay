import { useState, type ReactNode } from 'react';

import { Button, Meter, Tooltip } from '@heroui/react';

import type { AuthState } from '../../shared/ipc-contract.js';
import { formatDateTime } from '../../shared/i18n.js';
import { localizedBillingUrl } from '../../shared/billing-url.js';
import { PlanBadge } from './plan-badge.js';
import { ArrowUpRightIcon, InfoIcon } from '../shared/icons.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import './sidebar-quota.css';

type SidebarProps = { auth: AuthState };

export function SidebarPlanBadge({ auth }: SidebarProps): ReactNode {
  if (!auth.quota) return null;
  return <PlanBadge pro={auth.entitlement?.source === 'pro'} />;
}

function RealtimeQuotaInfo({
  limit,
  exhausted,
  periodEndsAt,
}: {
  limit: string;
  exhausted: boolean;
  periodEndsAt: string | null;
}): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const [open, setOpen] = useState(false);

  return (
    <Tooltip
      delay={0}
      closeDelay={0}
      isOpen={open}
      onOpenChange={setOpen}
      shouldCloseOnPress={false}
    >
      <Button
        isIconOnly
        size="sm"
        variant="ghost"
        className="-mr-1 size-6 min-w-6"
        aria-label={t('quota.realtime_info')}
        onHoverStart={() => setOpen(true)}
        onPress={() => setOpen(true)}
      >
        <InfoIcon size={14} className="text-muted" />
      </Button>
      <Tooltip.Content
        placement="right"
        className="max-w-64 break-normal whitespace-normal data-[exiting=true]:animate-none"
      >
        <p className="font-semibold">{t('quota.realtime_title')}</p>
        <p className="mt-1">{t('quota.realtime_detail', { limit })}</p>
        <p className="mt-1">
          {t(exhausted ? 'quota.realtime_continue' : 'quota.realtime_available')}
        </p>
        <p className="mt-1">{t('quota.realtime_pro_benefit')}</p>
        {periodEndsAt ? (
          <p className="mt-1">
            {t('quota.realtime_reset', { time: formatDateTime(locale, periodEndsAt) })}
          </p>
        ) : null}
      </Tooltip.Content>
    </Tooltip>
  );
}

// Unlimited plans and unknown snapshots have no meter. Only the server determines the reset date.
export function SidebarQuota({ auth }: SidebarProps): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const pricingUrl = localizedBillingUrl(locale, 'pricing');
  const quota = auth.quota;
  const limit = quota?.wordsLimitPerPeriod;
  if (!quota || !limit || auth.entitlement?.source === 'pro') return null;

  const realtime = Boolean(auth.quotaBackupEnabled);
  const exhausted = quota.noticeLevel === 'exhausted';
  const title = t(realtime ? 'quota.realtime_title' : 'quota.get_more');
  const used = realtime ? Math.min(quota.wordsUsedThisPeriod, limit) : quota.wordsUsedThisPeriod;
  const formattedLimit = limit.toLocaleString(locale);
  const number = used.toLocaleString(locale);
  const usage = t(realtime ? 'quota.realtime_usage' : 'quota.usage', {
    used: number,
    limit: formattedLimit,
  });

  return (
    <aside data-testid="sidebar-quota" className="sidebar-quota">
      <div className="flex min-h-6 items-center justify-between text-xs font-medium text-muted">
        {realtime && exhausted ? t('quota.realtime_exhausted') : title}
        {realtime ? (
          <RealtimeQuotaInfo
            limit={formattedLimit}
            exhausted={exhausted}
            periodEndsAt={quota.periodEndsAt}
          />
        ) : null}
      </div>
      <Meter
        aria-label={title}
        aria-valuetext={usage}
        value={Math.min(1, used / limit) * 100}
        size="sm"
        className="mt-1 gap-2.5"
      >
        <span className="text-sm tabular-nums text-muted">
          <strong className="font-semibold text-foreground">{number}</strong>
          {usage.slice(number.length)}
        </span>
        <Meter.Track>
          <Meter.Fill />
        </Meter.Track>
      </Meter>
      {pricingUrl ? (
        <Button
          variant="ghost"
          size="sm"
          className="quota-upgrade"
          onPress={() => window.open(pricingUrl)}
        >
          {t('quota.upgrade_pro')}
          <ArrowUpRightIcon size={15} />
        </Button>
      ) : null}
    </aside>
  );
}
