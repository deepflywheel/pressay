import type { ReactNode } from 'react';

import { Card, ProgressBar } from '@heroui/react';
import { RuntimeProfileBadge } from '@runtime-profile-ui';

import { PressayWordmark } from './brand.js';
import './onboarding-shell.css';

export type StageKey = 'signUp' | 'setUp' | 'tryIt';
export const STAGES: { key: StageKey; label: string }[] = [
  { key: 'signUp', label: '账号' },
  { key: 'setUp', label: '设置' },
  { key: 'tryIt', label: '体验一下' },
];

/** Login and initial setup share a three-stage progress, with internal steps performed by respective container orchestrators. */
export function OnboardingShell({
  stage,
  platform,
  progress = 0,
  children,
}: {
  stage: StageKey;
  platform: string;
  progress?: number;
  children: ReactNode;
}): ReactNode {
  const signingIn = stage === 'signUp';
  return (
    <div className="onboarding-shell" data-platform={platform} data-stage={stage}>
      <header data-drag className="onboarding-header">
        <div className="absolute right-6">
          <RuntimeProfileBadge />
        </div>
        <ol
          aria-label="首次设置进度"
          data-testid="onboarding-stages"
          className={signingIn ? 'sr-only' : 'onboarding-stages'}
        >
          {STAGES.map((item, index) => (
            <li
              key={item.key}
              data-stage-key={item.key}
              aria-current={item.key === stage ? 'step' : undefined}
            >
              <span aria-hidden>{index + 1}</span>
              {item.label}
            </li>
          ))}
        </ol>
        {!signingIn && (
          <div aria-hidden className="absolute inset-x-0 bottom-0">
            <ProgressBar
              aria-label="首次设置进度"
              size="sm"
              value={Math.max(0, Math.min(1, progress)) * 100}
            >
              <ProgressBar.Track className="rounded-none bg-separator">
                <ProgressBar.Fill className="rounded-none bg-foreground" />
              </ProgressBar.Track>
            </ProgressBar>
          </div>
        )}
      </header>
      {signingIn && <div aria-hidden className="onboarding-mist pressay-ridge" />}
      <main className="min-h-0 overflow-x-hidden overflow-y-auto">{children}</main>
    </div>
  );
}

/** `visual` Passing `null` means leaving only the background image in the right column; not passing it will result in a generic placeholder. */
export function OnboardingSplit({
  children,
  visual,
  shore,
  back,
  footer,
  className = '',
}: {
  children: ReactNode;
  visual?: ReactNode;
  shore?: boolean;
  back?: ReactNode;
  footer?: ReactNode;
  className?: string;
}): ReactNode {
  return (
    <div className="onboarding-split">
      <OnboardingContent back={back} footer={footer} className={className}>
        {children}
      </OnboardingContent>
      <OnboardingArtwork shore={shore}>
        {visual === undefined ? <OnboardingScene /> : visual}
      </OnboardingArtwork>
    </div>
  );
}

/** The return, task, and continue functions have stable positions, and the task content does not push the bottom button around. */
export function OnboardingContent({
  children,
  back,
  footer,
  className = '',
}: {
  children: ReactNode;
  back?: ReactNode;
  footer?: ReactNode;
  className?: string;
}): ReactNode {
  return (
    <section className={`onboarding-content ${className}`}>
      <div className="onboarding-back">{back}</div>
      <div className="onboarding-body">{children}</div>
      {footer ? <footer className="onboarding-footer">{footer}</footer> : null}
    </section>
  );
}

export function OnboardingArtwork({
  children,
  shore,
}: {
  children: ReactNode;
  shore?: boolean;
}): ReactNode {
  return (
    <section className="onboarding-artwork">
      <div
        aria-hidden
        className={`onboarding-image ${shore ? 'pressay-shore' : 'pressay-ridge'}`}
      />
      <div className="relative w-full max-w-[360px]">{children}</div>
    </section>
  );
}

/** Separate background and foreground: The background image is distributed with the package, while the sample text is always real, localized text. */
function OnboardingScene(): ReactNode {
  return (
    <div className="mx-auto max-w-[360px]">
      <Card className="gap-0 px-7 py-6">
        {/* The brand is represented by a formal logo, without using the system font to display "Pressay" next to the symbol. */}
        <PressayWordmark height={20} showProfile={false} className="mb-7 text-foreground" />
        <p className="text-base leading-7 text-foreground">明天下午四点开会，资料我晚点发。</p>
        <p className="mt-7 text-xs text-muted">示例</p>
      </Card>
      <p className="mt-7 text-center text-sm text-muted">在任何应用里，用说的代替打字。</p>
    </div>
  );
}
