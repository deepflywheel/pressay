import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adjacentKeyboard, SwipeTracker, wantsAddEntry, wantsSwitcher } from './gestures';
import {
  BACKSPACE_REPEAT_DELAY_MS,
  BACKSPACE_REPEAT_MS,
  KeyTouches,
  VARIANT_HOLD_MS,
} from './key-touches';
import { placeKeys, rowsFor, type PlacedKey } from './layouts';
import type { KeyboardEntry } from './model';

const WIDTH = 390;
const FACE = 200;

function center(
  keys: readonly PlacedKey[],
  match: (key: PlacedKey) => boolean,
): { x: number; y: number } {
  const key = keys.find(match);
  if (!key) throw new Error('key not found');
  return { x: key.frame.x + key.frame.width / 2, y: key.frame.y + key.frame.height / 2 };
}

const TYPING = {
  qwerty: { id: 'ime:en-US:qwerty', layout: 'qwerty' },
  'pinyin-qwerty': { id: 'ime:zh-CN:pinyin-qwerty', layout: 'pinyin-qwerty' },
} as const;

function harness(layout: keyof typeof TYPING = 'qwerty', canSwipe = true) {
  const keys = placeKeys(rowsFor('alpha', TYPING[layout]), WIDTH, FACE);
  const log: string[] = [];
  const touches = new KeyTouches(
    () => keys,
    {
      press: (_, key) => log.push(`press:${key.spec.value ?? key.spec.kind}`),
      release: () => undefined,
      tap: (key) => log.push(`tap:${key.spec.value ?? key.spec.kind}`),
      backspaceRepeat: () => log.push('repeat'),
      variants: (_, key, index) => log.push(key ? `variants:${index}` : 'variants:close'),
      commitVariant: (value) => log.push(`variant:${value}`),
      swipe: (direction) => log.push(`swipe:${direction}`),
    },
    {
      canSwipe: () => canSwipe,
      variantIndexAt: (_, x) => (x > 200 ? 1 : 0),
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
  );
  return { keys, log, touches };
}

describe('打字面触摸路由', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('点按在抬起时上屏，命中区覆盖键间缝隙', () => {
    const { keys, log, touches } = harness();
    const q = keys.find((key) => key.spec.value === 'q')!;
    // The seam on the left side of the keycap and the line margin both belong to the first key.
    touches.start(1, 0.5, q.frame.y + 1, 0);
    touches.end(1, 0.5, 30);

    expect(log).toEqual(['press:q', 'tap:q']);
  });

  it('没落在任何键上的触摸不产生按键，但横滑切换照样成立', () => {
    const { log, touches } = harness();
    touches.start(1, 300, -20, 0);
    touches.move(1, 240, -20, 30);
    touches.move(1, 180, -20, 60);
    touches.end(1, 180, 60);

    expect(log).toEqual(['swipe:1']);
    touches.start(2, 300, -20, 100);
    touches.end(2, 300, 130);

    expect(log).toEqual(['swipe:1']);
  });

  it('下一指按下时前一指的字符先上屏，快速连打不乱序', () => {
    const { keys, log, touches } = harness();
    const a = center(keys, (key) => key.spec.value === 'a');
    const s = center(keys, (key) => key.spec.value === 's');
    touches.start(1, a.x, a.y, 0);
    touches.start(2, s.x, s.y, 20);
    touches.end(1, a.x, 40);
    touches.end(2, s.x, 60);

    expect(log.filter((line) => line.startsWith('tap'))).toEqual(['tap:a', 'tap:s']);
  });

  it('长按退格 350ms 起连删、80ms 一次，抬起即停且不补删', () => {
    const { keys, log, touches } = harness();
    const backspace = center(keys, (key) => key.spec.kind === 'backspace');
    touches.start(1, backspace.x, backspace.y, 0);
    vi.advanceTimersByTime(BACKSPACE_REPEAT_DELAY_MS + BACKSPACE_REPEAT_MS * 2);
    touches.end(1, backspace.x, 600);
    vi.advanceTimersByTime(1000);

    expect(log.filter((line) => line === 'repeat')).toHaveLength(3);
    expect(log).not.toContain('tap:backspace');
  });

  it('面被换掉时在途连删立即停止，不留下停不住的计时器', () => {
    const { keys, log, touches } = harness();
    const backspace = center(keys, (key) => key.spec.kind === 'backspace');
    touches.start(1, backspace.x, backspace.y, 0);
    vi.advanceTimersByTime(BACKSPACE_REPEAT_DELAY_MS);
    touches.reset();
    vi.advanceTimersByTime(2000);

    expect(log.filter((line) => line === 'repeat')).toHaveLength(1);
  });

  it('英文带变体的键长按出弹层，横移改选，抬起上屏变体而不是原键', () => {
    const { keys, log, touches } = harness();
    const e = center(keys, (key) => key.spec.value === 'e');
    touches.start(1, e.x, e.y, 0);
    vi.advanceTimersByTime(VARIANT_HOLD_MS);
    touches.move(1, 260, e.y, 500);
    touches.end(1, 260, 600);

    expect(log).toEqual(['press:e', 'variants:0', 'variants:1', 'variants:close', 'variant:è']);
  });

  it('拼音键不带变体：长按等同单击', () => {
    const { keys, log, touches } = harness('pinyin-qwerty');
    const e = center(keys, (key) => key.spec.value === 'e');
    touches.start(1, e.x, e.y, 0);
    vi.advanceTimersByTime(VARIANT_HOLD_MS * 2);
    touches.end(1, e.x, 900);

    expect(log).toEqual(['press:e', 'tap:e']);
  });

  it('横滑成立后抬起只切键盘、不打字；向左滑去下一个', () => {
    const { keys, log, touches } = harness();
    const g = center(keys, (key) => key.spec.value === 'g');
    touches.start(1, g.x, g.y, 0);
    touches.move(1, g.x - 30, g.y + 2, 40);
    touches.move(1, g.x - 90, g.y + 4, 120);
    touches.end(1, g.x - 90, 130);

    expect(log).toEqual(['press:g', 'swipe:1']);
  });

  it('不允许切换时横移仍按点按处理', () => {
    const { keys, log, touches } = harness('qwerty', false);
    const g = center(keys, (key) => key.spec.value === 'g');
    touches.start(1, g.x, g.y, 0);
    touches.move(1, g.x - 90, g.y, 120);
    touches.end(1, g.x - 90, 130);

    expect(log).toEqual(['press:g', 'tap:g']);
  });
});

describe('横滑判定与切换条规则', () => {
  it('纵向为主的移动不成立滑动', () => {
    const tracker = new SwipeTracker(100, 100, 0);
    tracker.move(120, 160, 50);

    expect(tracker.swiping).toBe(false);
  });

  it('距离不足但速度够快也切换', () => {
    const tracker = new SwipeTracker(100, 100, 0);
    tracker.move(85, 100, 10);
    tracker.move(60, 100, 40);

    expect(tracker.end(60, 45)).toBe(1);
  });

  it('慢而短的横移不切换', () => {
    const tracker = new SwipeTracker(100, 100, 0);
    tracker.move(112, 100, 100);
    tracker.move(130, 100, 400);

    expect(tracker.end(130, 420)).toBe(0);
  });

  const voice: KeyboardEntry = { id: 'voice', kind: 'voice', glyph: '' };
  const en: KeyboardEntry = { id: 'ime:en-US:qwerty', kind: 'ime', glyph: 'EN' };
  const zh: KeyboardEntry = { id: 'ime:zh-CN:pinyin-qwerty', kind: 'ime', glyph: '拼' };

  it('只剩一项打字面时隐藏切换条；没有打字面时显示并带添加入口', () => {
    expect(wantsSwitcher([en])).toBe(false);
    expect(wantsSwitcher([voice])).toBe(true);
    expect(wantsAddEntry([voice])).toBe(true);
    expect(wantsAddEntry([voice, en])).toBe(false);
    expect(wantsSwitcher([])).toBe(false);
  });

  it('滑到键盘列表两端时不会循环到另一端', () => {
    const list = [voice, en, zh];

    expect(adjacentKeyboard(list, 'voice', 1)?.id).toBe(en.id);
    expect(adjacentKeyboard(list, zh.id, 1)).toBeNull();
    expect(adjacentKeyboard(list, 'voice', -1)).toBeNull();
  });
});
