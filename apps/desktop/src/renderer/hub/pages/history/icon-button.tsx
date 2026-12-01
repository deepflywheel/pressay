import type { ReactNode } from 'react';

import { Button, Tooltip, type ButtonProps } from '@heroui/react';

/**
 * Action button with icon only: HeroUI icon button with HeroUI prompt.
 *
 * Provide both aria-label and hover prompts for the name, no longer relying on the browser's native title—speak the same thing in two places.
 * Write it only once to avoid drifting. It appears only within lines, tool rows, and card headers. The visual size is HeroUI small 32×32 (composition button levels).
 * Hit area extends outward to 36×36 using pseudo-elements (hub「Window Skeleton）.
 * Follow the HeroUI Pro template: view and copy the tool rows, card headers, and row ends `tertiary`; remove destructive entries within rows `danger-soft`.
 */
export function IconButton({
  label,
  children,
  className,
  variant = 'tertiary',
  ...props
}: Omit<ButtonProps, 'children' | 'aria-label' | 'isIconOnly' | 'variant'> & {
  label: string;
  children: ReactNode;
  variant?: 'tertiary' | 'danger-soft' | 'ghost';
}): ReactNode {
  return (
    <Tooltip>
      <Button
        variant={variant}
        size="sm"
        isIconOnly
        aria-label={label}
        className={`after:absolute after:-inset-0.5 after:content-[''] ${className ?? ''}`}
        {...props}
      >
        {children}
      </Button>
      <Tooltip.Content>{label}</Tooltip.Content>
    </Tooltip>
  );
}
