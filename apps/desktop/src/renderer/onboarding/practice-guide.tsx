import type { ReactNode } from 'react';

import { Alert, Card } from '@heroui/react';

import { MicIcon } from '../shared/icons.js';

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
  hint?: string;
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
      ) : null}
    </>
  );
}
