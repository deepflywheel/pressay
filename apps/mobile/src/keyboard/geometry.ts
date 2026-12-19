/**
 * Keyboard Geometry: Unique at both ends, values are aligned and Typeless.
 *
 * The total height is determined by the native platform (it needs to be negotiated with the host, see ios / android); the rest is all here.
 * The key width and height are uniformly divided based on the measured container dimensions with weights, and font sizes are not scaled according to screen width.
 */

import { WORDMARK_ASPECT } from '../assets/brand';

export const HEADER_TOP = 12;
export const HEADER_HEIGHT = 52;
/** The top bar content is centered vertically at a height of 52, with a 8-pixel padding at the bottom, meaning the midline is 34 pixels from the top of the keyboard. */
export const HEADER_BOTTOM_PADDING = 8;
export const HEADER_PADDING_HORIZONTAL = 18;
/** Top edge of the front: Below the top bar. */
export const FACE_TOP = HEADER_TOP + HEADER_HEIGHT;
export const FACE_BOTTOM_GAP = 3;

export const KEY_SIDE_PADDING = 6.5;
export const KEY_COLUMN_GAP = 6;
export const KEY_ROW_GAP = 11;
export const KEY_RADIUS = 8.5;
export const KEY_ROWS = 4;
/** The third line describes the fixed intervals between Shift and Backspace. */
export const ROW_EDGE_GAP = 2;

export const FONT_CHARACTER = 23;
export const FONT_MODIFIER = 18;
export const FONT_SPACE_LABEL = 14;

/** Keep the overlay for the globe key aligned with the visible W1.6 lockup. */
export const WORDMARK_HEIGHT = 20;
export const WORDMARK_WIDTH = Math.round(WORDMARK_ASPECT * WORDMARK_HEIGHT);
export const HEADER_BUTTON = 36;
export const GLOBE_GAP = 8;
export const HEADER_ICON = 24;

export const SWITCHER_HEIGHT = 36;
export const SWITCHER_PADDING = 2;
export const SWITCHER_ITEM_WIDTH = 46;
export const SWITCHER_ITEM_HEIGHT = 32;
export const SWITCHER_ADD_WIDTH = 38;

/** The switching bar has a screen capacity divided into three levels based on the container width; any excess content will scroll horizontally within the bar. */
export function switcherCapacity(containerWidth: number): number {
  if (containerWidth < 325) return 3;
  if (containerWidth < 380) return 4;
  return 5;
}

/** Keep the wordmark and native globe clear of scrollable tabs on compact widths. */
export function switcherViewport(width: number, needsGlobe: boolean, add: boolean): number {
  const leading = WORDMARK_WIDTH + (needsGlobe ? GLOBE_GAP + HEADER_BUTTON : 0);
  const available =
    width -
    HEADER_PADDING_HORIZONTAL * 2 -
    leading -
    SWITCHER_PADDING * 2 -
    (add ? SWITCHER_ADD_WIDTH : 0);
  return Math.max(0, Math.min(available, switcherCapacity(width) * SWITCHER_ITEM_WIDTH));
}

export const CANDIDATE_PADDING_HORIZONTAL = 8;
export const CANDIDATE_FONT = 17;
export const CANDIDATE_DIVIDER_HEIGHT = 24;
export const CANDIDATE_PANEL_COLUMNS = 4;

/** The voice page starts from position 16 at the top of the keyboard (the height of the top bar minus the height of one circular key, using the same algorithm as Typeless), and ends at position 12 at the bottom of the keyboard; the capsule center is located right in the middle. */
export const VOICE_PAGE_TOP = HEADER_TOP + HEADER_HEIGHT - 48;
export const VOICE_PAGE_BOTTOM_GAP = 12;
export const VOICE_CAPSULE_WIDTH = 147;
export const VOICE_CAPSULE_HEIGHT = 60;
export const VOICE_RECORDING_DIAMETER = 109;
/** Box height centered in the capsule: Both the large circle and the halo scale with the box center (same as Typeless). */
export const VOICE_BUTTON_BOX = 150;
export const VOICE_RESIZE_MS = 200;
export const VOICE_PRESSED_OPACITY = 0.6;
export const VOICE_MIC_ICON = 41;
/** During organization, the copy is written on a capsule of the pending size: single line, centered with margins on both sides. */
export const VOICE_CAPSULE_LABEL_FONT = 16;
export const VOICE_CAPSULE_LABEL_INSET = 16;
/** Progress of organizing capsules (same as Typeless): Pseudo-progress in the form of [milliseconds, percentage], stops at 0.99, and continues until the result is reached. */
export const VOICE_PROGRESS_STEPS: readonly (readonly [number, number])[] = [
  [1000, 0.8],
  [2000, 0.9],
  [3000, 0.95],
  [4000, 0.97],
  [5000, 0.98],
  [10000, 0.99],
];
export const VOICE_PROGRESS_FILL_MS = 200;
/** Complete arrangement and pending mission content crossover transition: Same length as the background transition from Typeless to pending mission. */
export const VOICE_SETTLE_MS = 300;
/** Vertical bar within the large circle: Height = 4 + 55 × value, ranging from 4 to 54; linear transition per frame, collapsing back to the lowest point when the data is cleared. */
export const VOICE_BARS = 7;
export const VOICE_BAR_WIDTH = 4;
export const VOICE_BAR_GAP = 4;
export const VOICE_BAR_MIN = 4;
export const VOICE_BAR_MAX = 54;
export const VOICE_BAR_GAIN = 55;
export const VOICE_BAR_MS = 80;
export const VOICE_BAR_RESET_MS = 200;
/** The value of the intermediate vertical bar drives the magnification of the large circle body and halo: body min(1.25, 1 + 0.4v), halo min(1.6, 1 + 1.8v). */
export const VOICE_PULSE_MAX = 1.25;
export const VOICE_PULSE_GAIN = 0.4;
export const VOICE_PULSE_MS = 150;
export const VOICE_GLOW_MAX = 1.6;
export const VOICE_GLOW_GAIN = 1.8;
export const VOICE_GLOW_MS = 200;
/** The title line is centered above the capsule center at 54; the title line has the same font size and line height as the recording prompt. */
export const VOICE_TITLE_OFFSET = 54;
export const VOICE_STATUS_HEIGHT = 16;
export const VOICE_STATUS_FONT = 14;
/** The distance between the recording prompt and the outermost edge of the halo: equal to the distance from the bottom of the title line to the top of the capsule (54 − 8 − 30), symmetrical both vertically and at both ends. */
export const VOICE_PROMPT_GAP =
  VOICE_TITLE_OFFSET - VOICE_STATUS_HEIGHT / 2 - VOICE_CAPSULE_HEIGHT / 2;
/** Bottom row and circular keys (same as Typeless): If the width is less than 325, it indicates a narrow screen. */
export const VOICE_NARROW_WIDTH = 325;
export const VOICE_ROUND_KEY = 48;
export const VOICE_ROUND_KEY_INSET = { regular: 18, narrow: 14 } as const;
export const VOICE_ROUND_KEY_GAP = { regular: 12, narrow: 10 } as const;
export const VOICE_RETURN_WIDTH = { regular: 118, narrow: 96 } as const;
export const VOICE_RETURN_FONT = 17;
export const VOICE_RETURN_LINE = 22;
export const VOICE_DELETE_ICON = 22;
export const VOICE_AT_FONT = 22;
export const VOICE_AT_LINE = 26;
export const VOICE_WRITE_ICON = 22;
/**
 * Undo / redo keys (as in Typeless): the same 48 round key as ⌫. Undo sits above "Write for me"; once undone it is
 * dimmed and redo (the same arrow mirrored) shows one key pitch above it.
 */
export const VOICE_EDIT_ICON = 22;
export const VOICE_EDIT_DISABLED_OPACITY = 0.45;
export const VOICE_KEYS_FADE_MS = 200;
/**
 * Translation target selection: The entire keyboard is covered; coordinates are measured from the top of the keyboard.
 * Top title, with language blocks arranged in an arc (tilted 6 degrees outward on both sides and 10 degrees downward), followed by a large circle in the cancel area.
 */
export const TRANSLATE_TITLE_CENTER = 34;
export const TRANSLATE_PILL_TOP = 60;
export const TRANSLATE_PILL_HEIGHT = 56;
export const TRANSLATE_PILL_INSET = 12;
export const TRANSLATE_PILL_GAP = 8;
export const TRANSLATE_PILL_TILT_DEG = 6;
export const TRANSLATE_PILL_SINK = 10;
export const TRANSLATE_PILL_FONT = 16;
export const TRANSLATE_PILL_LINE = 20;
export const TRANSLATE_CANCEL_TOP = 136;
export const TRANSLATE_CANCEL_LABEL_OFFSET = 28;
export const TRANSLATE_CANCEL_FONT = 16;
/** run: In progress. The circular × located at the upper right corner of the keyboard. */
export const VOICE_ABORT_SIZE = 48;
export const VOICE_ABORT_INSET = 12;
export const VOICE_ABORT_ICON = 20;
export const PUNCTUATION_ITEM = 46;
/** On the 264pt iOS keyboard, 40pt separate the idle capsule and the bottom row. */
export const PUNCTUATION_HEIGHT = 32;
export const PUNCTUATION_GAP = 4;

export const NOTICE_INSET = 12;
export const NOTICE_HEIGHT = 40;
/** Center multiline notices on the same axis as the wordmark and leave the first key row clear. */
export const NOTICE_CENTER = HEADER_TOP + (HEADER_HEIGHT - HEADER_BOTTOM_PADDING) / 2;
export const NOTICE_ICON = 16;
export const NOTICE_BUTTON_HEIGHT = 28;

/** Switch teaching cards: Cover on the current page, without changing the total height; a line of description and buttons at the bottom, a pagination dot below, and the rest for diagrams. */
export const TUTORIAL_INSET = 8;
export const TUTORIAL_RADIUS = 16;
export const TUTORIAL_PADDING = 12;
export const TUTORIAL_FOOTER_HEIGHT = 44;
export const TUTORIAL_FONT = 15;
export const TUTORIAL_BUTTON_HEIGHT = 36;
export const TUTORIAL_DOTS_GAP = 8;
export const TUTORIAL_DOT = 6;
export const TUTORIAL_DOT_SPACING = 6;
/** Schematic animation: one-way and two-way pauses (in milliseconds), looped playback. */
export const TUTORIAL_SWIPE_MS = 1200;
export const TUTORIAL_PAUSE_MS = 500;

/** Layout of the voice surface in the current face coordinates: The face starts from FACE_TOP, and the voice page starts from 16 at the top of the keyboard. */
export interface VoiceLayout {
  readonly centerY: number;
  readonly titleTop: number;
  readonly promptTop: number;
  readonly bottomRowTop: number;
  readonly deleteTop: number;
  readonly roundLeft: number;
  /** "Help me write" key: Bottom left corner, left margin equal to the right margin of `@`. */
  readonly writeLeft: number;
  readonly returnWidth: number;
}

export function voiceLayout(faceWidth: number, faceHeight: number): VoiceLayout {
  const pageBottom = FACE_TOP + faceHeight - VOICE_PAGE_BOTTOM_GAP;
  const size = faceWidth < VOICE_NARROW_WIDTH ? 'narrow' : 'regular';
  const centerY = (VOICE_PAGE_TOP + pageBottom) / 2 - FACE_TOP;
  const bottomRowTop = pageBottom - VOICE_ROUND_KEY - FACE_TOP;
  return {
    centerY,
    titleTop: centerY - VOICE_TITLE_OFFSET - VOICE_STATUS_HEIGHT / 2,
    promptTop: centerY + (VOICE_RECORDING_DIAMETER * VOICE_GLOW_MAX) / 2 + VOICE_PROMPT_GAP,
    bottomRowTop,
    deleteTop: bottomRowTop - VOICE_ROUND_KEY_GAP[size] - VOICE_ROUND_KEY,
    roundLeft: faceWidth - VOICE_ROUND_KEY_INSET[size] - VOICE_ROUND_KEY,
    writeLeft: VOICE_ROUND_KEY_INSET[size],
    returnWidth: VOICE_RETURN_WIDTH[size],
  };
}

/**
 * Rewrite range picker (held "Help me write" key), measured on Typeless's Android keyboard. It covers the whole
 * keyboard and is anchored to the keyboard bottom, where the finger starts. The two ranges are two segments of one
 * ring centered on the keyboard's vertical midline, split by a gap at the midline and running off both edges, each
 * with a round inner end. Below them a large circle is the cancel zone: big and dark while the finger is in it,
 * smaller and light otherwise. All values are keyboard coordinates measured up from the keyboard bottom.
 */
export const REWRITE_RING_RADIUS = 667;
export const REWRITE_RING_WIDTH = 56;
/** Top of the ring's outer edge at the midline, above the keyboard bottom. */
export const REWRITE_RING_TOP = 157;
export const REWRITE_GAP = 41;
/** Block labels sit on the ring's midline this far left / right of the keyboard midline, turned along the ring. */
export const REWRITE_LABEL_OFFSET = 109;
export const REWRITE_LABEL_FONT = 19;
export const REWRITE_LABEL_LINE = 24;
export const REWRITE_TITLE_CENTER = 178;
export const REWRITE_TITLE_FONT = 15;
export const REWRITE_TITLE_LINE = 20;
export const REWRITE_CANCEL = {
  active: { radius: 593, top: 90 },
  idle: { radius: 304, top: 78 },
} as const;
/** The cancel label sits this far below the top of the cancel circle. */
export const REWRITE_CANCEL_LABEL_GAP = 34;
export const REWRITE_CANCEL_FONT = 16;
export const REWRITE_CANCEL_LINE = 20;

export interface RewriteLabelPlace {
  readonly x: number;
  readonly y: number;
  readonly rotateDeg: number;
}

export interface RewriteArc {
  readonly centerX: number;
  /** Ring center (far below the keyboard). */
  readonly centerY: number;
  readonly outerRadius: number;
  /** Centers of the round inner ends of the left and right segments, on the ring's midline. */
  readonly capLeftX: number;
  readonly capRightX: number;
  readonly capY: number;
  readonly labels: readonly [RewriteLabelPlace, RewriteLabelPlace];
  readonly titleCenterY: number;
}

export function rewriteArc(width: number, height: number): RewriteArc {
  const centerX = width / 2;
  const centerY = height - REWRITE_RING_TOP + REWRITE_RING_RADIUS;
  const mid = REWRITE_RING_RADIUS - REWRITE_RING_WIDTH / 2;
  const capOffset = REWRITE_GAP / 2 + REWRITE_RING_WIDTH / 2;
  const onMid = (dx: number): number => centerY - Math.sqrt(Math.max(0, mid * mid - dx * dx));
  const label = (side: -1 | 1): RewriteLabelPlace => ({
    x: centerX + side * REWRITE_LABEL_OFFSET,
    y: onMid(REWRITE_LABEL_OFFSET),
    rotateDeg: (side * Math.asin(REWRITE_LABEL_OFFSET / mid) * 180) / Math.PI,
  });
  return {
    centerX,
    centerY,
    outerRadius: REWRITE_RING_RADIUS,
    capLeftX: centerX - capOffset,
    capRightX: centerX + capOffset,
    capY: onMid(capOffset),
    labels: [label(-1), label(1)],
    titleCenterY: height - REWRITE_TITLE_CENTER,
  };
}

/** Top-left and radius of the cancel circle in keyboard coordinates. */
export function rewriteCancelCircle(
  width: number,
  height: number,
  active: boolean,
): { left: number; top: number; radius: number } {
  const { radius, top } = active ? REWRITE_CANCEL.active : REWRITE_CANCEL.idle;
  return { left: width / 2 - radius, top: height - top, radius };
}

/**
 * Which block the finger is on: 0 for all text (left), 1 for this paragraph (right), -1 for the cancel zone. Inside
 * the large cancel circle, or in the gap between the segments, is cancel; anywhere else on the left or right half
 * picks that block, so a finger above or beside a segment still lands on it.
 */
export function rewriteBlockAt(width: number, height: number, x: number, y: number): number {
  const cancel = rewriteCancelCircle(width, height, true);
  const dx = x - width / 2;
  const dy = y - (cancel.top + cancel.radius);
  if (dx * dx + dy * dy <= cancel.radius * cancel.radius) return -1;
  if (Math.abs(dx) < REWRITE_GAP / 2) return -1;
  return dx < 0 ? 0 : 1;
}

/**
 * Edit layout (a command run with material, same as Typeless "Speak to edit", measured on its Android keyboard):
 * a hairline-framed preview of the material at the top, the recording circle shrunk to the bottom-left corner,
 * and a title with the stop hint to its right. Coordinates are face coordinates.
 */
export const EDIT_DIAMETER = 64;
export const EDIT_INSET = 18;
export const EDIT_DIVIDER_TOP = 9;
/** Gap from the lower hairline to the top of the circle. */
export const EDIT_DIVIDER_GAP = 33;
export const EDIT_BOTTOM_GAP = 16;
export const EDIT_PREVIEW_PADDING_H = 12;
export const EDIT_PREVIEW_PADDING_V = 16;
export const EDIT_PREVIEW_FONT = 17;
export const EDIT_PREVIEW_LINE = 22;
/** The title column starts here, measured from the left edge of the face. */
export const EDIT_TEXT_LEFT = 120;
export const EDIT_TITLE_FONT = 17;
export const EDIT_TITLE_LINE = 22;
export const EDIT_HINT_FONT = 15;
export const EDIT_HINT_LINE = 20;

export interface EditLayout {
  readonly previewTop: number;
  /** Height between the hairlines; longer material scrolls inside it. */
  readonly previewHeight: number;
  readonly circleCenterX: number;
  readonly circleCenterY: number;
  /** Scale that turns the recording circle (and its glow) into the edit layout's small circle. */
  readonly circleScale: number;
}

export function editLayout(faceHeight: number): EditLayout {
  const circleTop = faceHeight - EDIT_BOTTOM_GAP - EDIT_DIAMETER;
  const previewBottom = circleTop - EDIT_DIVIDER_GAP;
  const previewHeight = Math.max(0, previewBottom - EDIT_DIVIDER_TOP);
  return {
    previewTop: EDIT_DIVIDER_TOP,
    previewHeight,
    circleCenterX: EDIT_INSET + EDIT_DIAMETER / 2,
    circleCenterY: circleTop + EDIT_DIAMETER / 2,
    circleScale: EDIT_DIAMETER / VOICE_RECORDING_DIAMETER,
  };
}

/** Key height per line on the typing surface: The current surface is divided into four equal parts after removing the bottom margin and three line spacing. */
export function keyHeight(faceHeight: number): number {
  return Math.max(0, (faceHeight - FACE_BOTTOM_GAP - KEY_ROW_GAP * (KEY_ROWS - 1)) / KEY_ROWS);
}

/** Unrotated bounds and tilt shared by the language surface and hit testing. */
export interface TranslatePill {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly tiltDeg: number;
}

export function translatePills(keyboardWidth: number, count: number): readonly TranslatePill[] {
  if (count <= 0) return [];
  const width =
    (keyboardWidth - TRANSLATE_PILL_INSET * 2 - TRANSLATE_PILL_GAP * (count - 1)) / count;
  const middle = (count - 1) / 2;
  return Array.from({ length: count }, (_, index) => {
    // The two outer targets tilt away from the center. A single target stays level.
    const side = middle === 0 ? 0 : (index - middle) / middle;
    return {
      left: TRANSLATE_PILL_INSET + index * (width + TRANSLATE_PILL_GAP),
      top: TRANSLATE_PILL_TOP + Math.abs(side) * TRANSLATE_PILL_SINK,
      width,
      height: TRANSLATE_PILL_HEIGHT,
      tiltDeg: side * TRANSLATE_PILL_TILT_DEG,
    };
  });
}

/** Which part of the language the finger lands on; none are in the cancel area (return -1). */
export function translatePillAt(pills: readonly TranslatePill[], x: number, y: number): number {
  return pills.findIndex((pill) => {
    // Undo the visual rotation around the pill center before testing its touch rectangle.
    const angle = (pill.tiltDeg * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const dx = x - (pill.left + pill.width / 2);
    const dy = y - (pill.top + pill.height / 2);
    return (
      Math.abs(dx * cos + dy * sin) <= pill.width / 2 &&
      Math.abs(dy * cos - dx * sin) <= pill.height / 2
    );
  });
}
