import { describe, expect, it } from 'vitest';

import { easeKeyframes, pressKeyframes, stepKeyframes } from './keyframes';

/** Timeline of the demonstration animation: Native drivers can only perform linear interpolation, while easing relies on pre-sampling. */
describe('权限页演示的时间轴', () => {
  it('缓动采样保留端点、时刻不回退，停留与瞬切不采样', () => {
    const keyframes = easeKeyframes([
      [0, 0],
      [400, 100],
      [900, 100],
      [901, 0],
    ]);

    expect(keyframes[0]).toEqual([0, 0]);
    expect(keyframes).toContainEqual([400, 100]);
    expect(keyframes).toContainEqual([900, 100]);
    expect(keyframes[keyframes.length - 1]).toEqual([901, 0]);
    for (let index = 1; index < keyframes.length; index += 1) {
      expect(keyframes[index][0]).toBeGreaterThanOrEqual(keyframes[index - 1][0]);
    }
    // Only the segment from 0→400 is sampled: dwell (400→900) and instant switch (900→901) are retained as they are.
    expect(keyframes.filter(([ms]) => ms > 400 && ms < 900)).toEqual([]);
    expect(keyframes.length).toBe(4 + 7);
    // Slow first, fast then slow again: The displacement in the first quarter is significantly less than linear.
    const quarter = keyframes.find(([ms]) => ms === 100);

    expect(quarter?.[1]).toBeLessThan(25);
  });

  it('当前一步高亮、其余淡出；从 0 起步的一步开场即高亮', () => {
    expect(stepKeyframes(0, 1_750, 6_800)).toEqual([
      [0, 1],
      [1_750, 1],
      [1_751, 0.38],
      [6_800, 0.38],
    ]);
    expect(stepKeyframes(2_951, 6_800, 6_800)).toEqual([
      [0, 0.38],
      [2_950, 0.38],
      [2_951, 1],
      [6_800, 1],
    ]);
  });

  it('演示回到第一屏时第一步重新高亮，最后一步在那一刻熄灭（DF-334）', () => {
    expect(stepKeyframes(0, 1_750, 6_800, 0.38, 5_800)).toEqual([
      [0, 1],
      [1_750, 1],
      [1_751, 0.38],
      [5_799, 0.38],
      [5_800, 1],
      [6_800, 1],
    ]);
    expect(stepKeyframes(2_951, 5_799, 6_800)).toEqual([
      [0, 0.38],
      [2_950, 0.38],
      [2_951, 1],
      [5_799, 1],
      [5_800, 0.38],
      [6_800, 0.38],
    ]);
  });

  it('点按是缩小再回弹', () => {
    expect(pressKeyframes(1_100, 2_500)).toEqual([
      [1_100, 1],
      [1_200, 0.8],
      [1_300, 1],
      [2_500, 1],
      [2_600, 0.8],
      [2_700, 1],
    ]);
  });
});
