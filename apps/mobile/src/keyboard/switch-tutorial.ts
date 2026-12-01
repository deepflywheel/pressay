import type { KeyboardModel } from './model';

/**
 * Pure rule for switching teaching: Neither React nor native, unit testing can be directly driven.
 */

/** Two pages, with the order of flipping pages as follows: first teach swiping left and right to switch the keyboard, then teach pressing the voice button to speak, and then pressing it to stop. */
export const SWITCH_TUTORIAL_PAGES = ['swipe', 'voice'] as const;
export type SwitchTutorialPage = (typeof SWITCH_TUTORIAL_PAGES)[number];

/**
 * Should teaching be illustrated now? "This device has not seen it" and five conditions are determined by native algorithms and then distributed with the model.
 * Recheck the four visible aspects once more—before the native next model arrives, the run, secure input, or guided teaching cannot be covered with a card anymore.
 */
export function wantsSwitchTutorial(
  model: Pick<KeyboardModel, 'switchTutorial' | 'secureInput' | 'coach' | 'keyboards' | 'voice'>,
): boolean {
  return (
    model.switchTutorial &&
    !model.secureInput &&
    !model.voice.runActive &&
    model.coach === null &&
    model.keyboards.length >= 2
  );
}

/** Page flipping without looping: stops at the current page (`1` next page, `-1` previous page, same convention as horizontal scrolling: left scroll = next page). */
export function turnTutorialPage(index: number, direction: -1 | 1): number {
  return Math.min(SWITCH_TUTORIAL_PAGES.length - 1, Math.max(0, index + direction));
}

/** The button at the end of the page indicates "done": it only retracts the teaching and marks it as read. Turning to the end of the page itself does not count. */
export function isLastTutorialPage(index: number): boolean {
  return index >= SWITCH_TUTORIAL_PAGES.length - 1;
}
