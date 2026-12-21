import { useCallback, useEffect, useState, type ReactNode } from 'react';

import { Alert, Card } from '@heroui/react';

import type { DesktopInputMode } from '../../shared/ipc-contract.js';
import type { ShortcutBinding } from '../../shared/shortcuts.js';
import { bridge } from '../shared/bridge.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { MicIcon } from '../shared/icons.js';
import { ShortcutInstruction } from './layout.js';

// Use one slot so a delayed hold dismissal cannot erase a newer wrong-mode hint.
export function usePracticeHint(
  practiceId: string,
  expectedMode: DesktopInputMode,
  binding: ShortcutBinding,
  selecting = false,
) {
  const { t } = useDesktopLocalization();
  const [reason, setReason] = useState<'hold' | DesktopInputMode | null>(null);
  const clearHint = useCallback(() => setReason(null), []);
  useEffect(() => {
    const { onboarding } = bridge();
    const offHold = onboarding.onPracticeHint((visible) => {
      if (visible) setReason('hold');
      else setReason((current) => (current === 'hold' ? null : current));
    });
    const offWrongMode = onboarding.onPracticeWrongMode((id, mode) => {
      if (id === practiceId && mode !== expectedMode) setReason(mode);
    });
    return () => {
      offHold();
      offWrongMode();
    };
  }, [practiceId, expectedMode]);

  let hint: ReactNode = null;
  if (reason === 'hold') hint = t('onboarding.tap_hint');
  else if (reason) {
    const actual = t(`mode.${reason}`);
    hint = selecting ? (
      t('onboarding.wrong_mode_select', { actual })
    ) : (
      <ShortcutInstruction
        message={t('onboarding.wrong_mode', { actual, expected: t(`mode.${expectedMode}`) })}
        binding={binding}
      />
    );
  }
  return { hint, clearHint };
}

/**
 * The action sentences remain static compared to the preset examples; the audio feedback is handled solely by a floating capsule at the bottom of the screen, with no additional indicators placed within the guidance.
 * The microphone icon is placed at the beginning of the first line of the operation sentence, with the text of the new line arranged below it; it only appears when the "press open" action is performed.
 * The spoken example is offset by a vertical rule, leaving space for inline shortcut instructions.
 */
export function PracticeGuide({
  message,
  speaking = true,
  children,
  hint,
}: {
  message: ReactNode;
  hint?: ReactNode;
  /** Whether the action sentence teaches the user to speak: the word hint before selection is not selected, release the microphone. */
  speaking?: boolean;
  children?: ReactNode;
}): ReactNode {
  return (
    <>
      <Card
        data-testid="onboarding-practice-guide"
        className="mt-8 gap-0 overflow-hidden p-0"
        render={(props) => <section {...props} />}
      >
        <p role="status" className="text-base leading-7 text-muted">
          <span>
            {speaking ? (
              <span
                data-testid="practice-guide-mic"
                aria-hidden
                className="mr-2 inline-flex align-[-4px] text-muted"
              >
                <MicIcon size={18} />
              </span>
            ) : null}
            {message}
          </span>
        </p>
        {children ? (
          <div className="mt-6">
            <blockquote
              data-selectable
              className="border-l-2 border-border pl-5 text-xl font-medium leading-[1.75] text-foreground"
            >
              {children}
            </blockquote>
          </div>
        ) : null}
      </Card>
      {hint ? (
        <div className="h-0">
          <Alert
            role="status"
            status="default"
            className="mt-3"
            data-testid="onboarding-practice-hint"
          >
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Title>{hint}</Alert.Title>
            </Alert.Content>
          </Alert>
        </div>
      ) : null}
    </>
  );
}
