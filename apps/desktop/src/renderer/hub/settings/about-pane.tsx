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

/**
 * About Partition: Read-only information page, no switches or preferences are included.
 *
 * Here, diagnostic switches were mixed with "rerun boot": the former are privacy settings, and the latter are help.
 * One is hidden within the "about" section, the other cannot be found. Now, only the version and two legal texts remain.
 *
 * Legal documents should always be viewed in a browser: they may change with compliance requirements, and having a copy embedded is equivalent to making a commitment.
 * Every time the terms are updated, a new version is released, but the users still see the old version.
 */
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
