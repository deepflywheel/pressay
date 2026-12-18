import { Card } from '@heroui/react';
import type { ComponentProps } from 'react';

export function AccountCard({
  className,
  ...props
}: Omit<ComponentProps<typeof Card>, 'className'> & { readonly className?: string }) {
  return (
    <Card
      {...props}
      className={['account-panel items-center gap-0 text-center', className]
        .filter(Boolean)
        .join(' ')}
    />
  );
}

export const ACCOUNT_TITLE = 'mt-5 text-foreground';
export const ACCOUNT_BODY = 'mt-3 text-base leading-relaxed text-pretty text-muted';
