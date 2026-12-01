import type { KeyboardEntry } from './model';

/**
 * Pure Gesture and List Rules on the Keyboard Surface: No reliance on React or native code, unit tests can be directly driven.
 */

/** Only when the lateral displacement exceeds this threshold can it be considered as sliding; otherwise, it is treated as a point press. */
export const SWIPE_BEGIN_DISTANCE = 10;
/** Horizontal intent must significantly override vertical intent: otherwise, it should be given priority over single-tap and long-tap actions (keys sliding priority). */
export const SWIPE_AXIS_RATIO = 2;
/** When the displacement or speed exceeds any threshold upon releasing the hand, the keyboard switches (units: pt and pt/ms, i.e., 60pt, 500pt/s). */
export const SWIPE_COMMIT_DISTANCE = 60;
export const SWIPE_COMMIT_VELOCITY = 0.5;
/** The speed is only based on the displacement in the recent period, to avoid averaging out sliding that starts slow and then speeds up. */
const VELOCITY_WINDOW_MS = 80;

interface Sample {
  readonly x: number;
  readonly t: number;
}

/**
 * A touch-based swipe determination. Upon recognition, the next touch will not trigger a key event when lifted.
 * Discard the key routing according to `swiping`.
 */
export class SwipeTracker {
  private readonly startX: number;
  private readonly startY: number;
  private readonly samples: Sample[];
  private began = false;

  constructor(x: number, y: number, t: number) {
    this.startX = x;
    this.startY = y;
    this.samples = [{ x, t }];
  }

  get swiping(): boolean {
    return this.began;
  }

  move(x: number, y: number, t: number): void {
    this.samples.push({ x, t });
    while (this.samples.length > 2 && t - this.samples[0].t > VELOCITY_WINDOW_MS)
      this.samples.shift();
    if (this.began) return;
    const dx = Math.abs(x - this.startX);
    const dy = Math.abs(y - this.startY);
    if (dx >= SWIPE_BEGIN_DISTANCE && dx > dy * SWIPE_AXIS_RATIO) this.began = true;
  }

  /** Lift: Return to the previous switching direction (`1` to the next, `-1` to the previous), if not successful, return 0. Slide left = next. */
  end(x: number, t: number): -1 | 0 | 1 {
    if (!this.began) return 0;
    const dx = x - this.startX;
    const oldest = this.samples[0];
    const elapsed = Math.max(1, t - oldest.t);
    const velocity = (x - oldest.x) / elapsed;
    if (Math.abs(dx) < SWIPE_COMMIT_DISTANCE && Math.abs(velocity) < SWIPE_COMMIT_VELOCITY)
      return 0;
    return dx < 0 ? 1 : -1;
  }
}

/**
 * Whether the toggle bar appears: Hidden when there is only one typing surface, with the wordmark occupying the top bar exclusively; must appear when there are no typing surfaces.
 * The addition of the entrance on that strip was the only clue that users found in the keyboard to indicate the presence of a typing keyboard.
 */
export function wantsSwitcher(keyboards: readonly KeyboardEntry[]): boolean {
  if (keyboards.length === 0) return false;
  return keyboards.length > 1 || !keyboards.some((entry) => entry.kind === 'ime');
}

/** When there are no typing surfaces in the list, the switch bar is added to the right side of the speech segmentation. */
export function wantsAddEntry(keyboards: readonly KeyboardEntry[]): boolean {
  return keyboards.length > 0 && !keyboards.some((entry) => entry.kind === 'ime');
}

/** Adjacent keyboard; non-circular, returns null at the end. */
export function adjacentKeyboard(
  keyboards: readonly KeyboardEntry[],
  selectedId: string,
  offset: -1 | 1,
): KeyboardEntry | null {
  const index = keyboards.findIndex((entry) => entry.id === selectedId);
  if (index < 0) return null;
  return keyboards[index + offset] ?? null;
}
