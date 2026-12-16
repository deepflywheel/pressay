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

/**
 * Account Partition.
 *
 * Only identity and package matters, plus deleting accounts in dangerous areas and logging out at the bottom of the page. The rest of account management (changing emails, invoices, canceling subscriptions)
 * All on the web: putting them on a desktop would only result in a set of items that need to be maintained separately.
 * Forms that may vary from the server at any time. Exit login by staying here instead of on the Hub sidebar: The settings window for the tray also needs to be exitable.
 */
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
  // Same criteria as the sidebar quota card: Only the free version with limited quotas is recommended; unlimited and Pro versions are not involved.
  const upgradable = !pro && typeof auth.quota?.wordsLimitPerPeriod === 'number';

  return (
    <div className="mx-auto flex min-h-full w-full max-w-[700px] flex-col gap-8 pb-2">
      {/*
        The title is at the top, and the value is in gray text below the title. The action is placed to the right: Identity information is for reading, not for modification.
        Placing the email in the right-side control column makes it look like a clickable item.
        Package only includes gear name: The quota number is already in the side bar quota card. Writing it again here is just a second copy that will expire later.
      */}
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
