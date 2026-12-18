import { describe, expect, it } from 'vitest';
import { KEYBOARD_CATALOG } from '../domain/keyboard-catalog';
import {
  FACE_TOP,
  GLOBE_GAP,
  HEADER_BUTTON,
  HEADER_PADDING_HORIZONTAL,
  SWITCHER_ITEM_WIDTH,
  SWITCHER_PADDING,
  WORDMARK_WIDTH,
  switcherCapacity,
  switcherViewport,
  translatePillAt,
  translatePills,
} from './geometry';
import { KEY_LAYERS, placeKeys, rowsFor } from './layouts';
import { calloutFrame, variantIndexAt, variantStrip } from './popups';

describe('键盘可见范围与手势坐标', () => {
  it.each([320, 325, 375, 380, 390, 430])('宽 %i 时地球键与切换条互不遮挡', (width) => {
    const full = switcherCapacity(width) * SWITCHER_ITEM_WIDTH;
    expect(switcherViewport(width, false, false)).toBe(full);
    const viewport = switcherViewport(width, true, false);
    const leading = WORDMARK_WIDTH + GLOBE_GAP + HEADER_BUTTON;
    const margins = (HEADER_PADDING_HORIZONTAL + SWITCHER_PADDING) * 2;
    expect(viewport + margins + leading).toBeLessThanOrEqual(width);
    expect(viewport).toBeLessThanOrEqual(full);
    expect(viewport).toBeGreaterThanOrEqual(SWITCHER_ITEM_WIDTH * 3);
  });

  it.each([
    [320, 264],
    [390, 264],
    [360, 320],
    [430, 320],
    [844, 300],
  ])('各语言各键面在 %i × %i 容器内完整显示预览与变体，每一格都可命中', (width, height) => {
    for (const { entry } of KEYBOARD_CATALOG) {
      if (entry.type !== 'ime') continue;
      for (const layer of KEY_LAYERS) {
        const keys = placeKeys(rowsFor(layer, entry), width, height - FACE_TOP);
        for (const key of keys) {
          if (key.spec.kind !== 'character') continue;
          const bubble = calloutFrame(key, width);
          expect(bubble.x).toBeGreaterThanOrEqual(0);
          expect(bubble.x + bubble.width).toBeLessThanOrEqual(width);
          expect(bubble.y + FACE_TOP).toBeGreaterThanOrEqual(0);
          const count = key.spec.variants?.length ?? 0;
          if (!count) continue;
          const strip = variantStrip(key, count, width);
          expect(strip.x).toBeGreaterThanOrEqual(0);
          expect(strip.x + strip.width).toBeLessThanOrEqual(width);
          for (let i = 0; i < count; i++) {
            const x = strip.x + ((i + 0.5) * strip.width) / count;
            expect(variantIndexAt(key, x, width)).toBe(i);
          }
        }
      }
    }
  });

  it('语言块旋转后，外侧下沿与内侧上沿可选，超出倾斜上沿仍为取消', () => {
    const pills = translatePills(390, 2);
    const left = pills[0];
    expect(translatePillAt(pills, left.left + 32, left.top + left.height + 3)).toBe(0);
    expect(translatePillAt(pills, left.left + left.width - 32, left.top - 3)).toBe(0);
    expect(translatePillAt(pills, left.left + 32, left.top + 1)).toBe(-1);
  });
});
