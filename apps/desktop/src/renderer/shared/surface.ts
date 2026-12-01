import { useLayoutEffect, type RefObject } from 'react';

import { bridge } from './bridge.js';

export interface SurfaceSize {
  readonly width: number;
  readonly height: number;
}

/**
 * There is only one reporting loop: who to observe and what to measure are determined by the caller. Deduplication, re-reporting, and self-healing are handled here.
 *
 * This is the rendering side of "window as UI": as long as the window border is always equal to the content's bounding rectangle.
 * There is no 'transparent area' where one can pass over someone else's territory, so there is no need for click-throughs.
 * And the click-through is the source of the 470,000-pixel input dead zone at the bottom of the screen in 0.4.1.
 *
 * Use ResizeObserver instead of manually measuring every time the state changes: content dimensions will be loaded with the font.
 * Wrapping and intermediate animation states change the geometry. A missed manual measurement creates a dead spot.
 */
function startSurfaceReporting(
  observed: HTMLElement,
  measure: () => SurfaceSize | null,
  resize: (width: number, height: number) => void = (width, height) => {
    bridge().windows.resizeSurface(width, height);
  },
): () => void {
  let lastWidth = 0;
  let lastHeight = 0;
  const report = (): void => {
    const size = measure();
    if (!size) return;
    // Round up: Half a pixel will be truncated in the window size, and the edge where the truncation occurs is the edge where the content is cut off.
    const width = Math.ceil(size.width);
    const height = Math.ceil(size.height);
    if (width === lastWidth && height === lastHeight) return;
    if (width <= 0 || height <= 0) return;
    lastWidth = width;
    lastHeight = height;
    resize(width, height);
  };

  report();
  const observer = new ResizeObserver(report);
  observer.observe(observed);
  const unsubscribe = bridge().windows.onSurfaceRevalidateRequested(() => {
    lastWidth = 0;
    lastHeight = 0;
    report();
    requestAnimationFrame(report);
  });
  return () => {
    observer.disconnect();
    unsubscribe();
  };
}

/** Capsule/Notification with size determined by its own bounding rectangle: The size is reported as it is. */
export function useSurfaceSize(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    return startSurfaceReporting(element, () => {
      const rect = element.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    });
  }, [ref]);
}
