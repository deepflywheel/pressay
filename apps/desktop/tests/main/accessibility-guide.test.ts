import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  accessibilityGuideBounds,
  presentAccessibilityGuide,
} from '../../src/main/windows/accessibility-guide.js';
import { preventWindowActivation } from '../../src/main/windows/panel-activation.js';

vi.mock('../../src/main/windows/panel-activation.js', () => ({
  preventWindowActivation: vi.fn(),
}));

class TestWindow extends EventEmitter {
  private visible = false;
  private destroyed = false;
  isVisible = () => this.visible;
  isDestroyed = () => this.destroyed;
  setBounds = vi.fn();
  setAlwaysOnTop = vi.fn();
  showInactive = vi.fn(() => {
    this.visible = true;
  });
  hide = vi.fn(() => {
    this.visible = false;
  });
  destroy = vi.fn(() => {
    this.destroyed = true;
    this.emit('closed');
  });
}

const initialBounds = { x: 494, y: 263, width: 740, height: 625 };
const workArea = { x: 0, y: 33, width: 1728, height: 997 };

function openGuide() {
  const guide = new TestWindow();
  const onboarding = new TestWindow();
  const readSettingsWindow = vi.fn(
    async (): Promise<{ bounds: typeof initialBounds; active: boolean } | null> => ({
      bounds: initialBounds,
      active: true,
    }),
  );
  presentAccessibilityGuide(
    guide as unknown as BrowserWindow,
    onboarding as unknown as BrowserWindow,
    { readSettingsWindow, workAreaFor: () => workArea },
  );
  return { guide, onboarding, readSettingsWindow };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('places the guide inside the Settings content area and above the add controls', () => {
  expect(accessibilityGuideBounds(initialBounds, workArea)).toEqual({
    x: 750,
    y: 724,
    width: 472,
    height: 128,
  });
});

it('keeps the guide inside Settings when the window extends past the display', () => {
  expect(accessibilityGuideBounds({ x: 950, y: 600, width: 900, height: 600 }, workArea)).toEqual({
    x: 1244,
    y: 890,
    width: 472,
    height: 128,
  });
  expect(
    accessibilityGuideBounds({ x: 1340, y: 600, width: 740, height: 625 }, workArea),
  ).toBeNull();
});

it('positions before showing and follows Settings without taking focus', async () => {
  const { guide, readSettingsWindow } = openGuide();
  expect(preventWindowActivation).toHaveBeenCalledWith(guide);
  expect(guide.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating');
  expect(guide.showInactive).not.toHaveBeenCalled();

  guide.emit('ready-to-show');
  await vi.advanceTimersByTimeAsync(0);
  expect(guide.setBounds).toHaveBeenCalledBefore(guide.showInactive);

  const moved = { ...initialBounds, x: 400, y: 300 };
  readSettingsWindow.mockResolvedValue({ bounds: moved, active: true });
  await vi.advanceTimersByTimeAsync(100);
  expect(guide.setBounds).toHaveBeenLastCalledWith(
    accessibilityGuideBounds(moved, workArea),
    false,
  );
  expect(guide.showInactive).toHaveBeenCalledOnce();
});

it('hides while Settings is in the background and resumes when it returns', async () => {
  const { guide, readSettingsWindow } = openGuide();
  readSettingsWindow.mockResolvedValue({ bounds: initialBounds, active: false });
  guide.emit('ready-to-show');
  await vi.advanceTimersByTimeAsync(3_000);
  expect(guide.showInactive).not.toHaveBeenCalled();

  readSettingsWindow.mockResolvedValue({ bounds: initialBounds, active: true });
  await vi.advanceTimersByTimeAsync(200);
  expect(guide.showInactive).toHaveBeenCalledOnce();
  readSettingsWindow.mockResolvedValue({ bounds: initialBounds, active: false });
  await vi.advanceTimersByTimeAsync(100);
  expect(guide.hide).toHaveBeenCalledOnce();
});

it('stays hidden and cleans up when a Settings window never appears', async () => {
  const { guide, readSettingsWindow, onboarding } = openGuide();
  readSettingsWindow.mockResolvedValue(null);
  guide.emit('ready-to-show');
  await vi.advanceTimersByTimeAsync(5_000);
  expect(guide.showInactive).not.toHaveBeenCalled();
  expect(guide.destroy).toHaveBeenCalledOnce();
  expect(onboarding.eventNames()).toEqual([]);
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

it('ignores a pending bounds response after the guide closes', async () => {
  const { guide, onboarding, readSettingsWindow } = openGuide();
  let finish!: (value: { bounds: typeof initialBounds; active: boolean }) => void;
  readSettingsWindow.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  guide.emit('ready-to-show');
  guide.destroy();
  finish({ bounds: initialBounds, active: true });
  await vi.advanceTimersByTimeAsync(200);
  expect(guide.showInactive).not.toHaveBeenCalled();
  expect(onboarding.eventNames()).toEqual([]);
});
