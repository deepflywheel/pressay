import { useState, type ReactNode } from 'react';

import { Button, FieldError, Input, Spinner, TextField } from '@heroui/react';

import { DICTIONARY_MANUAL_TERM_MAX_LENGTH, type DictionaryEntry } from '@pressay/contracts';

import { bridge } from '../../../shared/bridge.js';
import { useDesktopLocalization } from '../../../shared/i18n.js';
import { Modal, ModalBody, ModalFooter } from '../../../shared/modal.js';

import { REJECTION_MESSAGE } from './dictionary-feedback.js';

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
    if (!word || saving || word === entry.word) return;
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
      isDismissable={!saving}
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
            ) : (
              <p className="mt-2 text-[13px] leading-relaxed text-muted">
                {t('dictionary.edit_hint')}
              </p>
            )}
          </TextField>
        </ModalBody>
        <ModalFooter render={(props) => <footer {...props} />}>
          <Button variant="tertiary" isDisabled={saving} onPress={onClose}>
            取消
          </Button>
          {/* The submit button comes with a pending circle. */}
          <Button type="submit" isPending={saving} isDisabled={!word || word === entry.word}>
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
