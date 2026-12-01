import type { ReactNode } from 'react';

import { EmptyState as HeroEmptyState, Tabs } from '@heroui/react';

/**
 * Empty State: HeroUI `EmptyState`, Composition Photo with HeroUI Pro Template
 * 48px `surface` Icon block contains a `muted` linear icon, followed by a title 16/600 and 14px `muted` description.
 * The icon indicates what is displayed on this page (history, dictionary, search), without any brand symbols: the empty state is not a brand position.
 */
export function EmptyState({
  icon,
  title,
  description,
}: {
  icon: ReactNode;
  title: string;
  description?: string;
}): ReactNode {
  return (
    <HeroEmptyState className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <span
        aria-hidden
        className="flex size-12 items-center justify-center rounded-2xl bg-surface text-muted shadow-surface"
      >
        {icon}
      </span>
      <div className="flex flex-col gap-1">
        <div className="text-base font-semibold text-foreground">{title}</div>
        {description ? <p className="max-w-[320px] text-sm text-muted">{description}</p> : null}
      </div>
    </HeroEmptyState>
  );
}

/**
 * Segmented control with page-level filtering: The default segmentation format of HeroUI `Tabs`.
 *
 * History and the dictionary share this. The keyboard uses React Aria's tabs mode: Tab only stops at the selected item.
 * Left/Right arrow keys and Home/End move between options and switch instantly—each filter occupies one Tab docking point.
 * A test case that requires the keyboard user to press twice more each time they pass by. No panel: the filtering is done on the same list.
 */
export function SegmentedTabs<TKey extends string>({
  label,
  value,
  options,
  onChange,
}: {
  /** Barrier-free name; a visible title description must be provided next to it to indicate what this set of filters is. */
  label?: string;
  value: TKey;
  options: readonly { readonly key: TKey; readonly label: string; readonly icon?: ReactNode }[];
  onChange: (key: TKey) => void;
}): ReactNode {
  return (
    <Tabs
      className="w-fit shrink-0"
      selectedKey={value}
      onSelectionChange={(key) => {
        const next = options.find((option) => option.key === key);
        if (next) onChange(next.key);
      }}
    >
      <Tabs.ListContainer>
        <Tabs.List aria-label={label}>
          {options.map((option) => (
            <Tabs.Tab key={option.key} id={option.key} className="gap-1.5 whitespace-nowrap">
              {option.icon}
              {option.label}
              <Tabs.Indicator />
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </Tabs.ListContainer>
    </Tabs>
  );
}

/**
 * Main area page container (hub "Window Skeleton", according to HeroUI Pro application template):
 * The widest content should be 1024px, centered, with 20px on both sides and 40px at the bottom. The page header should be 16px apart from each block.
 */
export const HUB_PAGE_CLASS = 'mx-auto flex w-full max-w-5xl flex-col gap-4 px-5 pb-10';

/**
 * Top bar: 64px height, with page title on the left and action button on the right.
 *
 * The window uses a hidden native title bar (titleBarStyle: 'hidden'), so the drag area must be defined by us.
 * Make it a top bar that will be used on every page, rather than an additional blank bar.
 * Not only added the drag-and-drop functionality, but also unified the page title formatting.
 *
 * The operation buttons on the right should be marked with `data-no-drag`, otherwise they may be dragged away and missed during the click.
 */
export function PageHeader({ title, actions }: { title: string; actions?: ReactNode }): ReactNode {
  return (
    <div data-drag className="flex h-16 shrink-0 items-center justify-between gap-6">
      {/* Page title is the top bar heading: HeroUI Typography h4 (20/28, 600, tight line spacing, type). */}
      <h1 className="text-xl font-semibold tracking-tight text-foreground">{title}</h1>
      {actions ? (
        <div data-no-drag className="shrink-0">
          {actions}
        </div>
      ) : null}
    </div>
  );
}
