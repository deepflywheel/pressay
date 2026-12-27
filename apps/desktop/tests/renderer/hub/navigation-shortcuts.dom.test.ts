// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { listenForHubShortcuts } from '../../../src/renderer/hub/navigation-shortcuts.js';

function press(key: string, options: KeyboardEventInit = {}): boolean {
  return window.dispatchEvent(
    new KeyboardEvent('keydown', { key, cancelable: true, ctrlKey: true, ...options }),
  );
}

it('routes Windows Ctrl shortcuts only while the hub listener is mounted', () => {
  const navigate = vi.fn();
  const stop = listenForHubShortcuts('win32', navigate);
  try {
    for (const key of ',123') expect(press(key)).toBe(false);
    expect(navigate.mock.calls.flat()).toEqual(['/settings', '/home', '/history', '/dictionary']);
  } finally {
    stop();
  }
  expect(press(',')).toBe(true);
  expect(navigate).toHaveBeenCalledTimes(4);
});

it('leaves macOS menu handling, AltGr, IME, other chords and dialog capture alone', () => {
  const navigate = vi.fn();
  listenForHubShortcuts('darwin', navigate);
  expect(press(',')).toBe(true);
  const stop = listenForHubShortcuts('win32', navigate);
  const dialog = document.createElement('div');
  try {
    for (const options of [
      { ctrlKey: false },
      { altKey: true },
      { shiftKey: true },
      { metaKey: true },
      { repeat: true },
      { isComposing: true },
    ])
      expect(press('1', options)).toBe(true);
    expect(press('4')).toBe(true);
    dialog.setAttribute('role', 'dialog');
    document.body.append(dialog);
    expect(press(',')).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
  } finally {
    dialog.remove();
    stop();
  }
});
