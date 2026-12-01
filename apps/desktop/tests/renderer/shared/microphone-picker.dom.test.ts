// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { MicrophonePicker } from '../../../src/renderer/shared/microphone-picker.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type { DesktopBridge } from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

/**
 * Microphone selector waiting: The device list was previously read as HeroUI Skeleton.
 * A block of text hidden from screen readers, with a short status announcement; no false conclusion like "No microphone detected" is displayed first.
 */
let root: Root;
let host: HTMLDivElement;
let grant: (stream: MediaStream) => void = () => undefined;

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const settings = defaultSettingsView('darwin', 'zh-CN');
  const bridge = {
    app: { getPlatform: () => 'darwin' },
    settings: { get: async () => settings, onChanged: () => () => undefined },
    permissions: { openSettings: async () => undefined },
  } as unknown as DesktopBridge;
  Object.defineProperty(window, 'pressay', { configurable: true, value: bridge });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: () =>
        new Promise<MediaStream>((resolve) => {
          grant = resolve;
        }),
      enumerateDevices: async () => [
        { deviceId: 'default', kind: 'audioinput', label: 'MacBook Pro 麦克风', groupId: 'g' },
        { deviceId: 'usb-1', kind: 'audioinput', label: 'USB Microphone', groupId: 'g' },
      ],
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(window, 'pressay');
  __resetDocumentLocalizationForTests();
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = false;
});

it('设备列表读到之前是对读屏隐藏的 Skeleton 加一句短状态，读到后才出列表', async () => {
  await act(async () => {
    root.render(
      createElement(MicrophonePicker, {
        open: true,
        onClose: () => undefined,
        selectedDeviceId: null,
        onSelect: () => undefined,
      }),
    );
  });
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  const skeleton = dialog.querySelector('[data-testid="microphone-skeleton"]')!;

  expect(skeleton.getAttribute('aria-busy')).toBe('true');
  expect(skeleton.querySelector('[role="status"]')?.textContent).toBe('正在查找麦克风…');
  const blocks = [...skeleton.querySelectorAll('.skeleton')];

  expect(blocks.length).toBeGreaterThan(0);
  for (const block of blocks) expect(block.closest('[aria-hidden="true"]')).not.toBeNull();

  expect(dialog.textContent).not.toContain('没有检测到麦克风');
  expect(dialog.querySelector('[role="listbox"]')).toBeNull();

  await act(async () => {
    grant({ getTracks: () => [] } as unknown as MediaStream);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(dialog.querySelector('[data-testid="microphone-skeleton"]')).toBeNull();
  expect([...dialog.querySelectorAll('[role="option"]')].map((item) => item.textContent)).toEqual([
    expect.stringContaining('自动检测'),
    expect.stringContaining('USB Microphone'),
  ]);
});
