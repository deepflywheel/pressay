import type { BrowserWindow } from 'electron';

import { preventWindowActivation } from './panel-activation.js';

export function presentAccessibilityGuide(guide: BrowserWindow, onboarding: BrowserWindow): void {
  const close = (): void => guide.destroy();
  onboarding.on('closed', close);

  guide.once('closed', () => onboarding.off('closed', close));
  preventWindowActivation(guide);
  guide.setAlwaysOnTop(true, 'floating');
  guide.once('ready-to-show', () => guide.showInactive());
}
