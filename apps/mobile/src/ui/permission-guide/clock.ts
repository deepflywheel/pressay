import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing } from 'react-native';

import { easeKeyframes, type Keyframes } from './keyframes';

export { pressKeyframes, stepKeyframes, type Keyframes } from './keyframes';

/**
 * Clock Demonstration Animation: A native-driven value that goes from 0 to `cycleMs`, played in a loop.
 * Pause at `stillMs` when the animation effect is reduced (the end screen of each demonstration), without looping.
 */
export function useGuideClock(
  cycleMs: number,
  stillMs: number,
): { time: Animated.Value; still: boolean } {
  const time = useRef(new Animated.Value(0)).current;
  const [still, setStill] = useState(false);

  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (mounted) setStill(enabled);
    });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setStill);
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (still) {
      time.setValue(stillMs);
      return undefined;
    }
    time.setValue(0);
    const loop = Animated.loop(
      Animated.timing(time, {
        toValue: cycleMs,
        duration: cycleMs,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [cycleMs, still, stillMs, time]);

  return { time, still };
}

/** A track on the clock; when `eased` is true, the displacement and deformation move slowly, with transparency generally being linear. */
export function track(
  time: Animated.Value,
  points: Keyframes,
  eased = true,
): Animated.AnimatedInterpolation<number> {
  const keyframes = eased ? easeKeyframes(points) : points;
  return time.interpolate({
    inputRange: keyframes.map(([ms]) => ms),
    outputRange: keyframes.map(([, value]) => value),
    extrapolate: 'clamp',
  });
}
