import { useState, type ReactNode } from 'react';

import { Button, Card, Meter, Tooltip } from '@heroui/react';

import type { AuthState } from '../../shared/ipc-contract.js';
import { formatDateTime } from '../../shared/i18n.js';
import { localizedBillingUrl } from '../../shared/billing-url.js';
import { useBridgeState } from '../shared/bridge.js';
import { PlanBadge } from './plan-badge.js';
import { InfoIcon } from '../shared/icons.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import './sidebar-quota.css';

function useAuthSnapshot(): AuthState {
  return useBridgeState<AuthState>(
    (api) => api.auth.getState(),
    (api, listener) => api.auth.onStateChanged(listener),
    { user: null, preferences: null, signedIn: false, quota: null, stats: null, entitlement: null },
  );
}

/**
 * Package logo next to the word mark: The package name appears only here, and the quota card does not repeat.
 * Take the same `GET /v1/me` snapshot as the quota card; if the snapshot is not available, it will not be displayed. Do not guess a package that may have expired.
 */
export function SidebarPlanBadge(): ReactNode {
  const auth = useAuthSnapshot();
  if (!auth.quota) return null;
  return <PlanBadge pro={auth.entitlement?.source === 'pro'} />;
}

function RealtimeQuotaInfo({
  limit,
  periodEndsAt,
}: {
  limit: string;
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
        className="absolute -top-1 right-0 size-6 min-w-6"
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
        {periodEndsAt ? (
          <p className="mt-1">
            {t('quota.realtime_reset', { time: formatDateTime(locale, periodEndsAt) })}
          </p>
        ) : null}
      </Tooltip.Content>
    </Tooltip>
  );
}

/**
 * Sidebar Credit Card.
 *
 * The quota is only displayed here; no repetition on the homepage. The numbers are all taken from the snapshot of `GET /v1/me`:
 * The client does not calculate cycles or determine gear positions; it does not appear if a snapshot is not available, and it does not display a number that may have expired.
 *
 * The action button ("New email") at the bottom of the sidebar of the HeroUI Pro Mail template has been moved to `primary`'s `sm` column.
 * Open the website pricing page of the current interface language to view the package description.
 */
export function SidebarQuota(): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const auth = useAuthSnapshot();
  const pricingUrl = localizedBillingUrl(locale, 'pricing');
  const quota = auth.quota;
  const limit = quota?.wordsLimitPerPeriod;
  // In Pro, there is no limit on the number of views, and the entire block does not appear; the package identity is only indicated by a logo next to the text label.
  if (!quota || !limit) return null;

  const pro = auth.entitlement?.source === 'pro';
  const realtime = Boolean(auth.quotaBackupEnabled);
  const title = t('quota.get_more');
  const used = realtime ? Math.min(quota.wordsUsedThisPeriod, limit) : quota.wordsUsedThisPeriod;
  const ratio = Math.min(1, used / limit);
  const formattedLimit = limit.toLocaleString(locale);

  return (
    <Card
      data-testid="sidebar-quota"
      className="sidebar-quota gap-0"
      render={(props) => <aside {...props} />}
    >
      <Card.Title className={realtime ? 'font-normal text-muted' : undefined}>{title}</Card.Title>
      {realtime ? (
        <div className="sidebar-quota__summary">
          <div className="sidebar-quota__description">
            <p className="mt-2 text-xs text-muted">
              {t(
                quota.noticeLevel === 'exhausted'
                  ? 'quota.realtime_exhausted'
                  : 'quota.realtime_available',
              )}{' '}
              {t('quota.realtime_pro_benefit')}
            </p>
          </div>
        </div>
      ) : null}
      <div className="relative mt-2">
        <Meter
          aria-label={realtime ? t('quota.realtime_title') : title}
          value={ratio * 100}
          size="sm"
          className="gap-1.5"
        >
          <span
            className={`text-xs tabular-nums ${realtime ? 'pr-6 font-semibold text-foreground' : 'text-muted'}`}
          >
            {t(realtime ? 'quota.realtime_usage' : 'quota.usage', {
              used: used.toLocaleString(locale),
              limit: formattedLimit,
            })}
          </span>
          <Meter.Track>
            <Meter.Fill />
          </Meter.Track>
        </Meter>
        {realtime ? (
          <RealtimeQuotaInfo limit={formattedLimit} periodEndsAt={quota.periodEndsAt} />
        ) : null}
      </div>
      {pro || !pricingUrl ? null : (
        <Button
          variant="primary"
          size="sm"
          fullWidth
          className="mt-3"
          onPress={() => window.open(pricingUrl)}
        >
          {t(realtime ? 'quota.upgrade_pro' : 'quota.upgrade')}
        </Button>
      )}
    </Card>
  );
}
