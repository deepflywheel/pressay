import type { PlacedKey, Rect } from './layouts';

/**
 * Geometry of Key Preview and Variant Slider: This is shared by the view and touch routing.
 * Otherwise, "seen selected" and "raised on screen" will be two different variants. The coordinates are based on the typing surface's own coordinate system.
 */

export const CALLOUT_GAP = 6;
export const CALLOUT_EXTRA_WIDTH = 12;
export const CALLOUT_MIN_WIDTH = 44;
export const CALLOUT_EXTRA_HEIGHT = 10;
export const CALLOUT_FONT = 32;
export const VARIANT_ITEM_WIDTH = 34;
export const VARIANT_HEIGHT = 46;
const EDGE = 2;

/** Preview bubble: located directly above the key cap, with no sides visible. */
export function calloutFrame(key: PlacedKey, faceWidth: number): Rect {
  const width = Math.max(CALLOUT_MIN_WIDTH, key.frame.width + CALLOUT_EXTRA_WIDTH);
  const height = key.frame.height + CALLOUT_EXTRA_HEIGHT;
  const centered = key.frame.x + key.frame.width / 2 - width / 2;
  return {
    x: clamp(centered, EDGE, faceWidth - EDGE - width),
    y: key.frame.y - height - CALLOUT_GAP,
    width,
    height,
  };
}

/** Variant bar: The first key is placed above the keycap, the right-side key expands to the left, and does not protrude. */
export function variantStrip(key: PlacedKey, count: number, faceWidth: number): Rect {
  const width = count * VARIANT_ITEM_WIDTH;
  const preferred = key.frame.x + key.frame.width / 2 - VARIANT_ITEM_WIDTH / 2;
  return {
    x: clamp(preferred, EDGE, faceWidth - EDGE - width),
    y: key.frame.y - VARIANT_HEIGHT - CALLOUT_GAP,
    width,
    height: VARIANT_HEIGHT,
  };
}

/** Variant serial number corresponding to the finger horizontal axis; only the horizontal axis is considered, vertical drift does not affect the selection. */
export function variantIndexAt(key: PlacedKey, x: number, faceWidth: number): number {
  const count = key.spec.variants?.length ?? 0;
  if (count === 0) return 0;
  const strip = variantStrip(key, count, faceWidth);
  return clamp(Math.floor((x - strip.x) / VARIANT_ITEM_WIDTH), 0, count - 1);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}
