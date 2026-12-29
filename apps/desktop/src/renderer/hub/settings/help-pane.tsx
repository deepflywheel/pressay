import { ContactDialog } from '../contact-dialog.js';
import { useState, type ReactNode } from 'react';

import { localizedWebUrl } from '../../../shared/i18n.js';
import { ChevronRightIcon } from '../../shared/icons.js';
import { ShortcutKeys } from '../../shared/shortcut-keys.js';
import { defaultSettingsView } from '../../shared/settings-view.js';
import { bridge, useBridgeState } from '../../shared/bridge.js';
import { SettingRow, SettingSection } from './setting-row.js';
import { useDesktopLocalization } from '../../shared/i18n.js';

import { LinkRow, PillButton } from './controls.js';

/** Keep the setup guide accessible alongside support resources. */
export function HelpPane(): ReactNode {
  const [contact, setContact] = useState(false);
  const { locale, t } = useDesktopLocalization();
  const { device } = useBridgeState(
    (api) => api.settings.get(),
    (api, listener) => api.settings.onChanged(listener),
    defaultSettingsView(bridge().app.getPlatform()),
  );
  const [before, after] = t('home.tagline', { shortcut: '{shortcut}' }).split('{shortcut}');
  const open = (path: string) => () => window.open(localizedWebUrl(locale, path));

  return (
    <div className="mx-auto flex w-full max-w-[700px] flex-col gap-9">
      <div className="settings-poster pressay-shore">
        <p>
          {before}
          <ShortcutKeys size="md" binding={device.voiceShortcut} />
          {after}
        </p>
      </div>
      <SettingSection>
        <SettingRow title={t('help.setup_guide')}>
          <PillButton label="开始" onClick={() => void bridge().windows.openOnboarding()} />
        </SettingRow>
        <LinkRow title="帮助中心" onOpen={open('/help')} />
        <LinkRow
          title={t('help.contact_us')}
          icon={ChevronRightIcon}
          onOpen={() => setContact(true)}
        />
      </SettingSection>
      <ContactDialog open={contact} onClose={() => setContact(false)} />
    </div>
  );
}
