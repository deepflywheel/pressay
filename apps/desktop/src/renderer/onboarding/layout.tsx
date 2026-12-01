import { Fragment, type ReactNode } from 'react';

import { Button } from '@heroui/react';
import type { ShortcutBinding } from '../../shared/shortcuts.js';
import { ShortcutKeys } from '../shared/shortcut-keys.js';
import { ArrowLeftIcon } from '../shared/icons.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { OnboardingSplit } from '../shared/onboarding-shell.js';

/**
 * Several small components of the main column skeleton.
 *
 * Every step of the setup phase follows the same pattern: "Title, Description, Content, Bottom Action Lines".
 * Keep the rhythm here; the remaining steps in the files will only contain that one thing.
 */

/** Same left-right column arrangement: Operations on the left, demonstrations on the background image on the right; long content can be scrolled. */
export function StepColumn({
  children,
  className,
  visual,
  onBack,
  footer,
}: {
  children: ReactNode;
  className?: string;
  visual?: ReactNode;
  onBack?: () => void;
  footer?: ReactNode;
}): ReactNode {
  return (
    <OnboardingSplit
      className={className}
      visual={visual}
      back={onBack ? <BackButton onClick={onBack} /> : undefined}
      footer={footer}
    >
      {children}
    </OnboardingSplit>
  );
}

export function StepTitle({
  children,
  accessory,
}: {
  children: ReactNode;
  accessory?: ReactNode;
}): ReactNode {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <h1 className="onboarding-title">{children}</h1>
      {accessory ? (
        <span className="onboarding-shortcut shrink-0 whitespace-nowrap">{accessory}</span>
      ) : null}
    </div>
  );
}

export function StepDescription({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}): ReactNode {
  return <p className={`mt-4 text-base leading-[1.7] text-muted ${className ?? ''}`}>{children}</p>;
}

/** Retain the entire sentence translation in word order, and display the actual keys pressed by the user at the parameter position. */
export function ShortcutInstruction({
  message,
  binding,
  stopBinding = binding,
  active = false,
  stopActive = false,
}: {
  message: string;
  binding: ShortcutBinding;
  stopBinding?: ShortcutBinding;
  active?: boolean;
  stopActive?: boolean;
}): ReactNode {
  return message.split(/(\{shortcut\}|\{stopShortcut\})/u).map((part, index) => (
    <Fragment key={index}>
      {part === '{shortcut}' || part === '{stopShortcut}' ? (
        <span className="mx-1 inline-flex align-middle">
          <ShortcutKeys
            binding={part === '{stopShortcut}' ? stopBinding : binding}
            active={part === '{stopShortcut}' ? stopActive : active}
          />
        </span>
      ) : (
        part
      )}
    </Fragment>
  ));
}

/**
 * Action fixed at the bottom right of the left column: The secondary action `beside` is closely positioned to the left of the primary action. Both are HeroUI default medium-sized buttons, with the same height and inner padding.
 * `left` Reserved for debugging operations in the informal Profile; left side is empty in the official product.
 */
export function ActionRow({
  left,
  beside,
  right,
  className,
}: {
  left?: ReactNode;
  beside?: ReactNode;
  right: ReactNode;
  className?: string;
}): ReactNode {
  return (
    <div className={`flex items-center justify-between gap-4 ${className ?? ''}`}>
      <div>{left}</div>
      <div className="flex items-center gap-3">
        {beside}
        {right}
      </div>
    </div>
  );
}

export function BackButton({ onClick }: { onClick: () => void }): ReactNode {
  return (
    <Button
      data-testid="onboarding-back"
      variant="ghost"
      size="sm"
      className="-ml-3 text-muted"
      onPress={onClick}
    >
      <ArrowLeftIcon />
      返回
    </Button>
  );
}

/** The exercise always provides a forward action at the same location. */
export function PracticeNavigation({
  completed,
  onBack,
  onNext,
}: {
  completed: boolean;
  onBack?: () => void;
  onNext: () => void;
}): ReactNode {
  const { t } = useDesktopLocalization();
  return (
    <div className="onboarding-practice-nav">
      {onBack ? <BackButton onClick={onBack} /> : null}
      <Button
        className="onboarding-practice-action"
        data-testid={completed ? 'onboarding-continue-practice' : 'onboarding-skip-practice'}
        size="sm"
        variant={completed ? 'primary' : 'ghost'}
        onPress={onNext}
      >
        {t(completed ? 'onboarding.continue' : 'onboarding.skip')}
      </Button>
    </div>
  );
}
