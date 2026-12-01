import { KEY_COLUMN_GAP, KEY_ROW_GAP, KEY_SIDE_PADDING, ROW_EDGE_GAP, keyHeight } from './geometry';
import { CATALOG_LAYOUTS, type LayoutCell, type LayoutData } from './catalog-layouts';

/** There are eight common key types; the ninth type should not be implemented. */
export const KEY_KINDS = [
  'character',
  'spacer',
  'switchView',
  'backspace',
  'return',
  'space',
  'shift',
  'globe',
] as const;
export type KeyKind = (typeof KEY_KINDS)[number];

/** There are three layers; layer switching is triggered only by switchView. */
export const KEY_LAYERS = ['alpha', 'numeric', 'symbol'] as const;
export type KeyLayer = (typeof KEY_LAYERS)[number];

export interface KeySpec {
  readonly kind: KeyKind;
  /** In-line width weight; spacer only consumes width and does not participate in hit. */
  readonly weight: number;
  /** The characters displayed on the character key; the layer to which the switchView key is to be switched. */
  readonly value?: string;
  readonly target?: KeyLayer;
  /** Long-press variant; key long-press without a variant equivalent to a single-click. */
  readonly variants?: readonly string[];
  /** Fixed intervals before or after this key, such as a third-line Shift and backspace. */
  readonly edgeGap?: 'before' | 'after';
}

export type Row = readonly KeySpec[];

/** Current typing surface: Retrieve key surface data based on the directory ID. Pinyin-based key surfaces follow the layout. */
export interface TypingKeyboard {
  readonly id: string;
  readonly layout: string;
}

const ENGLISH_ID = 'ime:en-US:qwerty';

function characters(
  values: readonly string[],
  weight = 1,
  longPress: LayoutData['longPress'] = {},
): KeySpec[] {
  return values.map((value) => ({
    kind: 'character' as const,
    weight,
    value,
    ...(longPress[value]?.length ? { variants: longPress[value] } : {}),
  }));
}

/**
 * Letter layer line: `gap` is the fixed interval between function keys and letters, forming an `edgeGap` distance between adjacent function keys.
 * What follows Shift is the `after` of Shift, and what comes before the backspace is the `before` of the backspace.
 */
function alphaRow(cells: readonly LayoutCell[], longPress: LayoutData['longPress']): Row {
  const row: KeySpec[] = [];
  let gapBefore = false;
  for (const cell of cells) {
    if (cell === 'gap') {
      const previous = row[row.length - 1];
      if (previous && previous.kind !== 'character')
        row[row.length - 1] = { ...previous, edgeGap: 'after' };
      else gapBefore = true;
      continue;
    }
    const spec: KeySpec =
      typeof cell === 'string'
        ? characters([cell], 1, longPress)[0]
        : { kind: cell.k, weight: cell.w };
    row.push(gapBefore && spec.kind !== 'character' ? { ...spec, edgeGap: 'before' } : spec);
    gapBefore = false;
  }
  return row;
}

/** Bottom row three keys: 2.4 : 4.5 : 2.4; the Earth key is not within the row (carried in the top bar), spaces take back all the width. */
function bottomRow(target: KeyLayer): Row {
  return [
    { kind: 'switchView', weight: 2.4, target },
    { kind: 'space', weight: 4.5 },
    { kind: 'return', weight: 2.4 },
  ];
}

function thirdRow(toggle: KeySpec, middle: readonly KeySpec[]): Row {
  return [
    { ...toggle, edgeGap: 'after' },
    ...middle,
    { kind: 'backspace', weight: 1.5, edgeGap: 'before' },
  ];
}

const NUMERIC_ZH = ['—', '/', '：', '；', '（', '）', '¥', '@', '“', '”'];
const SYMBOL_ZH = ['_', '—', '\\', '|', '～', '《', '》', '€', '&', '·'];
const PUNCTUATION_ZH = ['。', '，', '？', '！', '、'];

/** Key data; IDs with missing or incomplete data fall back to English (the built-in fallback language is also English, manage). */
export function layoutData(id: string): LayoutData {
  return CATALOG_LAYOUTS[id] ?? CATALOG_LAYOUTS[ENGLISH_ID];
}

/** Keys for the numeric and symbol layer to the letter layer: The pinyin is provided by the interface text, while the rest are taken from the keyboard values (ABC, АБВ). */
export function lettersKeyFor(typing: TypingKeyboard): string | null {
  return isPinyin(typing) ? null : layoutData(typing.id).lettersKey;
}

function isPinyin(typing: TypingKeyboard): boolean {
  return typing.layout === 'pinyin-qwerty';
}

/**
 * Row structure and key sequence of each keyboard (keys only has key types and layers; row structure is implemented by the implementation side resources).
 * The letter layers of the pure layout keyboard are taken from the catalog data item by item; the number and symbol layers are in the same row, with only currency, punctuation, and long presses being changed.
 * The pinyin keycap displays uppercase with Shift, without variants. Numbers and symbols are represented using Chinese punctuation.
 */
export function rowsFor(layer: KeyLayer, typing: TypingKeyboard): readonly Row[] {
  const chinese = isPinyin(typing);
  const data = layoutData(chinese ? ENGLISH_ID : typing.id);
  if (layer === 'alpha') {
    const rows = data.rows.map((cells) => alphaRow(cells, chinese ? {} : data.longPress));
    return [...rows, bottomRow('numeric')];
  }
  const numeric = layer === 'numeric';
  const longPress = chinese ? {} : numeric ? data.numericLongPress : data.symbolLongPress;
  const punctuation = characters(chinese ? PUNCTUATION_ZH : data.punctuation, 7 / 5, longPress);
  const toggle: KeySpec = numeric
    ? { kind: 'switchView', weight: 1.5, target: 'symbol' }
    : { kind: 'switchView', weight: 1.5, target: 'numeric' };
  const secondRow = chinese
    ? numeric
      ? NUMERIC_ZH
      : SYMBOL_ZH
    : numeric
      ? ['-', '/', ':', ';', '(', ')', data.currency, '&', '@', '"']
      : ['_', '\\', '|', '~', '<', '>', ...data.symbolTail];
  return [
    characters(
      numeric
        ? ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']
        : ['[', ']', '{', '}', '#', '%', '^', '*', '+', '='],
      1,
      longPress,
    ),
    characters(secondRow, 1, longPress),
    thirdRow(toggle, punctuation),
    bottomRow('alpha'),
  ];
}

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PlacedKey {
  readonly spec: KeySpec;
  readonly row: number;
  /** Keycap body. */
  readonly frame: Rect;
  /** Hit zone: Each key cap is extended by half a spacing, and the start and end of each line extends to the edge of the surface, without leaving dead zones. */
  readonly hit: Rect;
}

/**
 * Arrange the line structure according to the measured width and height: The available width for each line should be reduced by the left and right margins, key spacing, and fixed intervals, and then evenly distributed according to the weight.
 * The spacer only occupies width, and there is no additional spacing between it and adjacent keys—otherwise, the second line will have an extra space on the left and right, causing unevenness.
 */
export function placeKeys(rows: readonly Row[], width: number, faceHeight: number): PlacedKey[] {
  const height = keyHeight(faceHeight);
  const usable = Math.max(0, width - KEY_SIDE_PADDING * 2);
  const placed: PlacedKey[] = [];
  rows.forEach((row, rowIndex) => {
    const keys = row.filter((spec) => spec.kind !== 'spacer');
    const fixed =
      row.reduce((sum, spec) => sum + (spec.edgeGap ? ROW_EDGE_GAP : 0), 0) +
      Math.max(0, keys.length - 1) * KEY_COLUMN_GAP;
    const totalWeight = row.reduce((sum, spec) => sum + spec.weight, 0);
    const unit = totalWeight > 0 ? (usable - fixed) / totalWeight : 0;
    const y = rowIndex * (height + KEY_ROW_GAP);
    let x = KEY_SIDE_PADDING;
    let previousWasKey = false;
    for (const spec of row) {
      const w = spec.weight * unit;
      if (spec.kind === 'spacer') {
        x += w;
        previousWasKey = false;
        continue;
      }
      if (previousWasKey) x += KEY_COLUMN_GAP;
      if (spec.edgeGap === 'before') x += ROW_EDGE_GAP;
      placed.push({
        spec,
        row: rowIndex,
        frame: { x, y, width: w, height },
        hit: { x, y, width: w, height },
      });
      x += w;
      if (spec.edgeGap === 'after') x += ROW_EDGE_GAP;
      previousWasKey = true;
    }
  });
  return expandHitAreas(placed, width, faceHeight);
}

function expandHitAreas(keys: PlacedKey[], width: number, faceHeight: number): PlacedKey[] {
  const lastRow = keys.length > 0 ? keys[keys.length - 1].row : 0;
  return keys.map((key) => {
    const sameRow = keys.filter((other) => other.row === key.row);
    const position = sameRow.indexOf(key);
    const left =
      position === 0
        ? 0
        : (sameRow[position - 1].frame.x + sameRow[position - 1].frame.width + key.frame.x) / 2;
    const right =
      position === sameRow.length - 1
        ? width
        : (key.frame.x + key.frame.width + sameRow[position + 1].frame.x) / 2;
    const top = key.row === 0 ? 0 : key.frame.y - KEY_ROW_GAP / 2;
    const bottom =
      key.row === lastRow ? faceHeight : key.frame.y + key.frame.height + KEY_ROW_GAP / 2;
    return { ...key, hit: { x: left, y: top, width: right - left, height: bottom - top } };
  });
}

/** Key where the contact is located; there is no dead zone between lines or between keys. External contacts return null. */
export function keyAt(keys: readonly PlacedKey[], x: number, y: number): PlacedKey | null {
  for (const key of keys) {
    const { hit } = key;
    if (x >= hit.x && x < hit.x + hit.width && y >= hit.y && y < hit.y + hit.height) return key;
  }
  return null;
}
