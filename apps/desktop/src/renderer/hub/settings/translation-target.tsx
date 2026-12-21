import { useState, type ReactNode } from 'react';
import {
  TranslationTargetManager,
  useTranslationTargetEditor,
} from '../../shared/translation-target-manager.js';
import { TranslationLanguageSummary } from './translation-language-summary.js';
import { useDesktopLocalization } from '../../shared/i18n.js';

/** Set Page Common Translation Target Entrance. */
export function TranslationTarget({
  languages = [],
  renderTrigger,
}: {
  languages?: readonly string[];
  renderTrigger: (props: { label: string; summary: ReactNode; onPress: () => void }) => ReactNode;
}) {
  const { t } = useDesktopLocalization();
  const [open, setOpen] = useState(false);
  return (
    <>
      {renderTrigger({
        label: t('modes.target'),
        summary: (
          <TranslationLanguageSummary languages={languages} emptyLabel={t('modes.choose_target')} />
        ),
        onPress: () => setOpen(true),
      })}
      {open ? <TargetDialog languages={languages} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function TargetDialog({
  languages,
  onClose,
}: {
  languages: readonly string[];
  onClose: () => void;
}) {
  const editor = useTranslationTargetEditor(languages);
  return <TranslationTargetManager editor={editor} onClose={onClose} />;
}
