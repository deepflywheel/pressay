import { Card } from '@heroui/react';
import type { ComponentProps, ReactNode } from 'react';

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

// Both desktop flows move from the browser to the app, including recovery.
// A checkmark here would incorrectly imply that the app has signed in.
export function AppHandoff({ children }: { children: ReactNode }) {
  return (
    <div className="app-handoff" aria-hidden="true">
      <svg
        viewBox="0 0 110 48"
        width="110"
        height="48"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="1" y="4" width="50" height="40" rx="7" />
        <path d="M1 15h50M8 9.5h.5M13 9.5h.5M18 9.5h.5" />
        <path d="M16 30h.5m4.5-4v8m5-12v16m5-13v10m5-7v4" />
        <path d="M65 24h30" strokeDasharray="1 5" />
        <path d="M95 24h10m-6-6 6 6-6 6" />
      </svg>
      {children}
    </div>
  );
}

export const ACCOUNT_TITLE = 'mt-6 text-foreground';
export const ACCOUNT_BODY = 'account-description';
