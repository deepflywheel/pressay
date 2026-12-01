// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MicrophoneCheck } from '../../../src/renderer/onboarding/microphone-check.js';
import { ONBOARDING_STEPS } from '../../../src/renderer/onboarding/steps.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type { DisplayLocale } from '@pressay/contracts';

vi.mock('../../../src/renderer/shared/microphone-picker.js', async () => {
  const { createElement } = await import('react');
  return {
    MicrophonePicker: ({ open, onSelect }: { open: boolean; onSelect: (id: string) => void }) =>
      open ? createElement('button', { onClick: () => onSelect('usb-good') }, '选择 USB') : null,
  };
});
let host: HTMLDivElement;
let root: Root;
let requests: { resolve: (stream: MediaStream) => void; reject: (error: Error) => void }[];
const getUserMedia = vi.fn();
const next = vi.fn();
const update = vi.fn();
const close = vi.fn();
const step = ONBOARDING_STEPS.find((step) => step.kind === 'microphone')!;
const button = (text: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === text)!;
const stream = () => {
  const stop = vi.fn();
  return { value: { getTracks: () => [{ stop }] } as unknown as MediaStream, stop };
};
async function render(locale: DisplayLocale = 'zh-CN') {
  Object.defineProperty(window, 'pressay', {
    configurable: true,
    value: {
      app: { getPlatform: () => 'darwin' },
      settings: {
        get: async () => defaultSettingsView('darwin', locale),
        onChanged: () => () => undefined,
        update,
      },
    },
  });
  await act(async () =>
    root.render(createElement(MicrophoneCheck, { step, onBack: () => undefined, onNext: next })),
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  requests = [];
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  getUserMedia.mockImplementation(
    () => new Promise<MediaStream>((resolve, reject) => requests.push({ resolve, reject })),
  );
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  vi.stubGlobal(
    'AudioContext',
    class {
      createAnalyser() {
        return {
          fftSize: 1024,
          getFloatTimeDomainData: (samples: Float32Array) => samples.fill(0.1),
        };
      }
      createMediaStreamSource() {
        return { connect: () => undefined };
      }
      close = close;
    },
  );
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, 'pressay');
  __resetDocumentLocalizationForTests();
});
it.each([
  ['zh-CN', '重新检查', '是的，继续'],
  ['en-US', 'Check Again', 'Yes, continue'],
  ['zh-TW', '重新檢查', '是的，繼續'],
] as const)(
  'pressay-rf-2026-09-15-3 %s 采音失败不能肯定通过，同设备重试成功清除旧错误并恢复确认',
  async (locale, retry, yes) => {
    await render(locale);

    expect(button(yes).disabled).toBe(true);

    await act(async () => requests[0]!.reject(new Error('denied')));

    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(button(yes)).toBeUndefined();
    expect(next).not.toHaveBeenCalled();

    await act(async () => button(retry).click());

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(button(yes).disabled).toBe(true);
    const audio = stream();
    await act(async () => requests[1]!.resolve(audio.value));

    expect(button(yes).disabled).toBe(false);
    expect(host.querySelector('[role="alert"]')).toBeNull();

    await act(async () => button(yes).click());

    expect(next).toHaveBeenCalledOnce();
  },
);
it('pressay-rf-2026-09-15-3 换到可用设备后清除旧错误，并释放恢复后的采音资源', async () => {
  await render();
  await act(async () => requests[0]!.reject(new Error('unavailable')));
  await act(async () => button('选择其他麦克风').click());
  await act(async () => button('选择 USB').click());

  expect(getUserMedia).toHaveBeenLastCalledWith({ audio: { deviceId: { exact: 'usb-good' } } });
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(button('是的，继续').disabled).toBe(true);
  const audio = stream();
  await act(async () => requests[1]!.resolve(audio.value));

  expect(button('是的，继续').disabled).toBe(false);

  await act(async () => root.unmount());

  expect(audio.stop).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
  root = createRoot(host);
});
it('pressay-rf-2026-09-15-3 换设备之前迟到的授权只释放资源，不能提前解锁新设备确认', async () => {
  await render();
  await act(async () => button('选择其他麦克风').click());
  await act(async () => button('选择 USB').click());
  const old = stream();
  await act(async () => requests[0]!.resolve(old.value));

  expect(old.stop).toHaveBeenCalledOnce();
  expect(button('是的，继续').disabled).toBe(true);
  const current = stream();
  await act(async () => requests[1]!.resolve(current.value));

  expect(button('是的，继续').disabled).toBe(false);
});
