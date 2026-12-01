import { describe, expect, it } from 'vitest';

import { keyboardOverlap, overlapMissedBySystem } from './keyboard-overlap';

describe('keyboardOverlap', () => {
  it('容器底边在键盘上沿之下：让出压住的高度', () => {
    // iPad Air 11 "Full Screen App" Test: The window height is 667, and the reference line indicates the keyboard edge at 584.5.
    expect(keyboardOverlap(667, 584.5)).toBe(83);
    // iPhone 17 Pro: Window height 874, keyboard border 538.
    expect(keyboardOverlap(840, 538)).toBe(302);
  });

  it('键盘收起（参考线落在底部安全区）或压不到容器：不让位', () => {
    expect(keyboardOverlap(840, 840)).toBe(0);
    expect(keyboardOverlap(600, 633)).toBe(0);
  });
});

describe('overlapMissedBySystem', () => {
  it('iPad 全屏 App：键盘事件按真实屏幕坐标报来，系统一点没让，全部补上', () => {
    expect(overlapMissedBySystem(667, 584.5, 841)).toBe(83);
  });

  it('iPhone 与 iPad 窗口化：事件坐标与窗口坐标一致，系统已让够，不叠加', () => {
    expect(overlapMissedBySystem(840, 538, 538)).toBe(0);
    expect(overlapMissedBySystem(1160, 841, 841)).toBe(0);
  });

  it('键盘收起：没有可补的', () => {
    expect(overlapMissedBySystem(840, 840, null)).toBe(0);
  });
});
