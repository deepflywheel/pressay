import type { ReactNode } from 'react';

import type { MessageKey } from '../../shared/i18n.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { CheckIcon } from '../shared/icons.js';

import type { PracticeExampleId } from './practice-examples.js';

/**
 * Each example includes several points: In the first five examples, there is one sentence describing the actual situation encountered during implementation, followed by “tick”; in the last example, there is only one sentence using large characters.
 * "You can try any command you want" — The ending should leave the impression that "the capabilities are far more than just these," rather than rephrasing how the draft was generated.
 */
const VALUE_LINES: Record<PracticeExampleId, readonly (1 | 2 | 3)[]> = {
  fillers: [1],
  correction: [1],
  structure: [1],
  translate: [1],
  create: [1],
  rewrite: [1],
};

/**
 * Value sentence: After the real receipt arrives in this example, it clearly states what Pressay has just done for the user.
 *
 * The container always occupies space, and the exercise window does not move up when it appears or disappears; the checkmark and text use the foreground color, and the actions performed by the machine are not highlighted in blue.
 */
export function PracticeValue({
  exampleId,
  shown,
  destination = 'field',
}: {
  exampleId: PracticeExampleId;
  shown: boolean;
  destination?: 'field' | 'notice';
}): ReactNode {
  const { t } = useDesktopLocalization();
  const lines = destination === 'notice' ? ([1, 2] as const) : VALUE_LINES[exampleId];
  const headline = exampleId === 'create' && destination === 'field';
  return (
    <ul
      data-testid="onboarding-practice-value"
      aria-live="polite"
      className="onboarding-practice-value"
    >
      {shown
        ? lines.map((line) => (
            <li
              key={line}
              className={
                headline
                  ? 'text-2xl font-semibold tracking-tight text-foreground'
                  : 'flex items-start gap-2.5 text-base font-semibold leading-7 text-foreground'
              }
            >
              {headline ? null : <CheckIcon size={18} className="mt-[5px] shrink-0" />}
              <span>
                {t(
                  (destination === 'notice'
                    ? `onboarding.result_notice_${line}`
                    : `onboarding.${exampleId}_value_${line}`) as MessageKey,
                )}
              </span>
            </li>
          ))
        : null}
    </ul>
  );
}
