import type { ReactNode } from 'react';
import { Button, Link } from '@heroui/react';
import { localizedWebUrl } from '../../shared/i18n.js';
import { defaultSettingsView } from '../shared/settings-view.js';
import { bridge, useBridgeState } from '../shared/bridge.js';
import { ShortcutKeys } from '../shared/shortcut-keys.js';
import { ExternalLinkIcon, MicIcon, GlobeIcon, SparkleIcon } from '../shared/icons.js';
import { Modal, ModalBody, ModalFooter } from '../shared/modal.js';
import { useDesktopLocalization } from '../shared/i18n.js';

/** Completed the process of allowing users to directly recognize new key positions; no re-authentication, login, or questionnaire required. */
export function ProductUpdateDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const settings = useBridgeState(
    (api) => api.settings.get(),
    (api, listener) => api.settings.onChanged(listener),
    defaultSettingsView(bridge().app.getPlatform()),
  );
  const modes = [
    ['dictation', 'voiceShortcut', MicIcon],
    ['translation', 'translationShortcut', GlobeIcon],
    ['command', 'commandShortcut', SparkleIcon],
  ] as const;
  return (
    <Modal
      open={open}
      title={t('updates.three_modes_title')}
      description={t('updates.three_modes_body')}
      size="lg"
      onClose={onClose}
    >
      <ModalBody>
        <ul className="divide-y divide-separator">
          {modes.map(([mode, shortcut, Icon]) => (
            <li key={mode} className="flex items-center gap-3 py-3.5">
              <Icon size={19} className="shrink-0" />
              <div className="min-w-0 flex-1">
                <span className="text-sm font-semibold">{t(`modes.${mode}`)}</span>
                <p className="mt-1 text-sm text-muted">{t(`modes.${mode}_description`)}</p>
              </div>
              <div className="max-w-[40%]">
                {settings.device[shortcut] ? (
                  <ShortcutKeys binding={settings.device[shortcut]!} />
                ) : (
                  <span className="text-sm text-muted">{t('modes.disabled')}</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      </ModalBody>
      <ModalFooter className="justify-between">
        <Link
          className="inline-flex items-center gap-1 text-sm"
          onPress={() => window.open(localizedWebUrl(locale, '/updates'))}
        >
          {t('updates.all')}
          <ExternalLinkIcon size={14} className="shrink-0" />
        </Link>
        <Button autoFocus onPress={onClose}>
          {t('updates.done')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
