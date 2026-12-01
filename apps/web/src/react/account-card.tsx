import { Card } from '@heroui/react';
import type { ComponentProps } from 'react';

/**
 * Centered card shared by account pages (login, desktop transfer, desktop login completion, claiming Pro):
 * HeroUI Default Card, maximum width 384px, margin on narrow screens 20px, 24px on wide screens; the content is arranged from top to bottom with symbols, title, description, and a horizontal button bar.
 */
export function AccountCard({
  className,
  ...props
}: Omit<ComponentProps<typeof Card>, 'className'> & { readonly className?: string }) {
  return (
    <Card
      {...props}
      className={['w-full max-w-sm items-center gap-0 p-5 text-center md:p-6', className]
        .filter(Boolean)
        .join(' ')}
    />
  );
}

/** Card Title: 20px / 600 (HeroUI Typography h4). */
export const ACCOUNT_TITLE = 'mt-5 text-xl font-semibold tracking-tight text-foreground';
/** Card description: 14px `muted`. */
export const ACCOUNT_BODY = 'mt-1 text-sm text-foreground';
