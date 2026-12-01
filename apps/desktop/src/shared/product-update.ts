/** Teaching is revised and confirmed by content, separate from patch versions and old version lines. */
export const LATEST_PRODUCT_UPDATE_REVISION = 'desktop-three-modes-v1';

export function shouldTeachThreeModes(settings: {
  preferences: { onboardingCompleted: boolean };
  device: { lastSeenProductUpdateRevision: string | null };
}): boolean {
  return (
    settings.preferences.onboardingCompleted &&
    settings.device.lastSeenProductUpdateRevision !== LATEST_PRODUCT_UPDATE_REVISION
  );
}

export function productVersionLine(version: string): string | null {
  const match = /^(\d+)\.(\d+)(?:\.|$)/u.exec(version);
  return match ? `${match[1]}.${match[2]}` : null;
}
