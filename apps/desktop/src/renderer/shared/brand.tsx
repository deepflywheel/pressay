import type { ReactNode } from 'react';

import mark from '@pressay/assets/brand/logo/mark.svg?inline';
import wordmark from '@pressay/assets/brand/logo/wordmark-compact.svg?inline';
import { RuntimeProfileBadge } from '@runtime-profile-ui';

// Inline the SVG masks so packaged file:// windows can tint them without loading external files.
export function PressayMark({
  size = 22,
  className,
}: {
  size?: number;
  className?: string;
}): ReactNode {
  return (
    <span
      data-brand="mark"
      aria-hidden
      className={`inline-block bg-current ${className ?? ''}`}
      style={{ width: size, height: size, mask: `url("${mark}") center / contain no-repeat` }}
    />
  );
}

/** The 4:1 compact W1.6 layout includes the initial P. Keep the complete word in the current surface foreground. */
export function PressayWordmark({
  height = 23,
  showProfile = true,
  className,
}: {
  height?: number;
  showProfile?: boolean;
  className?: string;
}): ReactNode {
  return (
    <span className={`inline-flex items-center gap-2 ${className ?? ''}`}>
      <span
        data-brand="wordmark"
        role="img"
        aria-label="Pressay"
        className="min-w-0 bg-current"
        style={{
          width: height * 4,
          height,
          mask: `url("${wordmark}") center / contain no-repeat`,
        }}
      />
      {showProfile && <RuntimeProfileBadge />}
    </span>
  );
}
