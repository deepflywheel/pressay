import type { AutoShift } from './model';

/** Shift Three States: `off`, `shifted`, `locked`. */
export type ShiftState = AutoShift;

/** Lift up less than this value twice in `locked`. */
export const SHIFT_LOCK_INTERVAL_MS = 350;

export interface ShiftMachine {
  readonly state: ShiftState;
  /** Last time Shift was activated; used only for consecutive activation determination. */
  readonly lastTapAt: number;
}

export function shiftFrom(state: ShiftState): ShiftMachine {
  return { state, lastTapAt: Number.NEGATIVE_INFINITY };
}

/**
 * Press Shift, then enter `locked` within 350ms after exiting `shifted`; press `locked` and then directly return to `off`.
 * Skip `shifted`; the rest switch between `off` and `shifted`.
 */
export function tapShift(machine: ShiftMachine, now: number): ShiftMachine {
  if (machine.state === 'locked') return { state: 'off', lastTapAt: now };
  if (machine.state === 'shifted' && now - machine.lastTapAt < SHIFT_LOCK_INTERVAL_MS) {
    return { state: 'locked', lastTapAt: now };
  }
  return { state: machine.state === 'shifted' ? 'off' : 'shifted', lastTapAt: now };
}

/** After inputting a character: `shifted` automatically returns to `off`, `locked` remains unchanged. */
export function afterCharacter(machine: ShiftMachine): ShiftMachine {
  return machine.state === 'shifted' ? { ...machine, state: 'off' } : machine;
}

/**
 * Type what is displayed on the keycap: All keyboards use the Shift state to convert case.
 * The capitalized pinyin letters are not coding keys. The character routing system uses them directly as English characters for display on the screen (composer.ts).
 * Case is based on the keyboard input language: In Turkish and Azerbaijani, the letters i and ı are written as İ and I.
 * Does not depend on `toLocaleUpperCase`——Hermes supports inconsistent locale parameters on both ends.
 */
export function caseFor(value: string, state: ShiftState, locale = ''): string {
  if (state === 'off') return value;
  const dotted = /^(tr|az)(-|$)/u.test(locale)
    ? value.replace(/i/gu, 'İ').replace(/ı/gu, 'I')
    : value;
  return dotted.toUpperCase();
}

/** Input language locale in keyboard id (`ime:<locale>:<layout>`). */
export function keyboardLocale(id: string): string {
  return id.split(':')[1] ?? '';
}
