import { SwipeTracker } from './gestures';
import { keyAt, type PlacedKey } from './layouts';

/** Long press for 350ms to enter repeated deletion, with a cycle of 80ms. Release the button to stop immediately. */
export const BACKSPACE_REPEAT_DELAY_MS = 350;
export const BACKSPACE_REPEAT_MS = 80;
/** The variant key is held for such a long time that a variant pop-up appears. */
export const VARIANT_HOLD_MS = 400;

export interface KeyTouchEvents {
  /** Press: key cap highlights, preview and haptic feedback. */
  press(touchId: number, key: PlacedKey): void;
  /** This touch no longer appears as a sustained press (release, cancel, slide, or next finger takeover). */
  release(touchId: number): void;
  /** One complete tap: The button semantics are executed here. */
  tap(key: PlacedKey): void;
  backspaceRepeat(): void;
  /** Variant Layer: Open or re-select (`index` is the currently selected item), `null` Close. */
  variants(touchId: number, key: PlacedKey | null, index: number): void;
  commitVariant(value: string): void;
  /** Sliding function works correctly: `1` Move to the next keyboard, `-1` Move back to the previous one. */
  swipe(direction: -1 | 1): void;
}

export interface KeyTouchOptions {
  /** Whether sliding the keyboard is allowed currently (running, only one keyboard, false when the overlay is open). */
  canSwipe(): boolean;
  /** The option serial number corresponding to the horizontal axis in the variant layer; the geometric view of the layer, here only the result is asked for. */
  variantIndexAt(key: PlacedKey, x: number): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

interface Active {
  readonly key: PlacedKey;
  readonly swipe: SwipeTracker;
  /** Over taken by the next finger or scrolled away: No key input occurs when lifted. */
  consumed: boolean;
  repeated: boolean;
  variantIndex: number | null;
  timer: unknown;
}

/**
 * Touch routing on the typing surface: hit, scroll continuous typing, long-press variant, long-press delete, and horizontal swipe switching are all handled here.
 * Same for both ends. The coordinates are the own coordinate system of the typing surface.
 *
 * Priority always: Variant layer > Keyboard switch; after sliding recognition is established, no button input will occur when the touch is lifted.
 * When the next finger is pressed, the character key that was not released by the previous finger will appear on the screen first. The keystrokes are rapid without missing any characters or disrupting the order.
 */
export class KeyTouches {
  private readonly active = new Map<number, Active>();
  /** Touches that fall off on any key (key gaps, side margins): No key presses are generated, but horizontal swiping still works. */
  private readonly blank = new Map<number, SwipeTracker>();

  constructor(
    private readonly keys: () => readonly PlacedKey[],
    private readonly events: KeyTouchEvents,
    private readonly options: KeyTouchOptions,
  ) {}

  start(touchId: number, x: number, y: number, t: number): void {
    this.cancel(touchId);
    const key = keyAt(this.keys(), x, y);
    if (!key) {
      if (this.options.canSwipe()) this.blank.set(touchId, new SwipeTracker(x, y, t));
      return;
    }
    for (const [id, other] of this.active) {
      if (
        other.consumed ||
        other.swipe.swiping ||
        other.key.spec.kind !== 'character' ||
        other.variantIndex !== null
      )
        continue;
      this.clearTimer(other);
      other.consumed = true;
      this.events.release(id);
      this.events.tap(other.key);
    }
    const entry: Active = {
      key,
      swipe: new SwipeTracker(x, y, t),
      consumed: false,
      repeated: false,
      variantIndex: null,
      timer: null,
    };
    this.active.set(touchId, entry);
    this.events.press(touchId, key);
    if (key.spec.kind === 'backspace') {
      entry.timer = this.options.setTimeout(() => this.repeat(touchId), BACKSPACE_REPEAT_DELAY_MS);
    } else if (key.spec.variants?.length) {
      entry.timer = this.options.setTimeout(() => this.openVariants(touchId, x), VARIANT_HOLD_MS);
    }
  }

  move(touchId: number, x: number, y: number, t: number): void {
    this.blank.get(touchId)?.move(x, y, t);
    const entry = this.active.get(touchId);
    if (!entry || entry.consumed) return;
    if (entry.variantIndex !== null) {
      const index = this.options.variantIndexAt(entry.key, x);
      if (index !== entry.variantIndex) {
        entry.variantIndex = index;
        this.events.variants(touchId, entry.key, index);
      }
      return;
    }
    if (entry.repeated || !this.options.canSwipe()) return;
    entry.swipe.move(x, y, t);
    if (entry.swipe.swiping) {
      // Identify and remove the hold state and long-press timing; lift the direction and then set it.
      this.clearTimer(entry);
      this.events.release(touchId);
    }
  }

  end(touchId: number, x: number, t: number): void {
    const blank = this.blank.get(touchId);
    if (blank) {
      this.blank.delete(touchId);
      const direction = blank.end(x, t);
      if (direction !== 0 && this.options.canSwipe()) this.events.swipe(direction);
      return;
    }
    const entry = this.active.get(touchId);
    if (!entry) return;
    this.active.delete(touchId);
    this.clearTimer(entry);
    if (entry.consumed) return;
    if (entry.variantIndex !== null) {
      const value = entry.key.spec.variants?.[entry.variantIndex];
      this.events.variants(touchId, null, -1);
      this.events.release(touchId);
      if (value) this.events.commitVariant(value);
      return;
    }
    if (entry.swipe.swiping) {
      const direction = entry.swipe.end(x, t);
      if (direction !== 0) this.events.swipe(direction);
      return;
    }
    this.events.release(touchId);
    // Long-press to delete what has already been deleted: lift and don't try again.
    if (!entry.repeated) this.events.tap(entry.key);
  }

  cancel(touchId: number): void {
    this.blank.delete(touchId);
    const entry = this.active.get(touchId);
    if (!entry) return;
    this.active.delete(touchId);
    this.clearTimer(entry);
    if (entry.variantIndex !== null) this.events.variants(touchId, null, -1);
    this.events.release(touchId);
  }

  /** Face replaced or keyboard folded: All in-progress touches are invalidated, and the timer is not retained (no continuous deletion without stopping). */
  reset(): void {
    this.blank.clear();
    for (const touchId of [...this.active.keys()]) this.cancel(touchId);
  }

  private repeat(touchId: number): void {
    const entry = this.active.get(touchId);
    if (!entry || entry.consumed) return;
    entry.repeated = true;
    this.events.backspaceRepeat();
    entry.timer = this.options.setTimeout(() => this.repeat(touchId), BACKSPACE_REPEAT_MS);
  }

  private openVariants(touchId: number, x: number): void {
    const entry = this.active.get(touchId);
    if (!entry || entry.consumed || entry.swipe.swiping) return;
    entry.timer = null;
    entry.variantIndex = this.options.variantIndexAt(entry.key, x);
    this.events.variants(touchId, entry.key, entry.variantIndex);
  }

  private clearTimer(entry: Active): void {
    if (entry.timer !== null) this.options.clearTimeout(entry.timer);
    entry.timer = null;
  }
}
