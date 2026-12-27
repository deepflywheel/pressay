import { useEffect, useRef, useState, type ReactNode } from 'react';

import { Button, Card, Spinner } from '@heroui/react';
import { KeyboardIcon } from './icons.js';
import { type ShortcutBinding } from '../../shared/shortcuts.js';

import type { ShortcutField, ShortcutValidation } from '../../shared/ipc-contract.js';
import type { MessageKey } from '../../shared/i18n.js';
import { ShortcutKeys } from './shortcut-keys.js';
import { bridge } from './bridge.js';
import { Modal, ModalBody, ModalFooter } from './modal.js';
import { useDesktopLocalization } from './i18n.js';

const titleKeys = {
  voiceShortcut: 'shortcut.title_dictation',
  translationShortcut: 'shortcut.title_translation',
  commandShortcut: 'shortcut.title_command',
} as const;
const modeKeys = {
  voiceShortcut: 'modes.dictation',
  translationShortcut: 'modes.translation',
  commandShortcut: 'modes.command',
} as const;
const errorKeys = {
  invalid: 'shortcut.error_invalid',
  unsupported: 'shortcut.error_unsupported',
  anchor: 'shortcut.error_anchor',
  modifier: 'shortcut.error_modifier',
  reserved: 'shortcut.error_reserved',
  occupied: 'shortcut.error_occupied',
  conflict: 'shortcut.error_conflict',
} as const;

type Phase = 'waiting' | 'pressing' | 'checking' | 'ready' | 'invalid' | 'saving';

/** Helper reports both actual key presses and DOM navigation keys; naked navigation should not become an invalid candidate. */
function navigationKeys(keys: readonly string[]): boolean {
  if (keys.length === 1 && keys[0] === 'Space' && document.activeElement?.closest('button'))
    return true;
  return (
    (keys.length === 1 && ['Tab', 'Return', 'KeypadEnter', 'Escape'].includes(keys[0]!)) ||
    (keys.includes('Tab') &&
      keys.every((key) => ['Tab', 'Shift', 'LeftShift', 'RightShift'].includes(key)))
  );
}

/** The loose key only generates candidates; it does not persist before confirmation. The entire pop-up window lifecycle maintains capture to avoid triggering voice input upon entry. */
export function ShortcutRecorder({
  open,
  field = 'voiceShortcut',
  onClose,
  onCapture,
}: {
  open: boolean;
  field?: ShortcutField;
  onClose: () => void;
  /** Called only after the user clicks save. */
  onCapture: (binding: ShortcutBinding) => void | Promise<void>;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const [pressed, setPressed] = useState<string[]>([]);
  const [candidate, setCandidate] = useState<ShortcutBinding | null>(null);
  const [phase, setPhase] = useState<Phase>('waiting');
  const [error, setError] = useState<{ key: MessageKey; conflictField?: ShortcutField } | null>(
    null,
  );
  const generation = useRef(0);
  const saving = useRef(false);
  const callbacks = useRef({ onCapture, onClose });
  callbacks.current = { onCapture, onClose };

  const showValidation = (result: ShortcutValidation): void => {
    if (result.valid) {
      setPhase('ready');
      setError(null);
    } else {
      setPhase('invalid');
      setError({
        key:
          result.reason === 'anchor' && bridge().app.getPlatform() === 'win32'
            ? 'shortcut.error_anchor_windows'
            : errorKeys[result.reason],
        ...(result.conflictField ? { conflictField: result.conflictField } : {}),
      });
    }
  };

  useEffect(() => {
    if (!open) return;
    const api = bridge();
    let active = true;
    const invalidate = () => {
      generation.current++;
    };
    let lastCandidate: ShortcutBinding | null = null;
    let interrupted = false;
    const check = (binding: ShortcutBinding): void => {
      const ticket = ++generation.current;
      setPressed([]);
      setCandidate(binding);
      setError(null);
      setPhase('checking');
      void api.keyboard
        .validateBinding(field, binding)
        .then((result) => {
          if (active && ticket === generation.current) showValidation(result);
        })
        .catch(() => {
          if (active && ticket === generation.current) {
            setPhase('invalid');
            setError({ key: 'shortcut.error_check' });
          }
        });
    };
    const unsubscribers = [
      api.keyboard.onKeysChanged((keys) => {
        if (saving.current || navigationKeys(keys)) return;
        setPressed(keys);
        if (keys.length > 0) {
          interrupted = true;
          generation.current++;
          setCandidate(null);
          setError(null);
          setPhase('pressing');
        }
      }),
      api.keyboard.onCaptured((binding) => {
        if (saving.current || binding.includes('Escape')) return;
        if (navigationKeys(binding)) {
          if (interrupted) {
            if (lastCandidate) check(lastCandidate);
            else {
              setPressed([]);
              setPhase('waiting');
            }
          }
        } else {
          lastCandidate = binding;
          check(binding);
        }
        interrupted = false;
      }),
    ];
    void api.keyboard.startCapture().catch(() => {
      if (!active) return;
      generation.current++;
      setCandidate(null);
      setPhase('invalid');
      setError({ key: 'shortcut.error_capture' });
    });
    return () => {
      active = false;
      invalidate();
      for (const unsubscribe of unsubscribers) unsubscribe();
      void api.keyboard.stopCapture().catch(() => undefined);
      setPressed([]);
      setCandidate(null);
      setPhase('waiting');
      setError(null);
    };
  }, [open, field]);

  const save = async (): Promise<void> => {
    if (!candidate || phase !== 'ready' || saving.current) return;
    saving.current = true;
    const ticket = ++generation.current;
    setPhase('saving');
    try {
      const validation = await bridge().keyboard.validateBinding(field, candidate);
      if (ticket !== generation.current) return;
      if (!validation.valid) {
        showValidation(validation);
        return;
      }
      await callbacks.current.onCapture(candidate);
      if (ticket === generation.current) callbacks.current.onClose();
    } catch {
      if (ticket === generation.current) {
        setPhase('ready');
        setError({ key: 'shortcut.error_save' });
      }
    } finally {
      saving.current = false;
    }
  };
  const display = pressed.length > 0 ? pressed : candidate;
  const busy = phase === 'saving';

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="sm"
      isDismissable={!busy}
      title={t(titleKeys[field])}
      icon={{ glyph: <KeyboardIcon size={20} />, status: 'neutral' }}
      testId="shortcut-recorder"
    >
      <ModalBody>
        <Card
          variant="secondary"
          className="min-h-20 flex-row items-center justify-center gap-2 rounded-xl border border-dashed border-separator bg-background p-4 shadow-none"
          aria-label={t('shortcut.input')}
          aria-describedby={error ? 'shortcut-status' : undefined}
          aria-invalid={Boolean(error)}
          aria-busy={phase === 'checking'}
        >
          {phase === 'checking' ? <Spinner size="sm" aria-label={t('shortcut.checking')} /> : null}
          {display ? (
            <ShortcutKeys
              binding={display as ShortcutBinding}
              active={phase === 'pressing'}
              size="md"
            />
          ) : (
            <span className="text-sm text-muted">{t('shortcut.waiting')}</span>
          )}
        </Card>
        <p
          id="shortcut-status"
          role="status"
          aria-live="polite"
          className={error ? 'mt-2 text-sm text-danger' : 'sr-only'}
        >
          {error
            ? t(error.key, { mode: error.conflictField ? t(modeKeys[error.conflictField]) : '' })
            : null}
        </p>
      </ModalBody>
      <ModalFooter>
        <Button className="min-w-0 flex-1" variant="tertiary" isDisabled={busy} onPress={onClose}>
          {t('auth.cancel')}
        </Button>
        <Button
          className="min-w-0 flex-1"
          variant="primary"
          isDisabled={phase !== 'ready'}
          isPending={busy}
          onPress={() => void save()}
        >
          {t('shortcut.save')}
        </Button>
      </ModalFooter>
    </Modal>
  );
}
