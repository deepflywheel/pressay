import type { ReactNode } from 'react';

import { localizedWebUrl } from '../../../shared/i18n.js';
import { ShortcutKeys } from '../../shared/shortcut-keys.js';
import { defaultSettingsView } from '../../shared/settings-view.js';
import { bridge, useBridgeState } from '../../shared/bridge.js';
import { SettingRow, SettingSection } from './setting-row.js';
import { useDesktopLocalization } from '../../shared/i18n.js';

import { LinkRow, PillButton } from './controls.js';

/**
 * Help section.
 *
 * Use the guide to move from "About" here: People who really need it—those who just installed it and don't understand the voice shortcut keys—
 * What you're looking for is "Help", and you wouldn't think to look in the "About" section. There's also an option in the menu bar, but only those who know about it will go there.
 * Version description also serves as the "Product Update" entry point, no additional duplicate links will be provided elsewhere.
 */
export function HelpPane(): ReactNode {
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
        <SettingRow title="使用引导">
          <PillButton label="开始" onClick={() => void bridge().windows.openOnboarding()} />
        </SettingRow>
        <LinkRow title="帮助中心" onOpen={open('/help')} />
        <LinkRow title="版本说明" onOpen={open('/updates')} />
        {/* Link identical to the help center: Open the website of the current interface language in the browser. */}
        <LinkRow title={t('help.contact_us')} onOpen={open('/contact')} />
      </SettingSection>
    </div>
  );
}
