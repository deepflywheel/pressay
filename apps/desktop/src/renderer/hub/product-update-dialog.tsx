import type { ReactNode } from 'react';
import { Button, Link } from '@heroui/react';
import { localizedWebUrl } from '../../shared/i18n.js';
import { defaultSettingsView } from '../shared/settings-view.js';
import { bridge, useBridgeState } from '../shared/bridge.js';
import { ShortcutKeys } from '../shared/shortcut-keys.js';
import { ExternalLinkIcon } from '../shared/icons.js';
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
    ['dictation', 'voiceShortcut'],
    ['translation', 'translationShortcut'],
    ['command', 'commandShortcut'],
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
        <ul className="space-y-5">
          {modes.map(([mode, shortcut]) => (
            <li key={mode} className="space-y-2">
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-semibold">{t(`modes.${mode}`)}</span>
                {settings.device[shortcut] ? (
                  <ShortcutKeys binding={settings.device[shortcut]!} />
                ) : (
                  <span className="text-sm text-muted">{t('modes.disabled')}</span>
                )}
              </div>
              <p className="text-sm text-muted">{t(`modes.${mode}_description`)}</p>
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
