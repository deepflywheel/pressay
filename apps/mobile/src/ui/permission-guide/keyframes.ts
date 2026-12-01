/**
 * Pure function for animation timeline: Does not depend on React Native, can be unit tested.
 * A key frame is represented as [milliseconds, value]; two consecutive points at the same time indicate a transient cut, while the same value indicates a pause.
 */
export type Keyframes = ReadonlyArray<readonly [number, number]>;

/** The same curve as RN `Easing.inOut(Easing.cubic)`. */
function easeInOutCubic(progress: number): number {
  return progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2;
}

const EASE_SAMPLES = 8;

/**
 * Native animation-driven does not support easing in interpolation: Each easing curve is pre-sampled into key points, which are then used for native linear interpolation.
 * No sampling of segments between stays and instant transitions.
 */
export function easeKeyframes(points: Keyframes): Keyframes {
  const keyframes: Array<readonly [number, number]> = [];
  points.forEach((point, index) => {
    const previous = points[index - 1];
    if (previous && previous[1] !== point[1] && point[0] - previous[0] > 1) {
      for (let step = 1; step < EASE_SAMPLES; step += 1) {
        const progress = step / EASE_SAMPLES;
        keyframes.push([
          previous[0] + (point[0] - previous[0]) * progress,
          previous[1] + (point[1] - previous[1]) * easeInOutCubic(progress),
        ]);
      }
    }
    keyframes.push(point);
  });
  return keyframes;
}

/** One "tap": The finger retracts and then bounces back, `at` is the moment of pressing. */
export function pressKeyframes(...at: number[]): Keyframes {
  return at.flatMap(
    (ms) =>
      [
        [ms, 1],
        [ms + 100, 0.8],
        [ms + 200, 1],
      ] as const,
  );
}

/**
 * The highlighted interval on the timeline; outside the interval, it fades to `dim`.
 * `resumeAt` is the moment when the loop returns to the first screen at the end of the loop: The first step is highlighted again from this moment until the end of the loop.
 * When the screen returns to the first screen, the last step should not remain illuminated.
 */
export function stepKeyframes(
  from: number,
  to: number,
  cycleMs: number,
  dim = 0.38,
  resumeAt?: number,
): Keyframes {
  const points: Array<readonly [number, number]> = [];
  if (from > 0) points.push([0, dim], [from - 1, dim]);
  points.push([from, 1], [to, 1]);
  if (resumeAt !== undefined && resumeAt > to + 1 && resumeAt < cycleMs) {
    points.push([to + 1, dim], [resumeAt - 1, dim], [resumeAt, 1], [cycleMs, 1]);
  } else if (to < cycleMs) {
    points.push([to + 1, dim], [cycleMs, dim]);
  }
  return points;
}
