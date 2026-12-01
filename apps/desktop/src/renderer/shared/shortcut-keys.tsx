import { Fragment, type ReactNode } from 'react';

import { Kbd } from '@heroui/react';

import {
  formatShortcutKey,
  formatShortcutKeyName,
  formatShortcutLabel,
} from '../../shared/shortcut-label.js';
import { orderShortcutKeys, type ShortcutBinding } from '../../shared/shortcuts.js';
import { bridge } from './bridge.js';
import { useDesktopLocalization } from './i18n.js';

/**
 * Key shortcut display: One HeroUI per key. `Kbd`. `active` is used to reflect the keys pressed in real-time during the guided process.
 * When pressed, it triggers `accent-soft` (or color “Select/Activate”). In its idle state, it serves as the default key mapping for HeroUI.
 */
export function ShortcutKeys({
  binding,
  active = false,
  className,
  size = 'sm',
  variant = 'default',
}: {
  binding: ShortcutBinding;
  active?: boolean;
  className?: string;
  size?: 'sm' | 'md';
  variant?: 'default' | 'light';
}): ReactNode {
  const { locale } = useDesktopLocalization();
  const platform = bridge().app.getPlatform();
  return (
    <span
      data-no-localize
      role="group"
      aria-label={formatShortcutLabel(locale, binding, platform, true)}
      className="inline-flex flex-wrap items-center justify-center gap-1"
    >
      {orderShortcutKeys(binding).map((key, index) => (
        <Fragment key={`${key}-${index}`}>
          {index > 0 ? (
            <span aria-hidden="true" className="text-xs text-muted">
              {' '}
              +{' '}
            </span>
          ) : null}
          <Kbd
            variant={variant}
            title={formatShortcutKeyName(locale, key, platform)}
            aria-label={formatShortcutKeyName(locale, key, platform)}
            data-active={active}
            data-size={size === 'md' ? 'large' : 'small'}
            className={`[word-spacing:normal] ${variant === 'light' ? 'px-0' : ''} ${size === 'md' ? 'h-9 min-w-9 px-3 text-base' : variant === 'light' ? 'h-5 text-sm' : 'h-5 min-w-5 px-1 text-xs'} justify-center ${
              active ? 'bg-accent-soft text-accent-soft-foreground' : 'text-foreground'
            } ${className ?? ''}`}
          >
            {formatShortcutKey(locale, key, platform)}
          </Kbd>
        </Fragment>
      ))}
    </span>
  );
}
