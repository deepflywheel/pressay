import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Button, FieldError, Input, Spinner, TextField } from '@heroui/react';

import { DICTIONARY_MANUAL_TERM_MAX_LENGTH, type DictionaryEntry } from '@pressay/contracts';

import { bridge } from '../../../shared/bridge.js';
import { useDesktopLocalization } from '../../../shared/i18n.js';
import { Modal, ModalBody, ModalFooter } from '../../../shared/modal.js';
import { REJECTION_MESSAGE } from './dictionary-feedback.js';

export function DictionaryAddDialog({
  onClose,
  onAdded,
  initialValue = '',
}: {
  onClose: () => void;
  initialValue?: string;
  onAdded: (entries: DictionaryEntry[]) => void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const [draft, setDraft] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const active = useRef(true);
  const writing = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const close = (): void => {
    if (!writing.current) onClose();
  };
  const add = async (): Promise<void> => {
    if (writing.current || !draft.trim()) return;
    writing.current = true;
    setSaving(true);
    setError(null);
    try {
      const result = await bridge().dictionary.add(draft.trim());
      if (!active.current) return;
      if (result.status === 'written') {
        onAdded(result.entries);
        onClose();
      } else if (result.status === 'invalid')
        setError(
          t(REJECTION_MESSAGE[result.reason ?? 'empty'], {
            count: DICTIONARY_MANUAL_TERM_MAX_LENGTH,
          }),
        );
      else if (result.status === 'exists' || result.status === 'duplicate')
        setError(t(result.status === 'exists' ? 'dictionary.exists' : 'dictionary.duplicate'));
      else setError(t('dictionary.write_failed'));
    } catch {
      if (active.current) setError(t('dictionary.write_failed'));
    } finally {
      writing.current = false;
      if (active.current) setSaving(false);
    }
  };
  return (
    <Modal open isDismissable={!saving} title={t('dictionary.add_title')} onClose={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
        className="contents"
      >
        <ModalBody className="mt-3">
          <TextField
            variant="secondary"
            aria-label={t('dictionary.add_placeholder')}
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
              placeholder={t('dictionary.add_placeholder')}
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
                {t('dictionary.add_hint')}
              </p>
            )}
          </TextField>
        </ModalBody>
        <ModalFooter render={(props) => <footer {...props} />}>
          <Button variant="tertiary" isDisabled={saving} onPress={close}>
            取消
          </Button>
          {/* The submit button comes with a pending circle. */}
          <Button type="submit" isPending={saving} isDisabled={!draft.trim()}>
            {({ isPending }) => (
              <>
                {isPending ? <Spinner color="current" size="sm" /> : null}
                {t(isPending ? 'dictionary.add_writing' : 'dictionary.add_words')}
              </>
            )}
          </Button>
        </ModalFooter>
      </form>
    </Modal>
  );
}
