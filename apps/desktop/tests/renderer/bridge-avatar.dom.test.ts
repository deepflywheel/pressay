// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { useBridgeState } from '../../src/renderer/shared/bridge.js';

it('退出通知先于账户初始快照到达时不会恢复旧头像', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  let resolve!: (uri: string) => void;
  const snapshot = new Promise<string>((done) => {
    resolve = done;
  });
  let notify!: (uri: string) => void;
  function Probe() {
    return useBridgeState(
      () => snapshot,
      (_, listener) => {
        notify = listener;
        return () => undefined;
      },
      'loading',
    );
  }
  Object.defineProperty(window, 'pressay', { value: {}, configurable: true });
  try {
    await act(async () => root.render(createElement(Probe)));
    act(() => notify('signed out'));
    await act(async () => resolve('previous avatar'));
    expect(host.textContent).toBe('signed out');
  } finally {
    act(() => root.unmount());
    Reflect.deleteProperty(window, 'pressay');
  }
});
