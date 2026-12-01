import type { ReactNode } from 'react';

import { Button } from '@heroui/react';

/**
 * Sidebar navigation item: HeroUI ghost button style fills the sidebar width, with icons and text aligned left.
 *
 * Geometry and selected state for the sidebar of the HeroUI Pro application template: item height 36, rounded corners 16, icons 16, spacing between icons and text 12.
 * "Current Location" is in a neutral `default` background with a foreground color of 500 characters heavy; the text of other items has a foreground color of 400 characters heavy, and the icons are reduced to `muted` size.
 * No need to emphasize soft base: The navigation location is not something confirmed by the user. Emphasize the blue area for active actions. The partition navigation for setting pop-ups is the same.
 */
export function NavButton({
  label,
  current,
  onPress,
  children,
}: {
  label: string;
  current: boolean;
  onPress: () => void;
  children: ReactNode;
}): ReactNode {
  return (
    <Button
      variant="ghost"
      fullWidth
      aria-current={current ? 'page' : undefined}
      onPress={onPress}
      className={`justify-start gap-3 rounded-2xl px-2 text-left text-foreground ${
        current ? 'bg-default font-medium' : 'font-normal'
      }`}
    >
      <span
        className={`flex size-5 shrink-0 items-center justify-center ${current ? '' : 'text-muted'}`}
      >
        {children}
      </span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </Button>
  );
}
