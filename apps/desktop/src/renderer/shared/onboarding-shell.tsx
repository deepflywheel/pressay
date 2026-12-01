import type { ReactNode } from 'react';

import { Card, ProgressBar } from '@heroui/react';

import { PressayWordmark } from './brand.js';
import { ChevronRightIcon } from './icons.js';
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
  return (
    <div className="onboarding-shell" data-platform={platform}>
      <header data-drag className="onboarding-header">
        <div className="onboarding-brand flex items-center justify-self-start">
          <PressayWordmark height={21} className="text-foreground" />
        </div>
        <ol
          aria-label="首次设置进度"
          data-testid="onboarding-stages"
          className="flex items-center gap-5"
        >
          {STAGES.map((item, index) => (
            <li key={item.key} className="flex items-center gap-5">
              {index > 0 ? (
                <ChevronRightIcon className="shrink-0 text-muted opacity-(--disabled-opacity)" />
              ) : null}
              <span
                data-stage-key={item.key}
                aria-current={item.key === stage ? 'step' : undefined}
                className={`whitespace-nowrap py-2 text-sm ${item.key === stage ? 'font-semibold text-foreground' : 'text-muted'}`}
              >
                {item.label}
              </span>
            </li>
          ))}
        </ol>
        {/* The progress of the step is indicated by the HeroUI progress bar, with blue color used to highlight important points. The name of each stage is already displayed above, and the progress bar no longer needs to be displayed in the tree structure. */}
        <div aria-hidden className="absolute inset-x-0 bottom-0">
          <ProgressBar
            aria-label="首次设置进度"
            size="sm"
            value={Math.max(0, Math.min(1, progress)) * 100}
          >
            <ProgressBar.Track className="rounded-none">
              <ProgressBar.Fill className="rounded-none" />
            </ProgressBar.Track>
          </ProgressBar>
        </div>
      </header>
      <main className="min-h-0 overflow-x-hidden overflow-y-auto">{children}</main>
    </div>
  );
}

/** `visual` Passing `null` means leaving only the background image in the right column; not passing it will result in a generic placeholder. */
export function OnboardingSplit({
  children,
  visual,
  back,
  footer,
  className = '',
}: {
  children: ReactNode;
  visual?: ReactNode;
  back?: ReactNode;
  footer?: ReactNode;
  className?: string;
}): ReactNode {
  return (
    <div className="onboarding-split">
      <OnboardingContent back={back} footer={footer} className={className}>
        {children}
      </OnboardingContent>
      <OnboardingArtwork>{visual === undefined ? <OnboardingScene /> : visual}</OnboardingArtwork>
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

export function OnboardingArtwork({ children }: { children: ReactNode }): ReactNode {
  return (
    <section className="onboarding-artwork">
      <div className="relative w-full">{children}</div>
    </section>
  );
}

/** Separate background and foreground: The background image is distributed with the package, while the sample text is always real, localized text. */
function OnboardingScene(): ReactNode {
  return (
    <div className="mx-auto max-w-[360px]">
      <Card className="gap-0 px-7 py-6">
        {/* The brand is represented by a formal logo, without using the system font to display "Pressay" next to the symbol. */}
        <PressayWordmark height={20} className="mb-7 text-foreground" />
        <p className="text-base leading-7 text-foreground">明天下午四点开会，资料我晚点发。</p>
        <p className="mt-7 text-xs text-muted">示例</p>
      </Card>
      <p className="mt-7 text-center text-sm text-muted">在任何应用里，用说的代替打字。</p>
    </div>
  );
}
