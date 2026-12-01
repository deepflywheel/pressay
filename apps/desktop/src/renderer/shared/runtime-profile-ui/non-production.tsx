import type { ReactNode } from 'react';

import { Chip } from '@heroui/react';

import { runtimeProfileFromSearch, runtimeProfileLabel } from '../../../shared/runtime-profile.js';

import { useDesktopLocalization } from '../i18n.js';

export function currentRuntimeProfileLabel(): 'DEV' | 'E2E' {
  runtimeProfileFromSearch(window.location.search);
  const label = runtimeProfileLabel();
  if (!label) throw new Error('非正式构建缺少运行身份标识');
  return label;
}

/**
 * All primary surfaces continuously display the profile marker.
 * HeroUI `warning` soft logo, no reuse of danger, success, or emphasized blue.
 */
export function RuntimeProfileBadge({ compact = false }: { compact?: boolean }): ReactNode {
  const { t } = useDesktopLocalization();
  const label = currentRuntimeProfileLabel();
  return (
    <Chip
      data-testid="runtime-profile-badge"
      aria-label={t('profile.runtime', { label })}
      color="warning"
      variant="soft"
      size="sm"
      className={`font-semibold tracking-[0.08em] ${compact ? 'text-[9px]' : ''}`}
    >
      {label}
    </Chip>
  );
}
