import type { ReactNode } from 'react';

import { Button } from '@heroui/react';

export function NavButton({
  label,
  badge,
  current,
  onPress,
  children,
}: {
  label: string;
  badge?: ReactNode;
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
      className={`h-[38px] justify-start gap-2.5 rounded-[10px] px-2.5 text-left text-foreground ${
        current ? 'bg-default font-semibold' : 'font-medium'
      }`}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">{children}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge}
    </Button>
  );
}
