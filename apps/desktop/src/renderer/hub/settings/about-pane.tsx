import { useState, type ReactNode } from 'react';

import type { UpdateState } from '../../../shared/desktop-status.js';

import { localizedWebUrl } from '../../../shared/i18n.js';
import { useBridgeState } from '../../shared/bridge.js';
import { useDesktopLocalization } from '../../shared/i18n.js';
import { SettingRow, SettingSection } from './setting-row.js';

import { LinkRow, PillButton } from './controls.js';
import { PressayWordmark } from '../../shared/brand.js';
import { UpdateDialog } from '../../shared/update-dialog.js';

const IDLE_UPDATE_STATE: UpdateState = {
  status: 'idle',
  currentVersion: '',
  latestVersion: null,
  percent: 0,
  message: null,
};

/** Open release notes and legal documents on the website so they stay up to date. */
export function AboutPane(): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const updates = useBridgeState<UpdateState>(
    (api) => api.updates.get(),
    (api, listener) => api.updates.onChanged(listener),
    IDLE_UPDATE_STATE,
  );
  const [updateDialogOpen, setUpdateDialogOpen] = useState(false);
  const open = (path: string) => () => window.open(localizedWebUrl(locale, path));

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
            </span>
          }
        >
          <PillButton
            label="检查更新"
            onClick={() => {
              setUpdateDialogOpen(true);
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
