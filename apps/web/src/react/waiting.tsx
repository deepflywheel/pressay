import { Spinner } from '@heroui/react';
import type { ReactNode } from 'react';

/**
 * Two official HeroUI states waiting for activation:
 * Independent page-level waits are denoted by a short status message `Spinner`; the submission initiated by the button is handled by the pending circle icon on the button itself, with the text remaining unchanged.
 */
export function Waiting({
  children,
  className,
  ...props
}: { readonly children: ReactNode; readonly className?: string } & Record<
  `data-${string}`,
  string | boolean | undefined
>) {
  return (
    <div
      {...props}
      role="status"
      aria-live="polite"
      className={['flex flex-col items-center gap-3', className].filter(Boolean).join(' ')}
    >
      {/* The short status message for screen readers reads: The "Loading" message that comes with Spinner is no longer repeated. */}
      <Spinner aria-hidden />
      <p className="text-sm text-foreground">{children}</p>
    </div>
  );
}

/**
 * HeroUI Button "Loading" example button content: Text appears before the loading icon `current` color sm Spinner.
 * The in-transit React Aria button announces itself to the screen reader. Spinner only provides visual feedback and does not include the English word "loading" in the button name.
 */
export function PendingLabel({
  isPending,
  children,
}: {
  readonly isPending: boolean;
  readonly children: ReactNode;
}) {
  return (
    <>
      {isPending ? <PendingSpinner /> : null}
      {children}
    </>
  );
}

/** The loading circle within the button; when the entrance icon should display a loading circle (HeroUI Button "Loading State"), use it directly. */
export function PendingSpinner() {
  return <Spinner aria-hidden color="current" size="sm" />;
}
