import type { BrowserWindow, Rectangle } from 'electron';

import { preventWindowActivation } from './panel-activation.js';

export const ACCESSIBILITY_GUIDE_HEIGHT = 128;
const INSET = 12;
const SETTINGS_FOOTER = 36;
const MAX_WIDTH = 472;
const MIN_WIDTH = 300;
const MISSING_WINDOW_TIMEOUT_MS = 4_000;

export function accessibilityGuideBounds(
  settings: Rectangle,
  workArea: Rectangle,
): Rectangle | null {
  const right = Math.min(settings.x + settings.width, workArea.x + workArea.width) - INSET;
  const bottom = Math.min(
    settings.y + settings.height - SETTINGS_FOOTER,
    workArea.y + workArea.height - INSET,
  );
  const contentStart = Math.max(settings.x + 232, workArea.x) + INSET;
  const width = Math.min(MAX_WIDTH, Math.floor(right - contentStart));
  const y = Math.floor(bottom - ACCESSIBILITY_GUIDE_HEIGHT);
  if (width < MIN_WIDTH || y < Math.max(settings.y, workArea.y) + INSET) return null;

  return { x: Math.floor(right) - width, y, width, height: ACCESSIBILITY_GUIDE_HEIGHT };
}

export function presentAccessibilityGuide(
  guide: BrowserWindow,
  onboarding: BrowserWindow,
  settings: {
    readSettingsWindow(): Promise<{ bounds: Rectangle; active: boolean } | null>;
    workAreaFor(bounds: Rectangle): Rectangle;
  },
): void {
  const close = (): void => guide.destroy();
  let timer: NodeJS.Timeout | undefined;
  let lastSeen = Date.now();
  let appliedBounds: Rectangle | null = null;

  const followSettings = async (): Promise<void> => {
    const state = await settings.readSettingsWindow();
    if (guide.isDestroyed()) return;
    if (state) lastSeen = Date.now();

    const bounds = state?.active
      ? accessibilityGuideBounds(state.bounds, settings.workAreaFor(state.bounds))
      : null;
    if (bounds) {
      if (
        bounds.x !== appliedBounds?.x ||
        bounds.y !== appliedBounds.y ||
        bounds.width !== appliedBounds.width
      ) {
        guide.setBounds(bounds, false);
        appliedBounds = bounds;
      }
      if (!guide.isVisible()) guide.showInactive();
    } else if (guide.isVisible()) {
      guide.hide();
    }

    if (Date.now() - lastSeen >= MISSING_WINDOW_TIMEOUT_MS) {
      close();
      return;
    }
    timer = setTimeout(() => void followSettings(), bounds ? 100 : 200);
  };

  onboarding.on('closed', close);
  guide.once('closed', () => {
    clearTimeout(timer);
    onboarding.off('closed', close);
  });
  preventWindowActivation(guide);
  guide.setAlwaysOnTop(true, 'floating');
  guide.once('ready-to-show', () => void followSettings());
}
