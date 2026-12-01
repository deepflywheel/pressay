import type { ReactNode } from 'react';

import { Chip } from '@heroui/react';

/** Pro status of assigned users: HeroUI emphasizes the soft emblem. */
export function ProBadge(): ReactNode {
  return (
    <Chip data-plan="pro" color="accent" variant="soft" size="sm">
      Pro
    </Chip>
  );
}

/** Sidebar logo beside the package logo: "Pro" is a soft logo emphasizing the software, while "Free" has a neutral soft logo of the same shape. */
export function PlanBadge({ pro }: { pro: boolean }): ReactNode {
  return pro ? (
    <ProBadge />
  ) : (
    <Chip data-plan="free" color="default" variant="soft" size="sm">
      Free
    </Chip>
  );
}
