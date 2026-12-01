import { useEffect, useRef, type ReactNode } from 'react';

import { PILL_COMPLETE_MS } from '../../shared/surface-motion.js';

export {
  PILL_COMPLETE_EXIT_DELAY_MS,
  PILL_COMPLETE_MS,
  PILL_COMPLETE_TOTAL_MS,
} from '../../shared/surface-motion.js';

/**
 * Collated feedback shared between the capsule and guidance practice pages.
 *
 * Progress only provides a perceived reduction in anxiety about waiting, without indicating the measurable percentage of the backend; the actual outcome is still determined by run.
 * State determination. The style is placed in the shared overlay.css file to avoid speed curve drift in two places.
 *
 * State is described in plain words rather than abstract graphics: Sorting is a period of time during which users are forced to wait.
 * In such moments, "what you are doing" is more worth occupying those few pixels than "something is moving".
 */
export function RefiningProgress({
  label,
  completeLabel,
  progressTestId,
  statusTestId,
  complete = false,
}: {
  label: string;
  completeLabel: string;
  progressTestId: string;
  statusTestId: string;
  complete?: boolean;
}): ReactNode {
  const progressRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!complete) return undefined;
    const element = progressRef.current;
    if (!element) return undefined;
    const reduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const from = getComputedStyle(element).transform;
    element.getAnimations?.().forEach((animation) => animation.cancel());
    if (reduced || typeof element.animate !== 'function') {
      element.style.transform = 'scaleX(1)';
      return undefined;
    }
    const animation = element.animate([{ transform: from }, { transform: 'scaleX(1)' }], {
      duration: PILL_COMPLETE_MS,
      easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
      fill: 'forwards',
    });
    return () => animation.cancel();
  }, [complete]);

  return (
    <>
      <span
        data-testid={progressTestId}
        aria-hidden="true"
        ref={progressRef}
        className="cmp-refining-progress"
      />
      <span
        className="cmp-refining-label relative z-10 text-[12px] font-medium whitespace-nowrap"
        style={{ color: 'var(--cmp-text-secondary)' }}
      >
        {/* Organize the copy to maintain the original slot width, complete text coverage in the same slot, and avoid changes in layout when switching. */}
        <span aria-hidden="true" style={{ visibility: 'hidden' }}>
          {label}
        </span>
        <span
          data-testid={statusTestId}
          role="status"
          aria-live="polite"
          aria-label={complete ? completeLabel : label}
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {complete ? completeLabel : label}
        </span>
      </span>
    </>
  );
}
