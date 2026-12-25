import { useState, type ReactNode } from 'react';

import type { UpdateState } from '../../../shared/desktop-status.js';

import { localizedWebUrl } from '../../../shared/i18n.js';
import { bridge } from '../../shared/bridge.js';
import { useDesktopLocalization } from '../../shared/i18n.js';
import { SettingRow, SettingSection } from './setting-row.js';

import { LinkRow, PillButton } from './controls.js';
import { PressayWordmark } from '../../shared/brand.js';
import { UpdateDialog } from '../../shared/update-dialog.js';

/** Open release notes and legal documents on the website so they stay up to date. */
export function AboutPane({ updates }: { updates: UpdateState }): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const open = (path: string) => () => window.open(localizedWebUrl(locale, path));

  const ready = updates.status === 'downloaded';
  const busy = ['checking', 'available', 'downloading', 'installing'].includes(updates.status);
  const label = () => {
    switch (updates.status) {
      case 'downloaded':
        return t('action.restart_update');
      case 'checking':
        return t('update.checking');
      case 'available':
      case 'downloading':
        return t('update.downloading', { percent: updates.percent });
      case 'installing':
        return t('update.installing');
      case 'error':
        return '重试';
      default:
        return '检查更新';
    }
  };
  const hint = ready
    ? updates.latestVersion
      ? t('update.version_ready', { latest: updates.latestVersion })
      : t('alert.update_ready')
    : updates.status === 'up-to-date'
      ? t('about.up_to_date')
      : updates.status === 'error'
        ? t('update.failed')
        : null;

  return (
    <div className="mx-auto flex w-full max-w-[700px] flex-col gap-9">
      <div className="settings-poster pressay-ridge">
        <PressayWordmark height={33} />
        <p>{t('home.title')}</p>
      </div>
      <SettingSection>
        <SettingRow
          title="版本"
          description={
            <span className="tabular-nums">
              {updates.currentVersion ? `v${updates.currentVersion}` : '—'}
              {hint && <span className={ready ? 'text-accent' : undefined}> · {hint}</span>}
            </span>
          }
        >
          <PillButton
            label={label()}
            disabled={busy}
            tone={ready ? 'update' : 'default'}
            onClick={() => {
              if (ready) void bridge().updates.install();
              else setUpdateDialogOpen(true);
            }}
          />
        </SettingRow>
        <LinkRow title="版本说明" onOpen={open('/updates')} />
        <LinkRow title={t('legal.privacy')} onOpen={open('/privacy')} />
        <LinkRow title={t('legal.terms')} onOpen={open('/terms')} />
      </SettingSection>

      <UpdateDialog
        open={updateDialogOpen}
        state={updates}
        onClose={() => setUpdateDialogOpen(false)}
      />
    </div>
  );
}
