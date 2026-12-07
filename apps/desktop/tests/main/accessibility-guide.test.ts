import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { expect, it, vi } from 'vitest';

import { presentAccessibilityGuide } from '../../src/main/windows/accessibility-guide.js';
import { preventWindowActivation } from '../../src/main/windows/panel-activation.js';

vi.mock('../../src/main/windows/panel-activation.js', () => ({
  preventWindowActivation: vi.fn(),
}));

class TestWindow extends EventEmitter {
  setAlwaysOnTop = vi.fn();
  showInactive = vi.fn();
  destroy = vi.fn(() => this.emit('closed'));
}

function openGuide() {
  const guide = new TestWindow();
  const onboarding = new TestWindow();
  presentAccessibilityGuide(
    guide as unknown as BrowserWindow,
    onboarding as unknown as BrowserWindow,
  );
  return { guide, onboarding };
}

it('shows the floating drag guide without activating Pressay after the renderer is ready', () => {
  const { guide } = openGuide();
  expect(preventWindowActivation).toHaveBeenCalledWith(guide);
  expect(guide.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating');
  expect(guide.showInactive).not.toHaveBeenCalled();

  guide.emit('ready-to-show');
  expect(guide.showInactive).toHaveBeenCalledOnce();
});

it('dismisses the guide when onboarding closes', () => {
  const { guide, onboarding } = openGuide();
  onboarding.emit('closed');
  expect(guide.destroy).toHaveBeenCalledOnce();
  expect(onboarding.eventNames()).toEqual([]);
});

it('keeps the guide open when macOS hides the onboarding window', () => {
  const { guide, onboarding } = openGuide();
  onboarding.emit('hide');
  expect(guide.destroy).not.toHaveBeenCalled();
});

it('removes onboarding listeners when the guide closes directly', () => {
  const { guide, onboarding } = openGuide();
  guide.emit('closed');
  expect(onboarding.eventNames()).toEqual([]);
});
