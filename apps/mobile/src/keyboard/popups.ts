import { FACE_TOP } from './geometry';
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
  // Tall Android rows can be higher than the space above the first key.
  const height = Math.min(
    key.frame.height + CALLOUT_EXTRA_HEIGHT,
    key.frame.y + FACE_TOP - CALLOUT_GAP - EDGE,
  );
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
  const width = Math.min(count * VARIANT_ITEM_WIDTH, Math.max(0, faceWidth - EDGE * 2));
  const preferred = key.frame.x + key.frame.width / 2 - width / (2 * Math.max(1, count));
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
  if (strip.width === 0) return 0;
  return clamp(Math.floor(((x - strip.x) * count) / strip.width), 0, count - 1);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}
