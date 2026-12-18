import { useState, type ReactNode } from 'react';

import { UserIcon } from '../../shared/icons.js';
import { Avatar, Button } from '@heroui/react';

import { localizedBillingUrl } from '../../../shared/billing-url.js';
import { useBridgeState } from '../../shared/bridge.js';
import { ProBadge } from '../plan-badge.js';
import { SettingRow, SettingSection } from './setting-row.js';
import { useDesktopLocalization } from '../../shared/i18n.js';
import type { AuthState } from '../../../shared/ipc-contract.js';
import { PillButton } from './controls.js';
import { DeleteAccountDialog } from './delete-account-dialog.js';
import { SignOutDialog } from './sign-out-dialog.js';

const PLAN_LABEL: Record<string, string> = { free: '免费版', pro: '专业版' };

/** Keep sign-out accessible here when Settings is opened from the system menu. */
export function AccountPane(): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const auth = useBridgeState<AuthState>(
    (api) => api.auth.getState(),
    (api, listener) => api.auth.onStateChanged(listener),
    { user: null, preferences: null, signedIn: false, quota: null, stats: null, entitlement: null },
  );
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [signOutOpen, setSignOutOpen] = useState(false);
  const pricingUrl = localizedBillingUrl(locale, 'pricing');
  const billingUrl = localizedBillingUrl(locale, 'billing');
  const pro = auth.entitlement?.source === 'pro';
  // Show the upgrade action only for Free accounts with a finite allowance.
  const upgradable = !pro && typeof auth.quota?.wordsLimitPerPeriod === 'number';

  return (
    <div className="mx-auto flex min-h-full w-full max-w-[700px] flex-col gap-9">
      {/* Identity and plan are read-only. Weekly usage lives in the sidebar. */}
      <SettingSection>
        <SettingRow
          title="电子邮件"
          description={
            <span className="inline-flex items-center gap-2" data-user-content>
              <Avatar key={auth.user?.id} className="size-6">
                {auth.signedIn && auth.avatarUri ? (
                  <Avatar.Image src={auth.avatarUri} alt="" />
                ) : null}
                <Avatar.Fallback>
                  <UserIcon />
                </Avatar.Fallback>
              </Avatar>
              {auth.user?.email ?? '未登录'}
            </span>
          }
        />
        <SettingRow
          title="套餐"
          description={
            pro ? (
              <span className="inline-flex items-center gap-2">
                <ProBadge />
                {PLAN_LABEL.pro}
              </span>
            ) : (
              'Free'
            )
          }
        >
          {upgradable && pricingUrl ? (
            <PillButton
              label={t('quota.upgrade')}
              tone="upsell"
              onClick={() => window.open(pricingUrl)}
            />
          ) : null}
        </SettingRow>
        {billingUrl ? (
          <SettingRow title={t('account.billing')} description={t('account.billing_help')}>
            <PillButton label={t('account.billing')} onClick={() => window.open(billingUrl)} />
          </SettingRow>
        ) : null}
      </SettingSection>

      {/* Delete the account separately to create a dangerous group, separated from the exit login at the bottom of the page: both are "leaving," but being placed next to each other means waiting for a accidental click. */}
      <SettingSection title="危险区域">
        <SettingRow title="删除账户">
          <PillButton
            label={t('action.delete')}
            tone="danger"
            onClick={() => setDeleteConfirmOpen(true)}
          />
        </SettingRow>
      </SettingSection>

      {/* Exit login is the only permanent footer action: positioned below the danger zone, right-aligned at the bottom of the page (min-h-full fills the scroll area, mt-auto pushes to the bottom). */}
      <div className="mt-auto flex justify-end pt-8">
        <Button variant="tertiary" onPress={() => setSignOutOpen(true)}>
          退出登录
        </Button>
      </div>
      <SignOutDialog open={signOutOpen} onClose={() => setSignOutOpen(false)} />

      {deleteConfirmOpen && auth.user ? (
        <DeleteAccountDialog
          accountEmail={auth.user.email}
          onClose={() => setDeleteConfirmOpen(false)}
        />
      ) : null}
    </div>
  );
}
