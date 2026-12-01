import { useState, type ReactNode } from 'react';

import { Button, FieldError, Input, Spinner, TextField } from '@heroui/react';

import { DICTIONARY_MANUAL_TERM_MAX_LENGTH, type DictionaryEntry } from '@pressay/contracts';

import { bridge } from '../../../shared/bridge.js';
import { useDesktopLocalization } from '../../../shared/i18n.js';
import { Modal, ModalBody, ModalFooter } from '../../../shared/modal.js';
import { DictionaryIcon } from '../../../shared/icons.js';

import { REJECTION_MESSAGE } from './dictionary-feedback.js';

/**
 * Edit word form.
 *
 * The subtitle highlights the origin of this word: source, misheard form, most recent use—users should know where it came from before changing its form.
 * Continue using the same spell checking and plagiarism detection methods used in the main process. If rejected, inform via a pop-up window of the reason. The list will not change, and the system will shut down silently.
 * "Equal to ' clicked but no response.' The word form change is a rule that is executed by the main process; it is not copied here."
 */
export function DictionaryEditDialog({
  entry,
  description,
  onClose,
  onSaved,
}: {
  entry: DictionaryEntry;
  description: ReactNode;
  onClose: () => void;
  onSaved: (entries: DictionaryEntry[]) => void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const [draft, setDraft] = useState(entry.word);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const word = draft.trim();

  const save = async (): Promise<void> => {
    if (!word || saving) return;
    if (word === entry.word) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      const result = await bridge().dictionary.update(entry.id, { word });
      if (result.status === 'written' || result.status === 'unchanged') {
        onSaved(result.entries);
        onClose();
      } else if (result.status === 'invalid') {
        setError(
          t(REJECTION_MESSAGE[result.reason ?? 'empty'], {
            count: DICTIONARY_MANUAL_TERM_MAX_LENGTH,
          }),
        );
      } else {
        setError(t(result.status === 'exists' ? 'dictionary.exists' : 'dictionary.duplicate'));
      }
    } catch {
      setError(t('dictionary.write_failed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      icon={{ glyph: <DictionaryIcon size={20} />, status: 'accent' }}
      title={t('dictionary.edit_title')}
      description={description}
      onClose={onClose}
    >
      <form
        className="contents"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <ModalBody className="mt-3">
          <TextField
            variant="secondary"
            aria-label={t('dictionary.word_label')}
            value={draft}
            isDisabled={saving}
            isInvalid={error !== null}
            onChange={(next) => {
              setDraft(next);
              setError(null);
            }}
            fullWidth
          >
            <Input
              autoFocus
              onKeyDown={(event) => {
                if (event.key === 'Enter' && event.nativeEvent.isComposing) event.preventDefault();
              }}
            />
            {error ? (
              <div role="alert">
                <FieldError className="mt-1">{error}</FieldError>
              </div>
            ) : null}
          </TextField>
        </ModalBody>
        <ModalFooter render={(props) => <footer {...props} />}>
          <Button variant="tertiary" isDisabled={saving} onPress={onClose}>
            取消
          </Button>
          {/* The submit button comes with a pending circle. */}
          <Button type="submit" isPending={saving} isDisabled={!word}>
            {({ isPending }) => (
              <>
                {isPending ? <Spinner color="current" size="sm" /> : null}
                {t('dictionary.save')}
              </>
            )}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
